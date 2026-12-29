use std::fs::{self, File};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::atomic::AtomicBool;

use doleun_zip_lib::archive::read_entry;
use doleun_zip_lib::commands::list_archive;
use doleun_zip_lib::error::ErrorCode;
use doleun_zip_lib::extract::{extract_archive, ExtractRequest, ExtractStatus};
use doleun_zip_lib::reading::{
    load_reading_position, reading_positions_file, save_reading_position, ReadingPosition,
};
use zip::write::SimpleFileOptions;
use zip::ZipWriter;

fn temp_dir(name: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!(
        "doleun_zip_standard_split_{}_{}",
        name,
        std::process::id()
    ));
    let _ = fs::remove_dir_all(&dir);
    fs::create_dir_all(&dir).unwrap();
    dir
}

fn patterned(len: usize) -> Vec<u8> {
    let mut state = 0x9e37_79b9_7f4a_7c15u64;
    (0..len)
        .map(|_| {
            state ^= state << 13;
            state ^= state >> 7;
            state ^= state << 17;
            (state >> 24) as u8
        })
        .collect()
}

fn png_bytes(len: usize) -> Vec<u8> {
    let mut bytes = vec![0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
    bytes.extend_from_slice(&patterned(len));
    bytes
}

fn write_zip(path: &Path, files: &[(&str, &[u8])]) {
    let file = File::create(path).unwrap();
    let mut zip = ZipWriter::new(file);
    let stored = SimpleFileOptions::default().compression_method(zip::CompressionMethod::Stored);
    for (name, data) in files {
        zip.start_file(*name, stored).unwrap();
        zip.write_all(data).unwrap();
    }
    zip.finish().unwrap();
}

fn request(job_id: &str, archive: &Path, destination: &Path) -> ExtractRequest {
    ExtractRequest {
        job_id: job_id.to_string(),
        archive_path: archive.to_string_lossy().to_string(),
        destination: destination.to_string_lossy().to_string(),
        entries: None,
        password: None,
    }
}

struct StandardSplit {
    z01: PathBuf,
    z_parts: Vec<PathBuf>,
    zip: PathBuf,
}

/// Writes a standard split ZIP whose headers use disk numbers and disk-relative offsets.
/// Data is chunked into `.z01`, `.z02`, ... and the final `.zip` holds the central directory.
fn build_standard_split_zip(
    dir: &Path,
    base: &str,
    files: &[(&str, &[u8])],
    chunk_size: usize,
) -> StandardSplit {
    struct Meta {
        name: String,
        crc: u32,
        size: u32,
        local_abs: u64,
    }

    let mut data = Vec::new();
    let mut metas = Vec::new();
    for (name, contents) in files {
        let local_abs = data.len() as u64;
        let crc = crc32fast::hash(contents);
        let name_bytes = name.as_bytes();
        data.extend_from_slice(&0x0403_4b50u32.to_le_bytes());
        data.extend_from_slice(&20u16.to_le_bytes());
        data.extend_from_slice(&0u16.to_le_bytes());
        data.extend_from_slice(&0u16.to_le_bytes());
        data.extend_from_slice(&0u16.to_le_bytes());
        data.extend_from_slice(&0u16.to_le_bytes());
        data.extend_from_slice(&crc.to_le_bytes());
        data.extend_from_slice(&(contents.len() as u32).to_le_bytes());
        data.extend_from_slice(&(contents.len() as u32).to_le_bytes());
        data.extend_from_slice(&(name_bytes.len() as u16).to_le_bytes());
        data.extend_from_slice(&0u16.to_le_bytes());
        data.extend_from_slice(name_bytes);
        data.extend_from_slice(contents);
        metas.push(Meta {
            name: name.to_string(),
            crc,
            size: contents.len() as u32,
            local_abs,
        });
    }
    let data_len = data.len();
    let z_count = data_len.div_ceil(chunk_size).max(1);
    let mut starts = Vec::with_capacity(z_count + 1);
    for index in 0..z_count {
        starts.push((index * chunk_size).min(data_len) as u64);
    }
    starts.push(data_len as u64);

    let mut central = Vec::new();
    for meta in &metas {
        let disk = starts[..z_count]
            .partition_point(|&start| start <= meta.local_abs)
            .saturating_sub(1);
        let disk_start = starts[disk];
        let relative_offset = (meta.local_abs - disk_start) as u32;
        let name_bytes = meta.name.as_bytes();
        central.extend_from_slice(&0x0201_4b50u32.to_le_bytes());
        central.extend_from_slice(&20u16.to_le_bytes());
        central.extend_from_slice(&20u16.to_le_bytes());
        central.extend_from_slice(&0u16.to_le_bytes());
        central.extend_from_slice(&0u16.to_le_bytes());
        central.extend_from_slice(&0u16.to_le_bytes());
        central.extend_from_slice(&0u16.to_le_bytes());
        central.extend_from_slice(&meta.crc.to_le_bytes());
        central.extend_from_slice(&meta.size.to_le_bytes());
        central.extend_from_slice(&meta.size.to_le_bytes());
        central.extend_from_slice(&(name_bytes.len() as u16).to_le_bytes());
        central.extend_from_slice(&0u16.to_le_bytes());
        central.extend_from_slice(&0u16.to_le_bytes());
        central.extend_from_slice(&(disk as u16).to_le_bytes());
        central.extend_from_slice(&0u16.to_le_bytes());
        central.extend_from_slice(&0u32.to_le_bytes());
        central.extend_from_slice(&relative_offset.to_le_bytes());
        central.extend_from_slice(name_bytes);
    }
    let final_disk = z_count as u16;
    let mut eocd = Vec::new();
    eocd.extend_from_slice(&0x0605_4b50u32.to_le_bytes());
    eocd.extend_from_slice(&final_disk.to_le_bytes());
    eocd.extend_from_slice(&final_disk.to_le_bytes());
    eocd.extend_from_slice(&(metas.len() as u16).to_le_bytes());
    eocd.extend_from_slice(&(metas.len() as u16).to_le_bytes());
    eocd.extend_from_slice(&(central.len() as u32).to_le_bytes());
    eocd.extend_from_slice(&0u32.to_le_bytes());
    eocd.extend_from_slice(&0u16.to_le_bytes());

    let mut z_parts = Vec::with_capacity(z_count);
    for (index, &start) in starts.iter().enumerate().take(z_count) {
        let start = start as usize;
        let end = if index + 1 == z_count {
            data_len
        } else {
            (start + chunk_size).min(data_len)
        };
        let path = dir.join(format!("{base}.z{:02}", index + 1));
        fs::write(&path, &data[start..end]).unwrap();
        z_parts.push(path);
    }
    let zip = dir.join(format!("{base}.zip"));
    let mut final_disk_bytes = central;
    final_disk_bytes.extend_from_slice(&eocd);
    fs::write(&zip, final_disk_bytes).unwrap();

    StandardSplit {
        z01: z_parts[0].clone(),
        z_parts,
        zip,
    }
}

#[test]
fn standard_split_zip_opens_from_z01_and_zip_for_list_read_and_extract() {
    let dir = temp_dir("basic");
    let one = png_bytes(180);
    let two = png_bytes(230);
    let files: &[(&str, &[u8])] = &[
        ("pages/001.png", &one),
        ("pages/002.png", &two),
        ("notes/readme.txt", b"hello split zip"),
    ];
    let split = build_standard_split_zip(&dir, "comic", files, 96);
    assert!(split.z_parts.len() >= 3, "precondition: multiple volumes");

    for (label, archive) in [("z01", &split.z01), ("zip", &split.zip)] {
        let listing = list_archive(archive.to_string_lossy().to_string(), None)
            .unwrap_or_else(|error| panic!("{label}: list failed: {}", error.message));
        let mut actual: Vec<(String, u64)> = listing
            .entries
            .into_iter()
            .filter(|entry| !entry.is_dir)
            .map(|entry| (entry.path, entry.size))
            .collect();
        actual.sort();
        let mut expected: Vec<(String, u64)> = files
            .iter()
            .map(|(name, data)| (name.to_string(), data.len() as u64))
            .collect();
        expected.sort();
        assert_eq!(actual, expected, "{label}");

        for (name, data) in files {
            let bytes = read_entry(archive, name, None)
                .unwrap_or_else(|error| panic!("{label} {name}: {}", error.message));
            assert_eq!(&bytes, data, "{label} {name}");
        }

        let dest = dir.join(format!("dest-{label}"));
        let cancel = AtomicBool::new(false);
        let result = extract_archive(&request(label, archive, &dest), &cancel, |_| {}).unwrap();
        assert_eq!(result.status, ExtractStatus::Completed, "{label}");
        assert_eq!(result.extracted_count, files.len() as u32, "{label}");
        for (name, data) in files {
            assert_eq!(&fs::read(dest.join(name)).unwrap(), data, "{label} {name}");
        }
    }

    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn standard_split_zip_supports_viewer_order_prefetch_and_reading_position() {
    let dir = temp_dir("viewer");
    let first = png_bytes(150);
    let second = png_bytes(210);
    let third = png_bytes(190);
    let files: &[(&str, &[u8])] = &[
        ("pages/003.png", &third),
        ("pages/001.png", &first),
        ("pages/002.png", &second),
    ];
    let split = build_standard_split_zip(&dir, "manga", files, 128);
    let store = reading_positions_file(&dir.join("app-data"));

    for (label, archive) in [("z01", &split.z01), ("zip", &split.zip)] {
        let listing = list_archive(archive.to_string_lossy().to_string(), None).unwrap();
        let image_order: Vec<String> = listing
            .entries
            .into_iter()
            .filter(|entry| entry.path.ends_with(".png"))
            .map(|entry| entry.path)
            .collect();
        assert_eq!(
            image_order,
            vec![
                "pages/001.png".to_string(),
                "pages/002.png".to_string(),
                "pages/003.png".to_string()
            ],
            "{label}"
        );

        // Viewer display and pre-read both go through single-entry reads.
        assert_eq!(read_entry(archive, "pages/001.png", None).unwrap(), first);
        assert_eq!(read_entry(archive, "pages/002.png", None).unwrap(), second);
        assert_eq!(read_entry(archive, "pages/003.png", None).unwrap(), third);

        let position = ReadingPosition {
            entry_path: "pages/002.png".to_string(),
            page: 2,
        };
        save_reading_position(&store, archive, &position).unwrap();
        assert_eq!(
            load_reading_position(&store, archive),
            Some(position),
            "{label}"
        );
    }

    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn standard_split_zip_reads_central_directory_spanning_volumes() {
    let dir = temp_dir("spanning-cd");
    let one = png_bytes(140);
    let two = png_bytes(170);
    let files: &[(&str, &[u8])] = &[("001.png", &one), ("002.png", &two)];
    let split = build_standard_split_zip(&dir, "span", files, 96);
    let final_bytes = fs::read(&split.zip).unwrap();
    let eocd_start = final_bytes.len() - 22;
    let central = &final_bytes[..eocd_start];
    let cut = central.len() / 2;
    assert!(cut > 0 && cut < central.len());

    let old_final_disk = split.z_parts.len() as u16;
    let new_z_part = dir.join(format!("span.z{:02}", old_final_disk + 1));
    fs::write(&new_z_part, &central[..cut]).unwrap();
    let mut new_final = central[cut..].to_vec();
    let mut eocd = final_bytes[eocd_start..].to_vec();
    eocd[4..6].copy_from_slice(&(old_final_disk + 1).to_le_bytes());
    eocd[6..8].copy_from_slice(&old_final_disk.to_le_bytes());
    eocd[16..20].copy_from_slice(&0u32.to_le_bytes());
    new_final.extend_from_slice(&eocd);
    fs::write(&split.zip, new_final).unwrap();

    for archive in [&split.z01, &split.zip] {
        let listing = list_archive(archive.to_string_lossy().to_string(), None).unwrap();
        assert_eq!(listing.entries.len(), 2);
        assert_eq!(read_entry(archive, "001.png", None).unwrap(), one);
        assert_eq!(read_entry(archive, "002.png", None).unwrap(), two);
    }

    let dest = dir.join("dest");
    let cancel = AtomicBool::new(false);
    let result = extract_archive(&request("span", &split.zip, &dest), &cancel, |_| {}).unwrap();
    assert_eq!(result.status, ExtractStatus::Completed);
    assert_eq!(fs::read(dest.join("001.png")).unwrap(), one);
    assert_eq!(fs::read(dest.join("002.png")).unwrap(), two);

    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn opening_zip_uses_z01_only_when_present() {
    let dir = temp_dir("zip-entry");
    let data = png_bytes(160);
    let split = build_standard_split_zip(&dir, "splitbook", &[("001.png", &data)], 64);
    let listing = list_archive(split.zip.to_string_lossy().to_string(), None).unwrap();
    assert_eq!(listing.entries.len(), 1);

    fs::remove_file(&split.z01).unwrap();
    let error = list_archive(split.zip.to_string_lossy().to_string(), None).unwrap_err();
    assert_ne!(error.code, ErrorCode::MissingPart);

    let single = dir.join("single.zip");
    write_zip(&single, &[("only.txt", b"single")]);
    let listing = list_archive(single.to_string_lossy().to_string(), None).unwrap();
    assert_eq!(listing.entries[0].path, "only.txt");
    assert_eq!(read_entry(&single, "only.txt", None).unwrap(), b"single");

    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn standard_split_reports_missing_volume_names() {
    let dir = temp_dir("standard-missing");
    let data = patterned(500);
    let files: &[(&str, &[u8])] = &[("data.bin", &data)];

    let middle = build_standard_split_zip(&dir, "middle", files, 64);
    assert!(middle.z_parts.len() >= 3);
    fs::remove_file(&middle.z_parts[1]).unwrap();
    let error = list_archive(middle.z01.to_string_lossy().to_string(), None).unwrap_err();
    assert_eq!(error.code, ErrorCode::MissingPart);
    assert!(error.message.contains("middle.z02"), "{}", error.message);
    assert!(error.message.contains("조각"), "{}", error.message);

    let last_z = build_standard_split_zip(&dir, "lastpart", files, 64);
    assert!(last_z.z_parts.len() >= 3);
    let removed = last_z.z_parts.last().unwrap().clone();
    fs::remove_file(&removed).unwrap();
    let error = list_archive(last_z.z01.to_string_lossy().to_string(), None).unwrap_err();
    assert_eq!(error.code, ErrorCode::MissingPart);
    let removed_name = removed.file_name().unwrap().to_string_lossy();
    assert!(
        error.message.contains(removed_name.as_ref()),
        "{}",
        error.message
    );

    let no_final = build_standard_split_zip(&dir, "nofinal", files, 64);
    fs::remove_file(&no_final.zip).unwrap();
    let error = list_archive(no_final.z01.to_string_lossy().to_string(), None).unwrap_err();
    assert_eq!(error.code, ErrorCode::MissingPart);
    assert!(error.message.contains("nofinal.zip"), "{}", error.message);

    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn standard_split_groups_volume_names_with_different_digit_widths() {
    let dir = temp_dir("widths-standard");
    let data = patterned(1000);
    let split = build_standard_split_zip(&dir, "wide", &[("data.bin", &data)], 10);
    assert!(split.z_parts.len() >= 100);
    assert!(split.z_parts[98].ends_with("wide.z99"));
    assert!(split.z_parts[99].ends_with("wide.z100"));

    for archive in [&split.z_parts[98], &split.z_parts[99], &split.zip] {
        let listing = list_archive(archive.to_string_lossy().to_string(), None).unwrap();
        assert_eq!(listing.entries.len(), 1);
        assert_eq!(read_entry(archive, "data.bin", None).unwrap(), data);
    }

    fs::remove_file(&split.z_parts[99]).unwrap();
    let error = list_archive(split.z01.to_string_lossy().to_string(), None).unwrap_err();
    assert_eq!(error.code, ErrorCode::MissingPart);
    assert!(error.message.contains("wide.z100"), "{}", error.message);

    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn concatenated_split_groups_volume_names_with_different_digit_widths() {
    let dir = temp_dir("widths-concat");
    let original = dir.join("comic.orig.zip");
    let data = patterned(2000);
    write_zip(&original, &[("data.bin", &data)]);
    let bytes = fs::read(&original).unwrap();
    fs::remove_file(&original).unwrap();
    let mut targets: Vec<PathBuf> = (1..=100)
        .map(|number| dir.join(format!("comic.z{number:02}")))
        .collect();
    targets.push(dir.join("comic.zip"));
    assert!(bytes.len() > targets.len());
    let chunk = bytes.len() / targets.len();
    for (index, target) in targets.iter().enumerate() {
        let start = (index * chunk).min(bytes.len());
        let end = if index + 1 == targets.len() {
            bytes.len()
        } else {
            ((index + 1) * chunk).min(bytes.len())
        };
        fs::write(target, &bytes[start..end]).unwrap();
    }

    let listing = list_archive(dir.join("comic.z99").to_string_lossy().to_string(), None).unwrap();
    assert_eq!(listing.entries.len(), 1);
    assert_eq!(
        read_entry(&dir.join("comic.z100"), "data.bin", None).unwrap(),
        data
    );

    fs::remove_file(dir.join("comic.z100")).unwrap();
    let error =
        list_archive(dir.join("comic.z01").to_string_lossy().to_string(), None).unwrap_err();
    assert_eq!(error.code, ErrorCode::MissingPart);
    assert!(error.message.contains("comic.z100"), "{}", error.message);

    let _ = fs::remove_dir_all(&dir);
}

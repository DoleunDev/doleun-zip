use std::fs::{self, File};
use std::io::{Cursor, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};

use doleun_zip_lib::commands::list_archive;
use doleun_zip_lib::conflict::{ConflictAction, ConflictResolution};
use doleun_zip_lib::error::ErrorCode;
use doleun_zip_lib::extract::{
    extract_archive, extract_archive_with_conflict, ExtractRequest, ExtractStatus,
};
use zip::write::SimpleFileOptions;
use zip::ZipWriter;

fn temp_dir(name: &str) -> PathBuf {
    let dir =
        std::env::temp_dir().join(format!("doleun_zip_split_{}_{}", name, std::process::id()));
    let _ = fs::remove_dir_all(&dir);
    fs::create_dir_all(&dir).unwrap();
    dir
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

fn write_7z(path: &Path, files: &[(&str, &[u8])]) {
    let mut writer = sevenz_rust2::ArchiveWriter::create(path).unwrap();
    for (name, data) in files {
        writer
            .push_archive_entry(
                sevenz_rust2::ArchiveEntry::new_file(name),
                Some(Cursor::new(*data)),
            )
            .unwrap();
    }
    writer.finish().unwrap();
}

fn split_bytes(source: &Path, target_names: &[PathBuf]) {
    let bytes = fs::read(source).unwrap();
    let chunk_size = bytes.len().div_ceil(target_names.len()).max(1);
    for (index, target) in target_names.iter().enumerate() {
        let start = index * chunk_size;
        let end = if index + 1 == target_names.len() {
            bytes.len()
        } else {
            (start + chunk_size).min(bytes.len())
        };
        fs::write(target, &bytes[start..end]).unwrap();
    }
    fs::remove_file(source).unwrap();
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

fn write_multi_volume_rar(dir: &Path, base: &str, files: &[(&str, &[u8])]) -> PathBuf {
    let path = dir.join(format!("{base}.rar"));
    let options = rar_rs::WriterOptions::new().volume_size(30_000);
    let mut writer = rar_rs::ArchiveWriter::create_with(&path, options).unwrap();
    for (name, data) in files {
        writer.add_bytes(name, data).unwrap();
    }
    let report = writer.finish().unwrap();
    assert!(report.count() > 1, "precondition: multi-volume RAR");
    report.primary_path().to_path_buf()
}

fn write_legacy_multi_volume_rar(dir: &Path, base: &str, files: &[(&str, &[u8])]) -> PathBuf {
    let path = dir.join(format!("{base}.rar"));
    let options = rar_rs::WriterOptions::new()
        .compression(rar_rs::ArchiveVersion::V29)
        .old_numbering(true)
        .volume_size(30_000);
    let mut writer = rar_rs::ArchiveWriter::create_with(&path, options).unwrap();
    for (name, data) in files {
        writer.add_bytes(name, data).unwrap();
    }
    let report = writer.finish().unwrap();
    assert!(report.count() > 1, "precondition: legacy multi-volume RAR");
    report.primary_path().to_path_buf()
}

fn split_zip_in_dir(dir: &Path, base: &str, files: &[(&str, &[u8])]) -> PathBuf {
    let original = dir.join(format!("{base}.orig.zip"));
    write_zip(&original, files);
    let z01 = dir.join(format!("{base}.z01"));
    let z02 = dir.join(format!("{base}.z02"));
    let zip = dir.join(format!("{base}.zip"));
    split_bytes(&original, &[z01.clone(), z02, zip]);
    z01
}

fn split_7z_in_dir(dir: &Path, base: &str, files: &[(&str, &[u8])]) -> PathBuf {
    let original = dir.join(format!("{base}.orig.7z"));
    write_7z(&original, files);
    let part1 = dir.join(format!("{base}.7z.001"));
    let part2 = dir.join(format!("{base}.7z.002"));
    let part3 = dir.join(format!("{base}.7z.003"));
    split_bytes(&original, &[part1.clone(), part2, part3]);
    part1
}

#[test]
fn lists_and_extracts_split_zip_7z_and_rar_from_the_first_part() {
    let dir = temp_dir("extract");
    let files: &[(&str, &[u8])] = &[("pages/1.txt", b"one"), ("pages/2.txt", b"two")];

    let zip_first = split_zip_in_dir(&dir, "comic", files);
    let sevenz_first = split_7z_in_dir(&dir, "book", files);
    let rar_bytes = patterned(120_000);
    let rar_first = write_multi_volume_rar(&dir, "manga", &[("big.bin", &rar_bytes)]);

    for (label, first_part, expected_name, expected_bytes) in [
        ("zip", &zip_first, "pages/1.txt", b"one".as_slice()),
        ("7z", &sevenz_first, "pages/1.txt", b"one".as_slice()),
        ("rar", &rar_first, "big.bin", rar_bytes.as_slice()),
    ] {
        let listing = list_archive(first_part.to_string_lossy().to_string(), None)
            .unwrap_or_else(|error| panic!("{label}: list failed: {}", error.message));
        assert!(
            listing
                .entries
                .iter()
                .any(|entry| entry.path == expected_name),
            "{label}: expected {expected_name} in listing"
        );

        let dest = dir.join(format!("dest-{label}"));
        let cancel = AtomicBool::new(false);
        let result = extract_archive(
            &request(&format!("job-{label}"), first_part, &dest),
            &cancel,
            |_| {},
        )
        .unwrap();
        assert_eq!(result.status, ExtractStatus::Completed, "{label}");
        assert_eq!(
            fs::read(dest.join(expected_name)).unwrap(),
            expected_bytes,
            "{label}"
        );
    }

    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn reports_the_missing_split_part_name_in_korean() {
    let dir = temp_dir("missing");
    let files: &[(&str, &[u8])] = &[("a.txt", b"a"), ("b.txt", b"b")];

    let zip_first = split_zip_in_dir(&dir, "comic", files);
    let zip_missing = dir.join("comic.z02");
    fs::remove_file(&zip_missing).unwrap();
    let error = list_archive(zip_first.to_string_lossy().to_string(), None).unwrap_err();
    assert_eq!(error.code, ErrorCode::MissingPart);
    assert!(error.message.contains("comic.z02"), "{}", error.message);
    assert!(error.message.contains("조각"), "{}", error.message);

    let sevenz_first = split_7z_in_dir(&dir, "book", files);
    let sevenz_missing = dir.join("book.7z.002");
    fs::remove_file(&sevenz_missing).unwrap();
    let error = list_archive(sevenz_first.to_string_lossy().to_string(), None).unwrap_err();
    assert_eq!(error.code, ErrorCode::MissingPart);
    assert!(error.message.contains("book.7z.002"), "{}", error.message);

    let last_zip_orig = dir.join("chunk.orig.zip");
    write_zip(&last_zip_orig, files);
    let last_zip_first = dir.join("chunk.zip.001");
    split_bytes(
        &last_zip_orig,
        &[
            last_zip_first.clone(),
            dir.join("chunk.zip.002"),
            dir.join("chunk.zip.003"),
        ],
    );
    fs::remove_file(dir.join("chunk.zip.003")).unwrap();
    let error = list_archive(last_zip_first.to_string_lossy().to_string(), None).unwrap_err();
    assert_eq!(error.code, ErrorCode::MissingPart);
    assert!(error.message.contains("chunk.zip.003"), "{}", error.message);

    let last_only_7z = dir.join("last7z.orig.7z");
    write_7z(&last_only_7z, files);
    let last_7z_first = dir.join("last7z.7z.001");
    split_bytes(
        &last_only_7z,
        &[
            last_7z_first.clone(),
            dir.join("last7z.7z.002"),
            dir.join("last7z.7z.003"),
        ],
    );
    fs::remove_file(dir.join("last7z.7z.003")).unwrap();
    let error = list_archive(last_7z_first.to_string_lossy().to_string(), None).unwrap_err();
    assert_eq!(error.code, ErrorCode::MissingPart);
    assert!(error.message.contains("last7z.7z.003"), "{}", error.message);

    let rar_first = write_multi_volume_rar(&dir, "manga", &[("big.bin", &patterned(120_000))]);
    assert!(dir.join("manga.part2.rar").exists());
    fs::remove_file(dir.join("manga.part2.rar")).unwrap();
    let error = list_archive(rar_first.to_string_lossy().to_string(), None).unwrap_err();
    assert_eq!(error.code, ErrorCode::MissingPart);
    assert!(
        error.message.contains("manga.part2.rar"),
        "{}",
        error.message
    );

    let legacy_bytes = patterned(120_000);
    let legacy_first = write_legacy_multi_volume_rar(&dir, "oldrar", &[("big.bin", &legacy_bytes)]);
    assert!(
        dir.join("oldrar.r00").exists(),
        "precondition: legacy naming"
    );
    fs::remove_file(dir.join("oldrar.r00")).unwrap();
    let error = list_archive(legacy_first.to_string_lossy().to_string(), None).unwrap_err();
    assert_eq!(error.code, ErrorCode::MissingPart);
    assert!(error.message.contains("oldrar.r00"), "{}", error.message);

    let final_missing = dir.join("comic.zip");
    let original = dir.join("comic.orig.zip");
    write_zip(&original, files);
    split_bytes(
        &original,
        &[
            dir.join("comic.z01"),
            dir.join("comic.z02"),
            final_missing.clone(),
        ],
    );
    fs::remove_file(&final_missing).unwrap();
    let error =
        list_archive(dir.join("comic.z01").to_string_lossy().to_string(), None).unwrap_err();
    assert_eq!(error.code, ErrorCode::MissingPart);
    assert!(error.message.contains("comic.zip"), "{}", error.message);

    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn reports_the_missing_last_rar_volume_by_name() {
    let dir = temp_dir("missing-last-rar");
    let rar_first = write_multi_volume_rar(&dir, "last", &[("big.bin", &patterned(120_000))]);
    let mut volumes: Vec<PathBuf> = fs::read_dir(&dir)
        .unwrap()
        .filter_map(|entry| entry.ok().map(|entry| entry.path()))
        .filter(|path| path.extension().and_then(|ext| ext.to_str()) == Some("rar"))
        .collect();
    volumes.sort();
    assert!(volumes.len() >= 3, "precondition: at least three parts");
    let last = volumes.last().unwrap().clone();
    let expected_name = last.file_name().unwrap().to_string_lossy().into_owned();
    fs::remove_file(&last).unwrap();

    let error = list_archive(rar_first.to_string_lossy().to_string(), None).unwrap_err();
    assert_eq!(error.code, ErrorCode::MissingPart);
    assert!(error.message.contains(&expected_name), "{}", error.message);

    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn split_archives_apply_name_conflicts_cancel_and_partial_results() {
    let dir = temp_dir("behavior");

    let zip_first = split_zip_in_dir(
        &dir,
        "conflict",
        &[("a.txt", b"new-a"), ("b.txt", b"new-b")],
    );
    let dest = dir.join("dest-conflict");
    fs::create_dir_all(&dest).unwrap();
    fs::write(dest.join("a.txt"), b"old-a").unwrap();
    let cancel = AtomicBool::new(false);
    let result = extract_archive_with_conflict(
        &request("job-conflict", &zip_first, &dest),
        &cancel,
        |_| {},
        |prompt| {
            assert_eq!(prompt.conflicts, vec!["a.txt".to_string()]);
            Ok(ConflictResolution {
                action: ConflictAction::Rename,
                apply_all: false,
            })
        },
    )
    .unwrap();
    assert_eq!(result.status, ExtractStatus::Completed);
    assert_eq!(result.extracted_count, 2);
    assert_eq!(fs::read(dest.join("a.txt")).unwrap(), b"old-a");
    assert_eq!(fs::read(dest.join("a (1).txt")).unwrap(), b"new-a");
    assert_eq!(fs::read(dest.join("b.txt")).unwrap(), b"new-b");

    let sevenz_first = split_7z_in_dir(
        &dir,
        "cancel",
        &[("a.txt", b"a"), ("b.txt", b"b"), ("c.txt", b"c")],
    );
    let cancel_dest = dir.join("dest-cancel");
    let cancel = AtomicBool::new(false);
    let result = extract_archive(
        &request("job-cancel", &sevenz_first, &cancel_dest),
        &cancel,
        |update| {
            if update.completed == 1 {
                cancel.store(true, Ordering::SeqCst);
            }
        },
    )
    .unwrap();
    assert_eq!(result.status, ExtractStatus::Cancelled);
    assert_eq!(result.extracted_count, 1);
    assert!(cancel_dest.join("a.txt").exists());
    assert!(!cancel_dest.join("b.txt").exists());
    assert!(!cancel_dest.join("c.txt").exists());

    let _ = fs::remove_dir_all(&dir);
}

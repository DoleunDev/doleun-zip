use std::fs::{self, File};
use std::io::{Cursor, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};

use doleun_zip_lib::conflict::{ConflictAction, ConflictResolution};
use doleun_zip_lib::error::ErrorCode;
use doleun_zip_lib::extract::{
    extract_archive, extract_archive_with_conflict, ExtractRequest, ExtractStatus,
};
use flate2::write::GzEncoder;
use flate2::Compression;

fn temp_dir(name: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!(
        "doleun_zip_formats_{}_{}",
        name,
        std::process::id()
    ));
    let _ = fs::remove_dir_all(&dir);
    fs::create_dir_all(&dir).unwrap();
    dir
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

fn write_rar(path: &Path, files: &[(&str, &[u8])]) {
    let mut writer = rar_rs::ArchiveWriter::create(path).unwrap();
    for (name, data) in files {
        writer.add_bytes(name, data).unwrap();
    }
    writer.finish().unwrap();
}

fn append_tar<W: Write>(writer: W, files: &[(&str, &[u8])]) -> W {
    let mut builder = tar::Builder::new(writer);
    for (name, data) in files {
        let mut header = tar::Header::new_gnu();
        header.set_size(data.len() as u64);
        header.set_mode(0o644);
        header.set_cksum();
        builder.append_data(&mut header, *name, *data).unwrap();
    }
    builder.into_inner().unwrap()
}

fn write_tar(path: &Path, files: &[(&str, &[u8])]) {
    let writer = File::create(path).unwrap();
    let writer = append_tar(writer, files);
    drop(writer);
}

fn write_tar_gz(path: &Path, files: &[(&str, &[u8])]) {
    let encoder = GzEncoder::new(File::create(path).unwrap(), Compression::default());
    let encoder = append_tar(encoder, files);
    encoder.finish().unwrap();
}

fn write_gz(path: &Path, data: &[u8]) {
    let mut encoder = GzEncoder::new(File::create(path).unwrap(), Compression::default());
    encoder.write_all(data).unwrap();
    encoder.finish().unwrap();
}

fn patterned(size: usize) -> Vec<u8> {
    let mut state = 0x9e37_79b9_7f4a_7c15u64;
    (0..size)
        .map(|_| {
            state ^= state << 13;
            state ^= state >> 7;
            state ^= state << 17;
            (state >> 24) as u8
        })
        .collect()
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

#[test]
fn lists_entries_in_7z_rar_tar_tar_gz_and_gz_archives() {
    let dir = temp_dir("list");
    let note = "안녕하세요".as_bytes();
    let files: &[(&str, &[u8])] = &[("folder/note.txt", note), ("readme.md", b"hello")];

    let cases: Vec<(PathBuf, Vec<(&str, u64)>)> = vec![
        (
            dir.join("sample.7z"),
            vec![("folder/note.txt", note.len() as u64), ("readme.md", 5)],
        ),
        (
            dir.join("sample.rar"),
            vec![("folder/note.txt", note.len() as u64), ("readme.md", 5)],
        ),
        (
            dir.join("sample.tar"),
            vec![("folder/note.txt", note.len() as u64), ("readme.md", 5)],
        ),
        (
            dir.join("sample.tar.gz"),
            vec![("folder/note.txt", note.len() as u64), ("readme.md", 5)],
        ),
    ];

    write_7z(&dir.join("sample.7z"), files);
    write_rar(&dir.join("sample.rar"), files);
    write_tar(&dir.join("sample.tar"), files);
    write_tar_gz(&dir.join("sample.tar.gz"), files);
    write_gz(&dir.join("note.txt.gz"), b"hello");

    let gz_path = dir.join("note.txt.gz");
    let mut all_cases = cases;
    all_cases.push((gz_path, vec![("note.txt", 5)]));

    for (archive, expected) in all_cases {
        let listing =
            doleun_zip_lib::commands::list_archive(archive.to_string_lossy().to_string(), None)
                .unwrap();
        let mut actual: Vec<(String, u64)> = listing
            .entries
            .into_iter()
            .filter(|entry| !entry.is_dir)
            .map(|entry| (entry.path, entry.size))
            .collect();
        actual.sort_by(|a, b| a.0.cmp(&b.0));
        let mut expected: Vec<(String, u64)> = expected
            .into_iter()
            .map(|(name, size)| (name.to_string(), size))
            .collect();
        expected.sort_by(|a, b| a.0.cmp(&b.0));
        assert_eq!(actual, expected, "archive: {}", archive.display());
    }

    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn extracts_all_entries_in_7z_rar_tar_tar_gz_and_gz_archives() {
    let dir = temp_dir("extract");
    let note = "안녕하세요".as_bytes();
    let files: &[(&str, &[u8])] = &[("folder/note.txt", note), ("readme.md", b"hello")];

    let archives = ["sample.7z", "sample.rar", "sample.tar", "sample.tar.gz"];
    for name in archives {
        let archive = dir.join(name);
        if name.ends_with(".7z") {
            write_7z(&archive, files);
        } else if name.ends_with(".rar") {
            write_rar(&archive, files);
        } else if name.ends_with(".tar.gz") {
            write_tar_gz(&archive, files);
        } else {
            write_tar(&archive, files);
        }
    }
    let gz_archive = dir.join("note.txt.gz");
    write_gz(&gz_archive, b"hello");

    for name in archives {
        let archive = dir.join(name);
        let dest = dir.join(format!("dest-{name}"));
        let cancel = AtomicBool::new(false);
        let result =
            extract_archive(&request("job-all", &archive, &dest), &cancel, |_| {}).unwrap();
        assert_eq!(result.status, ExtractStatus::Completed, "archive: {name}");
        assert_eq!(result.extracted_count, 2, "archive: {name}");
        assert_eq!(fs::read(dest.join("folder/note.txt")).unwrap(), note);
        assert_eq!(fs::read(dest.join("readme.md")).unwrap(), b"hello");
    }

    let gz_dest = dir.join("dest-gz");
    let cancel = AtomicBool::new(false);
    let result =
        extract_archive(&request("job-gz", &gz_archive, &gz_dest), &cancel, |_| {}).unwrap();
    assert_eq!(result.status, ExtractStatus::Completed);
    assert_eq!(result.extracted_count, 1);
    assert_eq!(fs::read(gz_dest.join("note.txt")).unwrap(), b"hello");

    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn lists_and_extracts_large_entries_in_7z_rar_tar_tar_gz_and_gz_archives() {
    let dir = temp_dir("large");
    let data = patterned(300_000);
    let files: &[(&str, &[u8])] = &[("large.bin", &data)];
    let archives = ["large.7z", "large.rar", "large.tar", "large.tar.gz"];
    for name in archives {
        let archive = dir.join(name);
        if name.ends_with(".7z") {
            write_7z(&archive, files);
        } else if name.ends_with(".rar") {
            write_rar(&archive, files);
        } else if name.ends_with(".tar.gz") {
            write_tar_gz(&archive, files);
        } else {
            write_tar(&archive, files);
        }
    }
    let gz_archive = dir.join("large.bin.gz");
    write_gz(&gz_archive, &data);

    for (name, recorded_size) in [
        ("large.7z", data.len() as u64),
        ("large.rar", data.len() as u64),
        ("large.tar", data.len() as u64),
        ("large.tar.gz", data.len() as u64),
        ("large.bin.gz", data.len() as u64),
    ] {
        let archive = dir.join(name);
        let listing =
            doleun_zip_lib::commands::list_archive(archive.to_string_lossy().to_string(), None)
                .unwrap();
        assert_eq!(listing.entries.len(), 1, "archive: {name}");
        assert_eq!(listing.entries[0].size, recorded_size, "archive: {name}");

        let dest = dir.join(format!("dest-{name}"));
        let cancel = AtomicBool::new(false);
        let result =
            extract_archive(&request("job-large", &archive, &dest), &cancel, |_| {}).unwrap();
        assert_eq!(result.status, ExtractStatus::Completed, "archive: {name}");
        assert_eq!(
            fs::read(dest.join("large.bin")).unwrap(),
            data,
            "archive: {name}"
        );
    }

    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn handles_name_conflicts_in_7z_rar_tar_tar_gz_and_gz_archives() {
    let dir = temp_dir("conflicts");
    let new = b"new";
    let files: &[(&str, &[u8])] = &[("a.txt", new)];

    let archives = [
        ("sample.7z", "a.txt"),
        ("sample.rar", "a.txt"),
        ("sample.tar", "a.txt"),
        ("sample.tar.gz", "a.txt"),
        ("a.txt.gz", "a.txt"),
    ];
    for (name, _) in archives {
        let archive = dir.join(name);
        if name.ends_with(".7z") {
            write_7z(&archive, files);
        } else if name.ends_with(".rar") {
            write_rar(&archive, files);
        } else if name.ends_with(".tar.gz") {
            write_tar_gz(&archive, files);
        } else if name.ends_with(".gz") {
            write_gz(&archive, new);
        } else {
            write_tar(&archive, files);
        }
    }

    for (name, entry) in archives {
        let archive = dir.join(name);
        let dest = dir.join(format!("dest-{name}"));
        fs::create_dir_all(&dest).unwrap();
        fs::write(dest.join(entry), b"old").unwrap();
        let cancel = AtomicBool::new(false);
        let result = extract_archive_with_conflict(
            &request("job-conflict", &archive, &dest),
            &cancel,
            |_| {},
            |prompt| {
                assert_eq!(prompt.conflicts, vec![entry.to_string()]);
                Ok(ConflictResolution {
                    action: ConflictAction::Rename,
                    apply_all: false,
                })
            },
        )
        .unwrap();
        assert_eq!(result.status, ExtractStatus::Completed, "archive: {name}");
        assert_eq!(result.extracted_count, 1, "archive: {name}");
        assert_eq!(
            fs::read(dest.join(entry)).unwrap(),
            b"old",
            "archive: {name}"
        );
        assert_eq!(
            fs::read(dest.join("a (1).txt")).unwrap(),
            new,
            "archive: {name}"
        );
    }

    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn keeps_completed_entries_when_cancelled_in_non_zip_archives() {
    let dir = temp_dir("cancel");
    let files: &[(&str, &[u8])] = &[("a.txt", b"a"), ("b.txt", b"b"), ("c.txt", b"c")];
    let archives = ["sample.7z", "sample.rar", "sample.tar", "sample.tar.gz"];
    for name in archives {
        let archive = dir.join(name);
        if name.ends_with(".7z") {
            write_7z(&archive, files);
        } else if name.ends_with(".rar") {
            write_rar(&archive, files);
        } else if name.ends_with(".tar.gz") {
            write_tar_gz(&archive, files);
        } else {
            write_tar(&archive, files);
        }
    }

    for name in archives {
        let archive = dir.join(name);
        let dest = dir.join(format!("dest-{name}"));
        let cancel = AtomicBool::new(false);
        let result = extract_archive(&request("job-cancel", &archive, &dest), &cancel, |update| {
            if update.completed == 1 {
                cancel.store(true, Ordering::SeqCst);
            }
        })
        .unwrap();
        assert_eq!(result.status, ExtractStatus::Cancelled, "archive: {name}");
        assert_eq!(result.extracted_count, 1, "archive: {name}");
        assert!(dest.join("a.txt").exists(), "archive: {name}");
        assert!(!dest.join("b.txt").exists(), "archive: {name}");
    }

    let _ = fs::remove_dir_all(&dir);
}

#[cfg(windows)]
#[test]
fn keeps_completed_entries_when_a_later_entry_fails_in_a_tar_archive() {
    let dir = temp_dir("partial-tar");
    let archive = dir.join("partial.tar");
    write_tar(&archive, &[("a.txt", b"a"), ("bad?name.txt", b"bad")]);
    let dest = dir.join("dest");
    let cancel = AtomicBool::new(false);

    let result =
        extract_archive(&request("job-partial", &archive, &dest), &cancel, |_| {}).unwrap();

    assert_eq!(result.status, ExtractStatus::Failed);
    assert_eq!(result.extracted_count, 1);
    assert_eq!(result.error.unwrap().code, ErrorCode::IoError);
    assert_eq!(fs::read(dest.join("a.txt")).unwrap(), b"a");
    assert!(!dest.join("bad?name.txt").exists());

    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn rejects_path_escape_in_tar_7z_and_rar_archives() {
    let dir = temp_dir("escape");
    let tar_path = dir.join("evil.tar");
    let mut builder = tar::Builder::new(File::create(&tar_path).unwrap());
    let mut header = tar::Header::new_gnu();
    header.set_size(3);
    header.set_mode(0o644);
    {
        let name = b"../evil.txt";
        let gnu = header.as_gnu_mut().unwrap();
        gnu.name[..name.len()].copy_from_slice(name);
    }
    header.set_cksum();
    builder.append(&header, &b"bad"[..]).unwrap();
    builder.into_inner().unwrap();

    let dest = dir.join("dest-tar");
    let cancel = AtomicBool::new(false);
    let error =
        extract_archive(&request("job-evil-tar", &tar_path, &dest), &cancel, |_| {}).unwrap_err();
    assert_eq!(error.code, ErrorCode::UnsafePath);
    assert!(!dir.join("evil.txt").exists());

    let sevenz_path = dir.join("evil.7z");
    let mut writer = sevenz_rust2::ArchiveWriter::create(&sevenz_path).unwrap();
    writer
        .push_archive_entry(
            sevenz_rust2::ArchiveEntry::new_file("../evil7z.txt"),
            Some(Cursor::new(&b"bad"[..])),
        )
        .unwrap();
    writer.finish().unwrap();
    let dest_7z = dir.join("dest-7z");
    let error = extract_archive(
        &request("job-evil-7z", &sevenz_path, &dest_7z),
        &cancel,
        |_| {},
    )
    .unwrap_err();
    assert_eq!(error.code, ErrorCode::UnsafePath);
    assert!(!dir.join("evil7z.txt").exists());

    let rar_path = dir.join("evil.rar");
    let mut writer = rar_rs::ArchiveWriter::create(&rar_path).unwrap();
    writer.add_bytes("../evil_rar.txt", b"bad").unwrap();
    writer.finish().unwrap();
    let dest_rar = dir.join("dest-rar");
    let result = extract_archive(
        &request("job-evil-rar", &rar_path, &dest_rar),
        &cancel,
        |_| {},
    );
    match result {
        Err(error) => {
            assert_eq!(error.code, ErrorCode::UnsafePath);
        }
        Ok(result) => {
            // If RAR stores a sanitized name, it must stay inside the destination folder.
            assert_eq!(result.status, ExtractStatus::Completed);
            assert!(dest_rar.join("evil_rar.txt").exists());
        }
    }
    assert!(!dir.join("evil_rar.txt").exists());

    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn extracts_duplicate_named_entries_in_a_7z_archive() {
    let dir = temp_dir("duplicate-7z");
    let archive = dir.join("duplicate.7z");
    let mut writer = sevenz_rust2::ArchiveWriter::create(&archive).unwrap();
    for (name, data) in [("a.txt", &b"first"[..]), ("a.txt", &b"second"[..])] {
        writer
            .push_archive_entry(
                sevenz_rust2::ArchiveEntry::new_file(name),
                Some(Cursor::new(data)),
            )
            .unwrap();
    }
    writer.finish().unwrap();

    let dest = dir.join("dest");
    let cancel = AtomicBool::new(false);
    let mut progress = Vec::new();
    let result = extract_archive(
        &request("job-duplicate", &archive, &dest),
        &cancel,
        |update| progress.push(update.completed),
    )
    .unwrap();
    assert_eq!(result.status, ExtractStatus::Completed);
    assert_eq!(result.extracted_count, 2);
    assert_eq!(progress, vec![0, 1, 2]);
    assert_eq!(fs::read(dest.join("a.txt")).unwrap(), b"second");

    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn reports_distinct_korean_errors_for_corrupt_and_unsupported_archives() {
    let dir = temp_dir("errors");
    let corrupt_files = [
        "broken.7z",
        "broken.rar",
        "broken.tar",
        "broken.tar.gz",
        "broken.gz",
    ];
    for name in corrupt_files {
        let path = dir.join(name);
        fs::write(&path, b"not a valid archive").unwrap();
        let error =
            doleun_zip_lib::commands::list_archive(path.to_string_lossy().to_string(), None)
                .unwrap_err();
        assert_eq!(error.code, ErrorCode::CorruptArchive, "archive: {name}");
        assert!(
            error.message.contains("손상"),
            "archive: {name}, message: {}",
            error.message
        );
    }

    let corrupt_gzip_body = dir.join("broken-body.gz");
    let mut gzip_bytes = vec![0x1f, 0x8b, 0x08, 0, 0, 0, 0, 0, 0, 0xff];
    gzip_bytes.extend_from_slice(&[0u8; 32]);
    fs::write(&corrupt_gzip_body, gzip_bytes).unwrap();
    let error = doleun_zip_lib::commands::list_archive(
        corrupt_gzip_body.to_string_lossy().to_string(),
        None,
    )
    .unwrap_err();
    assert_eq!(error.code, ErrorCode::CorruptArchive);

    let unsupported = dir.join("book.alz");
    fs::write(&unsupported, b"ALZ").unwrap();
    let error =
        doleun_zip_lib::commands::list_archive(unsupported.to_string_lossy().to_string(), None)
            .unwrap_err();
    assert_eq!(error.code, ErrorCode::UnsupportedFormat);
    assert!(error.message.contains("지원하지 않는"));

    let _ = fs::remove_dir_all(&dir);
}

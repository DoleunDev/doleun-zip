use std::fs;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, MutexGuard};
use std::thread;
use std::time::Duration;

use doleun_zip_lib::archive::{list_archive_entries, read_entry};
use doleun_zip_lib::conflict::{ConflictAction, ConflictResolution};
use doleun_zip_lib::create::{
    create_zip_with_conflict, inspect_paths, CreateStatus, CreateZipRequest,
};
use doleun_zip_lib::error::ErrorCode;
use doleun_zip_lib::extract::{extract_archive, ExtractRequest, ExtractStatus};
use doleun_zip_lib::progress::RemainingState;

fn temp_dir(name: &str) -> PathBuf {
    let dir =
        std::env::temp_dir().join(format!("doleun_zip_create_{}_{}", name, std::process::id()));
    let _ = fs::remove_dir_all(&dir);
    fs::create_dir_all(&dir).unwrap();
    dir
}

static LARGE_FILE_TEST_LOCK: Mutex<()> = Mutex::new(());

/// 8MB 이상 파일 테스트는 작업자 코어를 모두 쓰므로 한 번에 하나씩 돌려 다른 테스트의 시간 측정을 방해하지 않게 한다.
fn lock_large_file_tests() -> MutexGuard<'static, ()> {
    LARGE_FILE_TEST_LOCK
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

fn write_file(path: &Path, data: &[u8]) {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).unwrap();
    }
    fs::write(path, data).unwrap();
}

fn request(
    job_id: &str,
    output: &Path,
    sources: &[&Path],
    password: Option<&str>,
) -> CreateZipRequest {
    CreateZipRequest {
        job_id: job_id.to_string(),
        output_path: output.to_string_lossy().to_string(),
        sources: sources
            .iter()
            .map(|path| path.to_string_lossy().to_string())
            .collect(),
        password: password.map(str::to_string),
        split_size_bytes: None,
    }
}

fn split_request(
    job_id: &str,
    output: &Path,
    sources: &[&Path],
    password: Option<&str>,
    split_size_bytes: Option<u64>,
) -> CreateZipRequest {
    CreateZipRequest {
        split_size_bytes,
        ..request(job_id, output, sources, password)
    }
}

fn extract_request(archive: &Path, destination: &Path, password: Option<&str>) -> ExtractRequest {
    ExtractRequest {
        job_id: "extract-created".to_string(),
        archive_path: archive.to_string_lossy().to_string(),
        destination: destination.to_string_lossy().to_string(),
        entries: None,
        password: password.map(str::to_string),
    }
}

fn zip_entry_names(path: &Path) -> Vec<String> {
    let file = fs::File::open(path).unwrap();
    let archive = zip::ZipArchive::new(file).unwrap();
    archive
        .file_names()
        .map(|name| name.unwrap().into_owned())
        .collect()
}

fn assert_standard_zip_entry(path: &Path, name: &str, expected: &[u8]) {
    let file = fs::File::open(path).unwrap();
    let mut archive = zip::ZipArchive::new(file).unwrap();
    let mut entry = archive.by_name(name).unwrap();
    assert_eq!(entry.compression(), zip::CompressionMethod::Deflated);
    assert_eq!(entry.crc32(), crc32fast::hash(expected));
    assert_eq!(entry.size(), expected.len() as u64);
    let mut data = Vec::with_capacity(expected.len());
    entry.read_to_end(&mut data).unwrap();
    assert_eq!(data, expected);
}

fn assert_no_partial_files(dir: &Path) {
    let leftovers = temp_files(dir);
    assert!(leftovers.is_empty(), "leftover temp files: {leftovers:?}");
}

fn temp_files(dir: &Path) -> Vec<PathBuf> {
    let mut paths: Vec<PathBuf> = fs::read_dir(dir)
        .unwrap()
        .filter_map(|entry| entry.ok())
        .map(|entry| entry.path())
        .filter(|path| {
            path.file_name()
                .and_then(|name| name.to_str())
                .is_some_and(|name| name.contains("partial"))
        })
        .collect();
    paths.sort();
    paths
}

#[cfg(windows)]
const FILE_ATTRIBUTE_HIDDEN: u32 = 0x2;
#[cfg(windows)]
const FILE_ATTRIBUTE_SYSTEM: u32 = 0x4;

/// Windows 탐색기의 "숨긴 항목 표시"에서도 보이지 않으려면 숨김과 시스템 속성이 모두 있어야 한다.
#[cfg(windows)]
fn hidden_system_attribute(path: &Path) -> Option<bool> {
    use std::os::windows::fs::MetadataExt;

    match fs::metadata(path) {
        Ok(metadata) => {
            let attributes = metadata.file_attributes();
            Some(attributes & FILE_ATTRIBUTE_HIDDEN != 0 && attributes & FILE_ATTRIBUTE_SYSTEM != 0)
        }
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => None,
        Err(error) => panic!("failed to read attributes of {}: {error}", path.display()),
    }
}

#[cfg(not(windows))]
fn hidden_system_attribute(_path: &Path) -> Option<bool> {
    Some(true)
}

#[cfg(windows)]
fn no_hidden_or_system_attribute(path: &Path) -> Option<bool> {
    use std::os::windows::fs::MetadataExt;

    match fs::metadata(path) {
        Ok(metadata) => {
            Some(metadata.file_attributes() & (FILE_ATTRIBUTE_HIDDEN | FILE_ATTRIBUTE_SYSTEM) == 0)
        }
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => None,
        Err(error) => panic!("failed to read attributes of {}: {error}", path.display()),
    }
}

#[cfg(not(windows))]
fn no_hidden_or_system_attribute(path: &Path) -> Option<bool> {
    fs::metadata(path).ok().map(|_| true)
}

fn visible_temp_files(dir: &Path) -> Vec<String> {
    temp_files(dir)
        .into_iter()
        .filter(|path| hidden_system_attribute(path) == Some(false))
        .map(|path| {
            path.file_name()
                .unwrap_or_default()
                .to_string_lossy()
                .into_owned()
        })
        .collect()
}

fn assert_normal_file(path: &Path) {
    assert_eq!(
        no_hidden_or_system_attribute(path),
        Some(true),
        "final file must be a normal file without hidden/system attributes: {}",
        path.display()
    );
}

/// Windows에서 다른 프로세스가 이 파일을 지우거나 이름 바꾸지 못하게 잠근다.
#[cfg(windows)]
fn lock_without_delete_sharing(path: &Path) -> fs::File {
    use std::os::windows::fs::OpenOptionsExt;

    const FILE_SHARE_READ: u32 = 0x1;
    const FILE_SHARE_WRITE: u32 = 0x2;
    fs::OpenOptions::new()
        .read(true)
        .write(true)
        .share_mode(FILE_SHARE_READ | FILE_SHARE_WRITE)
        .open(path)
        .unwrap()
}

fn is_spool_temp(path: &Path) -> bool {
    path.file_name()
        .and_then(|name| name.to_str())
        .is_some_and(|name| name.contains(".partial."))
}

fn observe_temp_files(
    dir: &Path,
    saw_partial: &mut bool,
    saw_spool: &mut bool,
    visible: &mut Vec<String>,
) {
    for path in temp_files(dir) {
        if is_spool_temp(&path) {
            *saw_spool = true;
        } else {
            *saw_partial = true;
        }
    }
    visible.extend(visible_temp_files(dir));
}

fn pattern_bytes(size: usize, seed: u64) -> Vec<u8> {
    let mut state = seed | 1;
    let mut bytes = Vec::with_capacity(size);
    for index in 0..size {
        state ^= state << 13;
        state ^= state >> 7;
        state ^= state << 17;
        if index % 3 == 0 {
            bytes.push(b'a' + ((state >> 8) as u8 % 26));
        } else {
            bytes.push((state >> 16) as u8);
        }
    }
    bytes
}

fn deflate_stream_size(data: &[u8], level: u32) -> usize {
    let mut encoder =
        flate2::write::DeflateEncoder::new(Vec::new(), flate2::Compression::new(level));
    encoder.write_all(data).unwrap();
    encoder.finish().unwrap().len()
}

/// 8MB 이상 항목이 4MB 블록을 각각 독립 압축하고 Sync로 닫은 뒤 빈 최종 블록을 붙이는 크기.
fn blockwise_deflate_size(data: &[u8], level: u32, block_size: usize) -> usize {
    let mut total = 2; // 마지막 빈 최종 Deflate 블록
    for block in data.chunks(block_size) {
        let mut compressor = flate2::Compress::new(flate2::Compression::new(level), false);
        let mut out = Vec::with_capacity(block.len() + block.len() / 16 + 256 * 1024);
        let mut consumed = 0usize;
        while consumed < block.len() {
            if out.capacity() - out.len() < 64 * 1024 {
                out.reserve(64 * 1024);
            }
            let before_in = compressor.total_in();
            let before_out = compressor.total_out();
            compressor
                .compress_vec(&block[consumed..], &mut out, flate2::FlushCompress::None)
                .unwrap();
            let advanced_in = (compressor.total_in() - before_in) as usize;
            let advanced_out = compressor.total_out() - before_out;
            consumed += advanced_in;
            assert!(advanced_in > 0 || advanced_out > 0);
        }
        loop {
            if out.capacity() - out.len() < 256 * 1024 {
                out.reserve(256 * 1024);
            }
            let spare = out.capacity() - out.len();
            let before_out = compressor.total_out();
            compressor
                .compress_vec(&[], &mut out, flate2::FlushCompress::Sync)
                .unwrap();
            if ((compressor.total_out() - before_out) as usize) < spare {
                break;
            }
        }
        total += out.len();
    }
    total
}

fn created_entry_compressed_size(path: &Path, name: &str) -> u64 {
    let file = fs::File::open(path).unwrap();
    let mut archive = zip::ZipArchive::new(file).unwrap();
    let size = archive.by_name(name).unwrap().compressed_size();
    size
}

#[test]
fn creates_a_zip_from_a_folder_and_extracts_it_again() {
    let dir = temp_dir("folder");
    let folder = dir.join("만화");
    write_file(&folder.join("001.png"), b"one");
    write_file(&folder.join("2화").join("002.png"), b"two");
    fs::create_dir_all(folder.join("empty")).unwrap();
    let output = dir.join("만화.zip");
    let cancel = AtomicBool::new(false);
    let mut progress = Vec::new();

    let result = create_zip_with_conflict(
        &request("job-folder", &output, &[&folder], None),
        &cancel,
        |update| progress.push(update),
        |_| panic!("no conflict expected"),
    )
    .unwrap();

    assert_eq!(result.status, CreateStatus::Completed);
    assert_eq!(result.added_count, 2);
    assert_eq!(result.output_path, output.to_string_lossy());
    assert!(output.exists());
    assert_eq!(progress.first().unwrap().total, 2);
    assert_eq!(progress.last().unwrap().completed, 2);
    assert!(progress.iter().all(|update| update.job_id == "job-folder"));
    assert!(progress.iter().all(|update| update.total_bytes == 6));
    assert_eq!(progress.first().unwrap().processed_bytes, 0);
    assert_eq!(progress.last().unwrap().processed_bytes, 6);
    for update in &progress {
        match update.remaining_state {
            RemainingState::Ready => assert!(update.remaining_seconds.is_some()),
            RemainingState::Calculating | RemainingState::Unavailable => {
                assert!(update.remaining_seconds.is_none());
            }
        }
    }

    let listing = list_archive_entries(&output, None).unwrap();
    let names: Vec<&str> = listing
        .entries
        .iter()
        .map(|entry| entry.path.as_str())
        .collect();
    assert!(names.contains(&"만화/001.png"));
    assert!(names.contains(&"만화/2화/002.png"));
    assert_eq!(
        read_entry(&output, "만화/2화/002.png", None).unwrap(),
        b"two"
    );

    let dest = dir.join("extracted");
    let extracted =
        extract_archive(&extract_request(&output, &dest, None), &cancel, |_| {}).unwrap();
    assert_eq!(extracted.status, ExtractStatus::Completed);
    assert_eq!(fs::read(dest.join("만화/001.png")).unwrap(), b"one");
    assert_eq!(fs::read(dest.join("만화/2화/002.png")).unwrap(), b"two");

    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn creates_a_zip_from_multiple_sources_at_the_root() {
    let dir = temp_dir("multiple");
    let first = dir.join("a.txt");
    let second_folder = dir.join("folder");
    write_file(&first, b"a");
    write_file(&second_folder.join("b.txt"), b"b");
    let output = dir.join("bundle.zip");
    let cancel = AtomicBool::new(false);

    let result = create_zip_with_conflict(
        &request("job-multi", &output, &[&first, &second_folder], None),
        &cancel,
        |_| {},
        |_| panic!("no conflict expected"),
    )
    .unwrap();

    assert_eq!(result.status, CreateStatus::Completed);
    assert_eq!(result.added_count, 2);
    let listing = list_archive_entries(&output, None).unwrap();
    let names: Vec<&str> = listing
        .entries
        .iter()
        .map(|entry| entry.path.as_str())
        .collect();
    assert!(names.contains(&"a.txt"));
    assert!(names.contains(&"folder/b.txt"));

    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn creates_a_zipcrypto_encrypted_zip_readable_by_doleun_zip() {
    let dir = temp_dir("password");
    let source = dir.join("secret.txt");
    write_file(&source, b"top secret");
    let output = dir.join("secret.zip");
    let cancel = AtomicBool::new(false);

    let result = create_zip_with_conflict(
        &request("job-secret", &output, &[&source], Some("open-sesame")),
        &cancel,
        |_| {},
        |_| panic!("no conflict expected"),
    )
    .unwrap();
    assert_eq!(result.status, CreateStatus::Completed);

    let listing = list_archive_entries(&output, None).unwrap();
    assert!(listing.password_required);

    let wrong = list_archive_entries(&output, Some("wrong")).unwrap_err();
    assert_eq!(wrong.code, ErrorCode::WrongPassword);

    let opened = list_archive_entries(&output, Some("open-sesame")).unwrap();
    assert!(!opened.password_required);
    assert_eq!(opened.entries[0].path, "secret.txt");

    let raw = read_entry(&output, "secret.txt", Some("open-sesame")).unwrap();
    assert_eq!(raw, b"top secret");

    let dest = dir.join("extracted");
    let extracted = extract_archive(
        &extract_request(&output, &dest, Some("open-sesame")),
        &cancel,
        |_| {},
    )
    .unwrap();
    assert_eq!(extracted.status, ExtractStatus::Completed);
    assert_eq!(fs::read(dest.join("secret.txt")).unwrap(), b"top secret");

    // 로컬 헤더의 암호화 플래그(bit 0)가 켜져 있어야 표준 ZipCrypto로 읽힌다.
    let bytes = fs::read(&output).unwrap();
    let flags = u16::from_le_bytes([bytes[6], bytes[7]]);
    assert_ne!(flags & 0x0001, 0);

    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn resolves_output_conflicts_with_overwrite_rename_or_cancel() {
    let dir = temp_dir("conflict");
    let source = dir.join("note.txt");
    write_file(&source, b"new");
    let output = dir.join("bundle.zip");
    write_file(&output, b"old");
    let cancel = AtomicBool::new(false);

    let renamed = create_zip_with_conflict(
        &request("job-rename", &output, &[&source], None),
        &cancel,
        |_| {},
        |prompt| {
            assert_eq!(prompt.job_id, "job-rename");
            Ok(ConflictResolution {
                action: ConflictAction::Rename,
                apply_all: false,
            })
        },
    )
    .unwrap();
    let renamed_path = PathBuf::from(&renamed.output_path);
    assert_eq!(renamed.status, CreateStatus::Completed);
    assert_eq!(renamed_path, dir.join("bundle (1).zip"));
    assert!(renamed_path.exists());
    assert_eq!(fs::read(&output).unwrap(), b"old");

    let overwritten = create_zip_with_conflict(
        &request("job-overwrite", &output, &[&source], None),
        &cancel,
        |_| {},
        |_| {
            Ok(ConflictResolution {
                action: ConflictAction::Overwrite,
                apply_all: false,
            })
        },
    )
    .unwrap();
    assert_eq!(overwritten.status, CreateStatus::Completed);
    assert_eq!(overwritten.output_path, output.to_string_lossy());
    assert_ne!(fs::read(&output).unwrap(), b"old");
    assert_normal_file(&renamed_path);
    assert_normal_file(&output);
    assert_no_partial_files(&dir);

    fs::write(&output, b"keep").unwrap();
    let cancelled = create_zip_with_conflict(
        &request("job-cancel", &output, &[&source], None),
        &cancel,
        |_| {},
        |_| {
            Ok(ConflictResolution {
                action: ConflictAction::Skip,
                apply_all: false,
            })
        },
    )
    .unwrap();
    assert_eq!(cancelled.status, CreateStatus::Cancelled);
    assert_eq!(cancelled.added_count, 0);
    assert_eq!(fs::read(&output).unwrap(), b"keep");
    assert_normal_file(&output);
    assert_no_partial_files(&dir);

    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn cancelling_midway_removes_the_partial_output_and_keeps_existing_file() {
    let dir = temp_dir("cancel");
    let folder = dir.join("many");
    write_file(&folder.join("a.txt"), b"a");
    write_file(&folder.join("b.txt"), b"b");
    let output = dir.join("many.zip");
    write_file(&output, b"existing archive");
    let cancel = AtomicBool::new(false);

    let result = create_zip_with_conflict(
        &request("job-cancel-midway", &output, &[&folder], None),
        &cancel,
        |update| {
            if update.completed == 1 {
                cancel.store(true, Ordering::SeqCst);
            }
        },
        |_| {
            Ok(ConflictResolution {
                action: ConflictAction::Overwrite,
                apply_all: false,
            })
        },
    )
    .unwrap();

    assert_eq!(result.status, CreateStatus::Cancelled);
    assert_eq!(fs::read(&output).unwrap(), b"existing archive");
    let leftovers: Vec<String> = fs::read_dir(&dir)
        .unwrap()
        .filter_map(|entry| entry.ok())
        .map(|entry| entry.file_name().to_string_lossy().into_owned())
        .filter(|name| name.contains("partial"))
        .collect();
    assert!(leftovers.is_empty());

    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn inspect_paths_reports_file_and_folder_information() {
    let dir = temp_dir("inspect");
    let file = dir.join("note.txt");
    let folder = dir.join("folder");
    write_file(&file, b"note");
    fs::create_dir_all(&folder).unwrap();

    let infos = inspect_paths(&[
        file.to_string_lossy().to_string(),
        folder.to_string_lossy().to_string(),
    ])
    .unwrap();
    assert_eq!(infos.len(), 2);
    assert_eq!(infos[0].name, "note.txt");
    assert!(!infos[0].is_dir);
    assert_eq!(infos[1].name, "folder");
    assert!(infos[1].is_dir);

    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn reports_creation_specific_errors_for_output_folders() {
    let dir = temp_dir("output-dir");
    let source = dir.join("a.txt");
    write_file(&source, b"a");
    let output = dir.join("out.zip");
    fs::create_dir_all(&output).unwrap();
    let cancel = AtomicBool::new(false);

    let error = create_zip_with_conflict(
        &request("job-output-dir", &output, &[&source], None),
        &cancel,
        |_| {},
        |_| panic!("an existing folder must not prompt for overwrite"),
    )
    .unwrap_err();
    assert_eq!(error.code, ErrorCode::NameConflict);
    assert!(error.message.contains("압축하기"));

    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn serializes_create_contract_payloads_in_camel_case_json() {
    let dir = temp_dir("contract");
    let source = dir.join("a.txt");
    write_file(&source, b"a");
    let output = dir.join("contract.zip");
    let cancel = AtomicBool::new(false);
    let mut first_progress = None;

    let result = create_zip_with_conflict(
        &request("job-json", &output, &[&source], None),
        &cancel,
        |update| {
            if first_progress.is_none() {
                first_progress = Some(update);
            }
        },
        |_| panic!("no conflict expected"),
    )
    .unwrap();
    let value = serde_json::to_value(&result).unwrap();
    assert_eq!(value["status"], "completed");
    assert_eq!(value["addedCount"], 1);
    assert_eq!(value["outputPath"], output.to_string_lossy().as_ref());
    assert!(value["error"].is_null());
    let progress = serde_json::to_value(first_progress.unwrap()).unwrap();
    assert_eq!(progress["jobId"], "job-json");
    assert_eq!(progress["completed"], 0);
    assert_eq!(progress["total"], 1);
    assert_eq!(progress["processedBytes"], 0);
    assert_eq!(progress["totalBytes"], 1);
    assert!(progress["elapsedMs"].is_number());
    assert!(progress["speedBytesPerSecond"].is_number());
    assert!(progress["remainingSeconds"].is_null());
    assert_eq!(progress["remainingState"], "calculating");

    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn keeps_deterministic_entry_order_for_many_entries_and_empty_folders() {
    let dir = temp_dir("order");
    let folder = dir.join("many");
    write_file(&folder.join("a.txt"), b"alpha");
    fs::create_dir_all(folder.join("empty")).unwrap();
    write_file(&folder.join("sub").join("b.txt"), b"beta");
    write_file(&folder.join("sub").join("c.txt"), b"gamma");
    let outside = dir.join("z.txt");
    write_file(&outside, b"omega");
    let output = dir.join("order.zip");
    let cancel = AtomicBool::new(false);

    let result = create_zip_with_conflict(
        &request("job-order", &output, &[&folder, &outside], None),
        &cancel,
        |_| {},
        |_| panic!("no conflict expected"),
    )
    .unwrap();
    assert_eq!(result.status, CreateStatus::Completed);
    assert_eq!(result.added_count, 4);
    assert_no_partial_files(&dir);
    assert_eq!(
        zip_entry_names(&output),
        vec![
            "many/",
            "many/a.txt",
            "many/empty/",
            "many/sub/",
            "many/sub/b.txt",
            "many/sub/c.txt",
            "z.txt",
        ]
    );
    assert_eq!(read_entry(&output, "many/a.txt", None).unwrap(), b"alpha");
    assert_eq!(
        read_entry(&output, "many/sub/b.txt", None).unwrap(),
        b"beta"
    );
    assert_eq!(
        read_entry(&output, "many/sub/c.txt", None).unwrap(),
        b"gamma"
    );
    assert_eq!(read_entry(&output, "z.txt", None).unwrap(), b"omega");

    let dest = dir.join("extracted");
    let extracted =
        extract_archive(&extract_request(&output, &dest, None), &cancel, |_| {}).unwrap();
    assert_eq!(extracted.status, ExtractStatus::Completed);
    assert_eq!(fs::read(dest.join("many/a.txt")).unwrap(), b"alpha");
    assert_eq!(fs::read(dest.join("many/sub/b.txt")).unwrap(), b"beta");
    assert_eq!(fs::read(dest.join("many/sub/c.txt")).unwrap(), b"gamma");
    assert_eq!(fs::read(dest.join("z.txt")).unwrap(), b"omega");

    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn creates_and_extracts_large_files_in_chunks() {
    let dir = temp_dir("large");
    let folder = dir.join("bundle");
    let big_one = pattern_bytes(3 * 1024 * 1024 + 777, 0x1111);
    let big_two = pattern_bytes(2 * 1024 * 1024 + 13, 0x9999);
    write_file(&folder.join("big.bin"), &big_one);
    write_file(&folder.join("sub").join("second.bin"), &big_two);
    write_file(&folder.join("note.txt"), b"small note");
    let output = dir.join("large.zip");
    let cancel = AtomicBool::new(false);

    let result = create_zip_with_conflict(
        &request("job-large", &output, &[&folder], None),
        &cancel,
        |_| {},
        |_| panic!("no conflict expected"),
    )
    .unwrap();
    assert_eq!(result.status, CreateStatus::Completed);
    assert_eq!(result.added_count, 3);
    assert_no_partial_files(&dir);
    assert_eq!(
        zip_entry_names(&output),
        vec![
            "bundle/",
            "bundle/big.bin",
            "bundle/note.txt",
            "bundle/sub/",
            "bundle/sub/second.bin",
        ]
    );
    assert_eq!(
        read_entry(&output, "bundle/big.bin", None).unwrap(),
        big_one
    );
    assert_eq!(
        read_entry(&output, "bundle/note.txt", None).unwrap(),
        b"small note"
    );
    assert_eq!(
        read_entry(&output, "bundle/sub/second.bin", None).unwrap(),
        big_two
    );

    let dest = dir.join("extracted");
    let extracted =
        extract_archive(&extract_request(&output, &dest, None), &cancel, |_| {}).unwrap();
    assert_eq!(extracted.status, ExtractStatus::Completed);
    assert_eq!(fs::read(dest.join("bundle/big.bin")).unwrap(), big_one);
    assert_eq!(
        fs::read(dest.join("bundle/note.txt")).unwrap(),
        b"small note"
    );
    assert_eq!(
        fs::read(dest.join("bundle/sub/second.bin")).unwrap(),
        big_two
    );

    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn creates_and_extracts_a_single_large_file_as_one_stream() {
    let dir = temp_dir("single-large");
    let source = dir.join("movie.bin");
    let data = pattern_bytes(2 * 1024 * 1024 + 99, 0xabcd);
    write_file(&source, &data);
    let output = dir.join("movie.zip");
    let cancel = AtomicBool::new(false);

    let result = create_zip_with_conflict(
        &request("job-single-large", &output, &[&source], None),
        &cancel,
        |_| {},
        |_| panic!("no conflict expected"),
    )
    .unwrap();
    assert_eq!(result.status, CreateStatus::Completed);
    assert_eq!(result.added_count, 1);
    assert_eq!(zip_entry_names(&output), vec!["movie.bin"]);
    assert_eq!(read_entry(&output, "movie.bin", None).unwrap(), data);

    let dest = dir.join("extracted");
    let extracted =
        extract_archive(&extract_request(&output, &dest, None), &cancel, |_| {}).unwrap();
    assert_eq!(extracted.status, ExtractStatus::Completed);
    assert_eq!(fs::read(dest.join("movie.bin")).unwrap(), data);

    let _ = fs::remove_dir_all(&dir);
}

/// zlib-rs에서 레벨 9가 레벨 6보다 확실히 작게 나오는 반복 구간을 앞에 둔 입력.
/// 나머지는 빠르게 압축되는 무작위 바이트라 테스트가 오래 걸리지 않는다.
fn level_test_bytes(size: usize, seed: u64) -> Vec<u8> {
    let mut state = seed | 1;
    let mut bytes = Vec::with_capacity(size);
    let repetitive = size.min(256 * 1024);
    for index in 0..size {
        state ^= state << 13;
        state ^= state >> 7;
        state ^= state << 17;
        if index < repetitive && index % 8 != 0 {
            bytes.push(b'a' + ((state >> 8) as u8 % 2));
        } else {
            bytes.push((state >> 16) as u8);
        }
    }
    bytes
}

#[test]
fn small_entry_stream_uses_compression_level_9_and_is_smaller_than_level_6() {
    let dir = temp_dir("level-small");
    let source = dir.join("data.bin");
    let data = level_test_bytes(1024 * 1024, 0x1357);
    write_file(&source, &data);
    let output = dir.join("data.zip");
    let cancel = AtomicBool::new(false);

    let result = create_zip_with_conflict(
        &request("job-level-small", &output, &[&source], None),
        &cancel,
        |_| {},
        |_| panic!("no conflict expected"),
    )
    .unwrap();
    assert_eq!(result.status, CreateStatus::Completed);
    assert_standard_zip_entry(&output, "data.bin", &data);

    let compressed = created_entry_compressed_size(&output, "data.bin");
    let level_6 = deflate_stream_size(&data, 6) as u64;
    let level_9 = deflate_stream_size(&data, 9) as u64;
    assert!(
        level_9 < level_6,
        "test data must compress better at level 9"
    );
    assert_eq!(compressed, level_9);
    assert!(compressed < level_6);

    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn large_entry_blocks_use_compression_level_9_and_are_smaller_than_level_6() {
    let _guard = lock_large_file_tests();
    let dir = temp_dir("level-large");
    let folder = dir.join("bundle");
    let data = level_test_bytes(8 * 1024 * 1024 + 45_679, 0x2468);
    write_file(&folder.join("big.bin"), &data);
    let output = dir.join("bundle.zip");
    let cancel = AtomicBool::new(false);

    let result = create_zip_with_conflict(
        &request("job-level-large", &output, &[&folder], None),
        &cancel,
        |_| {},
        |_| panic!("no conflict expected"),
    )
    .unwrap();
    assert_eq!(result.status, CreateStatus::Completed);
    assert_standard_zip_entry(&output, "bundle/big.bin", &data);

    let block_size = 4 * 1024 * 1024;
    let compressed = created_entry_compressed_size(&output, "bundle/big.bin");
    let level_6 = blockwise_deflate_size(&data, 6, block_size) as u64;
    let level_9 = blockwise_deflate_size(&data, 9, block_size) as u64;
    assert!(
        level_9 < level_6,
        "test data must compress better at level 9"
    );
    assert_eq!(compressed, level_9);
    assert!(compressed < level_6);

    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn creates_a_password_protected_zip_with_multiple_files_and_order() {
    let dir = temp_dir("password-multi");
    let folder = dir.join("vault");
    let big = pattern_bytes(1536 * 1024 + 31, 0x4242);
    write_file(&folder.join("first.txt"), b"first secret");
    write_file(&folder.join("big.bin"), &big);
    fs::create_dir_all(folder.join("empty")).unwrap();
    write_file(&folder.join("last.txt"), b"last secret");
    let output = dir.join("vault.zip");
    let cancel = AtomicBool::new(false);

    let result = create_zip_with_conflict(
        &request("job-vault", &output, &[&folder], Some("open-sesame")),
        &cancel,
        |_| {},
        |_| panic!("no conflict expected"),
    )
    .unwrap();
    assert_eq!(result.status, CreateStatus::Completed);
    assert_eq!(result.added_count, 3);
    assert_no_partial_files(&dir);
    assert_eq!(
        zip_entry_names(&output),
        vec![
            "vault/",
            "vault/big.bin",
            "vault/empty/",
            "vault/first.txt",
            "vault/last.txt",
        ]
    );

    let wrong = list_archive_entries(&output, Some("wrong")).unwrap_err();
    assert_eq!(wrong.code, ErrorCode::WrongPassword);
    let opened = list_archive_entries(&output, Some("open-sesame")).unwrap();
    assert!(!opened.password_required);
    assert_eq!(opened.entries.len(), 5);
    let files: Vec<&str> = opened
        .entries
        .iter()
        .filter(|entry| !entry.is_dir)
        .map(|entry| entry.path.as_str())
        .collect();
    assert_eq!(
        files,
        vec!["vault/big.bin", "vault/first.txt", "vault/last.txt"]
    );
    assert_eq!(
        read_entry(&output, "vault/big.bin", Some("open-sesame")).unwrap(),
        big
    );
    assert_eq!(
        read_entry(&output, "vault/first.txt", Some("open-sesame")).unwrap(),
        b"first secret"
    );
    assert_eq!(
        read_entry(&output, "vault/last.txt", Some("open-sesame")).unwrap(),
        b"last secret"
    );

    let dest = dir.join("extracted");
    let extracted = extract_archive(
        &extract_request(&output, &dest, Some("open-sesame")),
        &cancel,
        |_| {},
    )
    .unwrap();
    assert_eq!(extracted.status, ExtractStatus::Completed);
    assert_eq!(fs::read(dest.join("vault/big.bin")).unwrap(), big);
    assert_eq!(
        fs::read(dest.join("vault/first.txt")).unwrap(),
        b"first secret"
    );
    assert_eq!(
        fs::read(dest.join("vault/last.txt")).unwrap(),
        b"last secret"
    );

    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn cancelling_parallel_compression_leaves_no_partial_or_spool_files() {
    let dir = temp_dir("cancel-parallel");
    let folder = dir.join("big");
    for index in 0..5u64 {
        let data = pattern_bytes(2 * 1024 * 1024 + index as usize, 0x1000 + index);
        write_file(&folder.join(format!("part-{index}.bin")), &data);
    }
    let output = dir.join("big.zip");
    write_file(&output, b"existing archive");
    let cancel = AtomicBool::new(false);
    let mut saw_partial = false;
    let mut visible = Vec::new();

    let result = create_zip_with_conflict(
        &request("job-cancel-parallel", &output, &[&folder], None),
        &cancel,
        |update| {
            for path in temp_files(&dir) {
                if !is_spool_temp(&path) {
                    saw_partial = true;
                }
            }
            visible.extend(visible_temp_files(&dir));
            if update.completed == 1 {
                cancel.store(true, Ordering::SeqCst);
            }
        },
        |_| {
            Ok(ConflictResolution {
                action: ConflictAction::Overwrite,
                apply_all: false,
            })
        },
    )
    .unwrap();

    assert_eq!(result.status, CreateStatus::Cancelled);
    assert_eq!(result.added_count, 0);
    assert!(saw_partial, "partial output was not observed before cancel");
    assert!(
        visible.is_empty(),
        "visible temp files during cancel: {visible:?}"
    );
    assert_eq!(fs::read(&output).unwrap(), b"existing archive");
    let mut leftover: Vec<String> = fs::read_dir(&dir)
        .unwrap()
        .filter_map(|entry| entry.ok())
        .map(|entry| entry.file_name().to_string_lossy().into_owned())
        .collect();
    leftover.sort();
    assert_eq!(leftover, vec!["big".to_string(), "big.zip".to_string()]);

    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn hides_partial_file_for_small_files_during_progress_and_cleans_up() {
    let dir = temp_dir("hidden-small");
    let source = dir.join("note.txt");
    write_file(&source, b"small note");
    let output = dir.join("note.zip");
    let cancel = AtomicBool::new(false);
    let mut saw_partial = false;
    let mut visible = Vec::new();

    let result = create_zip_with_conflict(
        &request("job-hidden-small", &output, &[&source], None),
        &cancel,
        |_| {
            if temp_files(&dir).iter().any(|path| !is_spool_temp(path)) {
                saw_partial = true;
            }
            visible.extend(visible_temp_files(&dir));
        },
        |_| panic!("no conflict expected"),
    )
    .unwrap();

    assert_eq!(result.status, CreateStatus::Completed);
    assert!(
        saw_partial,
        "partial output was not observed during progress"
    );
    assert!(visible.is_empty(), "visible temp files: {visible:?}");
    assert!(temp_files(&dir).is_empty());
    assert_normal_file(&output);

    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn temp_partial_keeps_hidden_and_system_attributes_until_it_becomes_final() {
    let dir = temp_dir("temp-attributes");
    let source = dir.join("note.txt");
    write_file(&source, b"new content");
    let output = dir.join("note.zip");
    write_file(&output, b"old archive");
    let cancel = AtomicBool::new(false);
    let mut saw_partial = false;
    let mut visible = Vec::new();

    let result = create_zip_with_conflict(
        &request("job-temp-attributes", &output, &[&source], None),
        &cancel,
        |_| {
            for path in temp_files(&dir) {
                if !is_spool_temp(&path) {
                    saw_partial = true;
                }
            }
            visible.extend(visible_temp_files(&dir));
            assert_normal_file(&output);
        },
        |_| {
            Ok(ConflictResolution {
                action: ConflictAction::Overwrite,
                apply_all: false,
            })
        },
    )
    .unwrap();

    assert_eq!(result.status, CreateStatus::Completed);
    assert!(
        saw_partial,
        "partial output was not observed during progress"
    );
    assert!(
        visible.is_empty(),
        "temp files without hidden+system attributes during creation: {visible:?}"
    );
    assert!(temp_files(&dir).is_empty());
    assert_normal_file(&output);
    assert_eq!(
        read_entry(&output, "note.txt", None).unwrap(),
        b"new content"
    );

    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn hides_temporary_spool_and_partial_files_during_creation_and_cleans_up() {
    let dir = temp_dir("hidden-complete");
    let folder = dir.join("bundle");
    let large = pattern_bytes(4 * 1024 * 1024, 0x5151);
    let second = pattern_bytes(2 * 1024 * 1024 + 17, 0x9292);
    write_file(&folder.join("a-large.bin"), &large);
    write_file(&folder.join("b-spool.bin"), &second);
    let output = dir.join("bundle.zip");
    let cancel = AtomicBool::new(false);
    let mut saw_partial = false;
    let mut saw_spool = false;
    let mut visible = Vec::new();

    let result = create_zip_with_conflict(
        &request("job-hidden", &output, &[&folder], None),
        &cancel,
        |_| {
            for path in temp_files(&dir) {
                if is_spool_temp(&path) {
                    saw_spool = true;
                } else {
                    saw_partial = true;
                }
            }
            visible.extend(visible_temp_files(&dir));
        },
        |_| panic!("no conflict expected"),
    )
    .unwrap();

    assert_eq!(result.status, CreateStatus::Completed);
    assert_eq!(result.added_count, 2);
    assert!(
        visible.is_empty(),
        "temp files without hidden+system attributes during creation: {visible:?}"
    );
    assert!(
        saw_partial,
        "partial output file was not observed in progress callbacks"
    );
    assert!(
        saw_spool,
        "spool file was not observed in progress callbacks"
    );
    assert!(temp_files(&dir).is_empty());
    assert_normal_file(&output);
    assert_eq!(
        read_entry(&output, "bundle/a-large.bin", None).unwrap(),
        large
    );
    assert_eq!(
        read_entry(&output, "bundle/b-spool.bin", None).unwrap(),
        second
    );

    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn failed_creation_cleans_up_temporary_files_and_keeps_existing_output() {
    let dir = temp_dir("hidden-error");
    let source = dir.join("vanishing.txt");
    write_file(&source, b"data");
    let output = dir.join("bundle.zip");
    write_file(&output, b"existing archive");
    let cancel = AtomicBool::new(false);
    let mut first_progress = true;
    let mut visible = Vec::new();

    let result = create_zip_with_conflict(
        &request("job-hidden-error", &output, &[&source], None),
        &cancel,
        |_| {
            visible.extend(visible_temp_files(&dir));
            if first_progress {
                first_progress = false;
                fs::remove_file(&source).unwrap();
            }
        },
        |_| {
            Ok(ConflictResolution {
                action: ConflictAction::Overwrite,
                apply_all: false,
            })
        },
    )
    .unwrap();

    assert_eq!(result.status, CreateStatus::Failed);
    assert_eq!(result.added_count, 0);
    let error = result.error.unwrap();
    assert_eq!(error.code, ErrorCode::IoError);
    assert_eq!(error.message, "파일을 읽을 수 없습니다.");
    assert!(visible.is_empty(), "visible temp files: {visible:?}");
    assert!(temp_files(&dir).is_empty());
    assert_eq!(fs::read(&output).unwrap(), b"existing archive");

    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn reports_monotonic_byte_progress_for_parallel_compression() {
    let dir = temp_dir("parallel-progress");
    let folder = dir.join("bundle");
    let mut expected_total = 0u64;
    for index in 0..4u64 {
        let data = pattern_bytes(256 * 1024 + index as usize * 101, 0x2000 + index);
        expected_total += data.len() as u64;
        write_file(&folder.join(format!("part-{index}.bin")), &data);
    }
    write_file(&folder.join("note.txt"), b"note");
    expected_total += 4;
    let output = dir.join("bundle.zip");
    let cancel = AtomicBool::new(false);
    let mut progress = Vec::new();

    let result = create_zip_with_conflict(
        &request("job-progress", &output, &[&folder], None),
        &cancel,
        |update| progress.push(update),
        |_| panic!("no conflict expected"),
    )
    .unwrap();

    assert_eq!(result.status, CreateStatus::Completed);
    assert_eq!(result.added_count, 5);
    let processed: Vec<u64> = progress
        .iter()
        .map(|update| update.processed_bytes)
        .collect();
    assert_eq!(progress.first().unwrap().processed_bytes, 0);
    assert!(processed.windows(2).all(|pair| pair[1] >= pair[0]));
    assert_eq!(*processed.last().unwrap(), expected_total);
    assert!(progress
        .iter()
        .all(|update| update.total_bytes == expected_total));
    let elapsed: Vec<u64> = progress.iter().map(|update| update.elapsed_ms).collect();
    assert!(elapsed.windows(2).all(|pair| pair[1] >= pair[0]));
    assert!(progress
        .iter()
        .all(|update| update.remaining_state != RemainingState::Ready
            || update.remaining_seconds.is_some()));

    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn reports_large_file_as_current_entry_while_blocks_are_processed() {
    let _guard = lock_large_file_tests();
    let dir = temp_dir("block-current");
    let folder = dir.join("bundle");
    let big = pattern_bytes(8 * 1024 * 1024 + 12_345, 0x7777);
    write_file(&folder.join("big.bin"), &big);
    let output = dir.join("bundle.zip");
    let cancel = AtomicBool::new(false);
    let mut progress = Vec::new();

    let result = create_zip_with_conflict(
        &request("job-block-current", &output, &[&folder], None),
        &cancel,
        |update| progress.push(update),
        |_| panic!("no conflict expected"),
    )
    .unwrap();

    assert_eq!(result.status, CreateStatus::Completed);
    assert_eq!(result.added_count, 1);
    assert!(
        progress.iter().any(|update| {
            update.current_entry.as_deref() == Some("bundle/big.bin")
                && update.completed == 0
                && update.processed_bytes > 0
        }),
        "large file was not reported as the current entry while blocks were processed"
    );
    let last = progress.last().unwrap();
    assert_eq!(last.completed, 1);
    assert_eq!(last.processed_bytes, big.len() as u64);
    assert_eq!(read_entry(&output, "bundle/big.bin", None).unwrap(), big);

    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn compresses_and_extracts_files_around_threshold_and_block_boundaries() {
    let _guard = lock_large_file_tests();
    let dir = temp_dir("block-boundaries");
    let folder = dir.join("boundary");
    let under = pattern_bytes(8 * 1024 * 1024 - 1, 0xa1a1);
    let exact = pattern_bytes(8 * 1024 * 1024, 0xb2b2);
    let over = pattern_bytes(8 * 1024 * 1024 + 12_345, 0xc3c3);
    write_file(&folder.join("a-under.bin"), &under);
    write_file(&folder.join("b-exact.bin"), &exact);
    write_file(&folder.join("c-over.bin"), &over);
    let output = dir.join("boundary.zip");
    let cancel = AtomicBool::new(false);

    let result = create_zip_with_conflict(
        &request("job-block-boundaries", &output, &[&folder], None),
        &cancel,
        |_| {},
        |_| panic!("no conflict expected"),
    )
    .unwrap();

    assert_eq!(result.status, CreateStatus::Completed);
    assert_eq!(result.added_count, 3);
    assert_no_partial_files(&dir);
    assert_eq!(
        zip_entry_names(&output),
        vec![
            "boundary/",
            "boundary/a-under.bin",
            "boundary/b-exact.bin",
            "boundary/c-over.bin",
        ]
    );
    assert_standard_zip_entry(&output, "boundary/a-under.bin", &under);
    assert_standard_zip_entry(&output, "boundary/b-exact.bin", &exact);
    assert_standard_zip_entry(&output, "boundary/c-over.bin", &over);
    assert_eq!(
        read_entry(&output, "boundary/a-under.bin", None).unwrap(),
        under
    );
    assert_eq!(
        read_entry(&output, "boundary/b-exact.bin", None).unwrap(),
        exact
    );
    assert_eq!(
        read_entry(&output, "boundary/c-over.bin", None).unwrap(),
        over
    );

    let dest = dir.join("extracted");
    let extracted =
        extract_archive(&extract_request(&output, &dest, None), &cancel, |_| {}).unwrap();
    assert_eq!(extracted.status, ExtractStatus::Completed);
    assert_eq!(fs::read(dest.join("boundary/a-under.bin")).unwrap(), under);
    assert_eq!(fs::read(dest.join("boundary/b-exact.bin")).unwrap(), exact);
    assert_eq!(fs::read(dest.join("boundary/c-over.bin")).unwrap(), over);

    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn creates_mixed_large_and_small_files_in_order_and_hides_temp_files() {
    let _guard = lock_large_file_tests();
    let dir = temp_dir("block-mixed");
    let folder = dir.join("mix");
    let big_one = pattern_bytes(8 * 1024 * 1024, 0x1111);
    let big_two = pattern_bytes(8 * 1024 * 1024 + 70_000, 0x2222);
    write_file(&folder.join("a-small.txt"), b"first small");
    write_file(&folder.join("b-big-one.bin"), &big_one);
    write_file(&folder.join("c-small.txt"), b"middle small");
    write_file(&folder.join("d-big-two.bin"), &big_two);
    write_file(&folder.join("e-small.txt"), b"last small");
    let output = dir.join("mix.zip");
    let cancel = AtomicBool::new(false);
    let mut saw_partial = false;
    let mut saw_spool = false;
    let mut visible = Vec::new();

    let result = create_zip_with_conflict(
        &request("job-block-mixed", &output, &[&folder], None),
        &cancel,
        |_| {
            observe_temp_files(&dir, &mut saw_partial, &mut saw_spool, &mut visible);
        },
        |_| panic!("no conflict expected"),
    )
    .unwrap();

    assert_eq!(result.status, CreateStatus::Completed);
    assert_eq!(result.added_count, 5);
    assert!(
        visible.is_empty(),
        "temp files without hidden+system attributes during large-file creation: {visible:?}"
    );
    assert!(
        saw_partial,
        "partial output was not observed in progress callbacks"
    );
    assert!(
        saw_spool,
        "large-file spool was not observed in progress callbacks"
    );
    assert_no_partial_files(&dir);
    assert_normal_file(&output);
    assert_eq!(
        zip_entry_names(&output),
        vec![
            "mix/",
            "mix/a-small.txt",
            "mix/b-big-one.bin",
            "mix/c-small.txt",
            "mix/d-big-two.bin",
            "mix/e-small.txt",
        ]
    );
    assert_standard_zip_entry(&output, "mix/b-big-one.bin", &big_one);
    assert_standard_zip_entry(&output, "mix/d-big-two.bin", &big_two);
    assert_eq!(
        read_entry(&output, "mix/a-small.txt", None).unwrap(),
        b"first small"
    );
    assert_eq!(
        read_entry(&output, "mix/b-big-one.bin", None).unwrap(),
        big_one
    );
    assert_eq!(
        read_entry(&output, "mix/c-small.txt", None).unwrap(),
        b"middle small"
    );
    assert_eq!(
        read_entry(&output, "mix/d-big-two.bin", None).unwrap(),
        big_two
    );
    assert_eq!(
        read_entry(&output, "mix/e-small.txt", None).unwrap(),
        b"last small"
    );

    let dest = dir.join("extracted");
    let extracted =
        extract_archive(&extract_request(&output, &dest, None), &cancel, |_| {}).unwrap();
    assert_eq!(extracted.status, ExtractStatus::Completed);
    assert_eq!(
        fs::read(dest.join("mix/a-small.txt")).unwrap(),
        b"first small"
    );
    assert_eq!(fs::read(dest.join("mix/b-big-one.bin")).unwrap(), big_one);
    assert_eq!(
        fs::read(dest.join("mix/c-small.txt")).unwrap(),
        b"middle small"
    );
    assert_eq!(fs::read(dest.join("mix/d-big-two.bin")).unwrap(), big_two);
    assert_eq!(
        fs::read(dest.join("mix/e-small.txt")).unwrap(),
        b"last small"
    );

    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn creates_a_password_protected_zip_with_a_large_file() {
    let _guard = lock_large_file_tests();
    let dir = temp_dir("block-password");
    let folder = dir.join("vault");
    let big = pattern_bytes(8 * 1024 * 1024 + 4_321, 0x3333);
    write_file(&folder.join("a-small.txt"), b"small secret");
    write_file(&folder.join("b-big.bin"), &big);
    write_file(&folder.join("c-last.txt"), b"last secret");
    let output = dir.join("vault.zip");
    let cancel = AtomicBool::new(false);

    let result = create_zip_with_conflict(
        &request(
            "job-block-password",
            &output,
            &[&folder],
            Some("open-sesame"),
        ),
        &cancel,
        |_| {},
        |_| panic!("no conflict expected"),
    )
    .unwrap();
    assert_eq!(result.status, CreateStatus::Completed);
    assert_eq!(result.added_count, 3);
    assert_no_partial_files(&dir);
    assert_eq!(
        zip_entry_names(&output),
        vec![
            "vault/",
            "vault/a-small.txt",
            "vault/b-big.bin",
            "vault/c-last.txt",
        ]
    );

    let listing = list_archive_entries(&output, None).unwrap();
    assert!(listing.password_required);
    let wrong = list_archive_entries(&output, Some("wrong")).unwrap_err();
    assert_eq!(wrong.code, ErrorCode::WrongPassword);
    let opened = list_archive_entries(&output, Some("open-sesame")).unwrap();
    assert!(!opened.password_required);

    assert_eq!(
        read_entry(&output, "vault/b-big.bin", Some("open-sesame")).unwrap(),
        big
    );
    assert_eq!(
        read_entry(&output, "vault/a-small.txt", Some("open-sesame")).unwrap(),
        b"small secret"
    );
    assert_eq!(
        read_entry(&output, "vault/c-last.txt", Some("open-sesame")).unwrap(),
        b"last secret"
    );

    let dest = dir.join("extracted");
    let extracted = extract_archive(
        &extract_request(&output, &dest, Some("open-sesame")),
        &cancel,
        |_| {},
    )
    .unwrap();
    assert_eq!(extracted.status, ExtractStatus::Completed);
    assert_eq!(fs::read(dest.join("vault/b-big.bin")).unwrap(), big);
    assert_eq!(
        fs::read(dest.join("vault/a-small.txt")).unwrap(),
        b"small secret"
    );
    assert_eq!(
        fs::read(dest.join("vault/c-last.txt")).unwrap(),
        b"last secret"
    );

    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn cancelling_a_large_file_cleans_up_spool_and_keeps_existing_output() {
    let _guard = lock_large_file_tests();
    let dir = temp_dir("block-cancel");
    let folder = dir.join("cancel-big");
    let big = pattern_bytes(8 * 1024 * 1024 + 7_777, 0x4444);
    write_file(&folder.join("big.bin"), &big);
    let output = dir.join("cancel-big.zip");
    write_file(&output, b"existing archive");
    let cancel = AtomicBool::new(false);
    let mut progress = Vec::new();
    let mut saw_partial = false;
    let mut saw_spool = false;
    let mut visible = Vec::new();

    let result = create_zip_with_conflict(
        &request("job-block-cancel", &output, &[&folder], None),
        &cancel,
        |update| {
            observe_temp_files(&dir, &mut saw_partial, &mut saw_spool, &mut visible);
            if update.current_entry.as_deref() == Some("cancel-big/big.bin")
                && update.completed == 0
            {
                cancel.store(true, Ordering::SeqCst);
            }
            progress.push(update);
        },
        |_| {
            Ok(ConflictResolution {
                action: ConflictAction::Overwrite,
                apply_all: false,
            })
        },
    )
    .unwrap();

    assert_eq!(result.status, CreateStatus::Cancelled);
    assert_eq!(result.added_count, 0);
    assert!(
        visible.is_empty(),
        "visible temp files during cancel: {visible:?}"
    );
    assert!(saw_partial, "partial output was not observed before cancel");
    assert!(saw_spool, "large-file spool was not observed before cancel");
    assert!(progress.iter().all(|update| update.completed == 0));
    assert_eq!(fs::read(&output).unwrap(), b"existing archive");
    assert!(temp_files(&dir).is_empty());
    let mut leftover: Vec<String> = fs::read_dir(&dir)
        .unwrap()
        .filter_map(|entry| entry.ok())
        .map(|entry| entry.file_name().to_string_lossy().into_owned())
        .collect();
    leftover.sort();
    assert_eq!(
        leftover,
        vec!["cancel-big".to_string(), "cancel-big.zip".to_string()]
    );

    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn reports_monotonic_progress_and_single_completion_for_large_files() {
    let _guard = lock_large_file_tests();
    let dir = temp_dir("block-progress");
    let folder = dir.join("progress-big");
    let big = pattern_bytes(8 * 1024 * 1024 + 1, 0x5555);
    write_file(&folder.join("a-big.bin"), &big);
    write_file(&folder.join("b-small.txt"), b"note");
    let expected_total = big.len() as u64 + 4;
    let output = dir.join("progress-big.zip");
    let cancel = AtomicBool::new(false);
    let mut progress = Vec::new();

    let result = create_zip_with_conflict(
        &request("job-block-progress", &output, &[&folder], None),
        &cancel,
        |update| progress.push(update),
        |_| panic!("no conflict expected"),
    )
    .unwrap();

    assert_eq!(result.status, CreateStatus::Completed);
    assert_eq!(result.added_count, 2);
    let processed: Vec<u64> = progress.iter().map(|u| u.processed_bytes).collect();
    assert_eq!(progress.first().unwrap().processed_bytes, 0);
    assert!(processed.windows(2).all(|pair| pair[1] >= pair[0]));
    assert_eq!(*processed.last().unwrap(), expected_total);
    assert!(progress.iter().all(|u| u.total_bytes == expected_total));
    assert!(progress.iter().all(|u| u.completed <= 2));
    assert_eq!(progress.last().unwrap().completed, 2);
    let transitions: Vec<_> = progress
        .windows(2)
        .filter(|pair| pair[1].completed != pair[0].completed)
        .collect();
    assert_eq!(
        transitions.len(),
        2,
        "completed must increase once per file"
    );
    for pair in transitions {
        assert_eq!(pair[1].completed, pair[0].completed + 1);
    }
    assert!(progress.iter().any(|update| {
        update.current_entry.as_deref() == Some("progress-big/a-big.bin") && update.completed == 0
    }));
    for update in &progress {
        match update.remaining_state {
            RemainingState::Ready => assert!(update.remaining_seconds.is_some()),
            RemainingState::Calculating | RemainingState::Unavailable => {
                assert!(update.remaining_seconds.is_none());
            }
        }
    }
    assert_no_partial_files(&dir);

    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn failed_large_file_creation_cleans_up_and_keeps_existing_output() {
    let _guard = lock_large_file_tests();
    let dir = temp_dir("block-error");
    let folder = dir.join("error-big");
    let big = pattern_bytes(8 * 1024 * 1024 + 99, 0x6666);
    let source = folder.join("big.bin");
    write_file(&source, &big);
    let output = dir.join("error-big.zip");
    write_file(&output, b"existing archive");
    let cancel = AtomicBool::new(false);
    let mut first_progress = true;
    let mut visible = Vec::new();

    let result = create_zip_with_conflict(
        &request("job-block-error", &output, &[&folder], None),
        &cancel,
        |_| {
            visible.extend(visible_temp_files(&dir));
            if first_progress {
                first_progress = false;
                fs::remove_file(&source).unwrap();
            }
        },
        |_| {
            Ok(ConflictResolution {
                action: ConflictAction::Overwrite,
                apply_all: false,
            })
        },
    )
    .unwrap();

    assert_eq!(result.status, CreateStatus::Failed);
    assert_eq!(result.added_count, 0);
    let error = result.error.unwrap();
    assert_eq!(error.code, ErrorCode::IoError);
    assert_eq!(error.message, "파일을 읽을 수 없습니다.");
    assert!(visible.is_empty(), "visible temp files: {visible:?}");
    assert!(temp_files(&dir).is_empty());
    assert_eq!(fs::read(&output).unwrap(), b"existing archive");

    let _ = fs::remove_dir_all(&dir);
}

const ONE_MIB: u64 = 1024 * 1024;

fn split_volume_names(dir: &Path, base: &str) -> Vec<String> {
    let mut names: Vec<String> = fs::read_dir(dir)
        .unwrap()
        .filter_map(|entry| entry.ok())
        .map(|entry| entry.file_name().to_string_lossy().into_owned())
        .filter(|name| {
            let lower = name.to_lowercase();
            let base_lower = base.to_lowercase();
            lower == format!("{base_lower}.zip")
                || lower
                    .strip_prefix(&format!("{base_lower}.z"))
                    .is_some_and(|rest| {
                        !rest.is_empty() && rest.bytes().all(|b| b.is_ascii_digit())
                    })
        })
        .collect();
    names.sort();
    names
}

#[test]
fn creates_single_zip_when_split_is_absent_or_result_fits() {
    let dir = temp_dir("split-single");
    let source = dir.join("note.txt");
    write_file(&source, &pattern_bytes(64 * 1024, 0x77));
    let cancel = AtomicBool::new(false);

    for (name, split) in [("none.zip", None), ("fits.zip", Some(ONE_MIB))] {
        let output = dir.join(name);
        let result = create_zip_with_conflict(
            &split_request("job-single", &output, &[&source], None, split),
            &cancel,
            |_| {},
            |_| panic!("no conflict expected"),
        )
        .unwrap();
        assert_eq!(result.status, CreateStatus::Completed);
        assert!(output.exists());
        assert_normal_file(&output);
        let base = name.trim_end_matches(".zip");
        assert_eq!(split_volume_names(&dir, base), vec![name.to_string()]);
        assert_eq!(
            read_entry(&output, "note.txt", None).unwrap(),
            pattern_bytes(64 * 1024, 0x77)
        );
    }

    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn rejects_split_sizes_outside_the_allowed_range() {
    let dir = temp_dir("split-invalid");
    let source = dir.join("note.txt");
    write_file(&source, b"note");
    let output = dir.join("out.zip");
    let cancel = AtomicBool::new(false);

    for invalid in [0u64, ONE_MIB - 1, 4 * 1024 * ONE_MIB + 1] {
        let error = create_zip_with_conflict(
            &split_request("job-invalid", &output, &[&source], None, Some(invalid)),
            &cancel,
            |_| {},
            |_| panic!("invalid split must not prompt"),
        )
        .unwrap_err();
        assert_eq!(
            error.message,
            "분할 크기는 1~4096 사이의 정수(MB)로 입력해 주세요."
        );
        assert!(!output.exists());
    }

    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn creates_standard_split_zip_volumes_readable_from_first_and_final_parts() {
    let dir = temp_dir("split-standard");
    let folder = dir.join("comic");
    let first = pattern_bytes(2 * 1024 * 1024 + 17, 0x1111);
    let second = pattern_bytes(1024 * 1024 + 333, 0x2222);
    write_file(&folder.join("001.bin"), &first);
    write_file(&folder.join("sub").join("002.bin"), &second);
    let output = dir.join("comic.zip");
    let cancel = AtomicBool::new(false);

    let result = create_zip_with_conflict(
        &split_request("job-split", &output, &[&folder], None, Some(ONE_MIB)),
        &cancel,
        |_| {},
        |_| panic!("no conflict expected"),
    )
    .unwrap();
    assert_eq!(result.status, CreateStatus::Completed);
    assert_eq!(result.added_count, 2);
    assert_eq!(result.output_path, output.to_string_lossy());
    assert_no_partial_files(&dir);

    let names = split_volume_names(&dir, "comic");
    assert!(names.len() >= 3, "expected split volumes, got {names:?}");
    assert_eq!(names.last().unwrap(), "comic.zip");
    assert_eq!(names[0], "comic.z01");
    for name in &names[..names.len() - 1] {
        let path = dir.join(name);
        assert_eq!(fs::metadata(&path).unwrap().len(), ONE_MIB, "{name}");
    }
    for name in &names {
        assert_normal_file(&dir.join(name));
    }
    let final_size = fs::metadata(&output).unwrap().len();
    assert!(final_size > 0 && final_size <= ONE_MIB, "{final_size}");

    let final_bytes = fs::read(&output).unwrap();
    let eocd = &final_bytes[final_bytes.len() - 22..];
    assert_eq!(&eocd[..4], &[0x50, 0x4b, 0x05, 0x06]);
    let disk_number = u16::from_le_bytes([eocd[4], eocd[5]]);
    let cd_disk = u16::from_le_bytes([eocd[6], eocd[7]]);
    let cd_offset = u32::from_le_bytes(eocd[16..20].try_into().unwrap());
    assert_eq!(disk_number as usize, names.len() - 1);
    assert!(cd_disk <= disk_number);
    assert!((cd_offset as u64) < ONE_MIB);

    for archive in [dir.join("comic.z01"), output.clone()] {
        let listing = list_archive_entries(&archive, None).unwrap();
        let mut paths: Vec<&str> = listing
            .entries
            .iter()
            .map(|entry| entry.path.as_str())
            .collect();
        paths.sort();
        assert_eq!(
            paths,
            vec!["comic", "comic/001.bin", "comic/sub", "comic/sub/002.bin"]
        );
        assert_eq!(read_entry(&archive, "comic/001.bin", None).unwrap(), first);
        assert_eq!(
            read_entry(&archive, "comic/sub/002.bin", None).unwrap(),
            second
        );

        let dest = dir.join(format!(
            "dest-{}",
            archive.extension().unwrap().to_string_lossy()
        ));
        let extracted =
            extract_archive(&extract_request(&archive, &dest, None), &cancel, |_| {}).unwrap();
        assert_eq!(extracted.status, ExtractStatus::Completed);
        assert_eq!(fs::read(dest.join("comic/001.bin")).unwrap(), first);
        assert_eq!(fs::read(dest.join("comic/sub/002.bin")).unwrap(), second);
    }

    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn creates_password_protected_split_zip_readable_from_both_parts() {
    let dir = temp_dir("split-password");
    let source = dir.join("secret.bin");
    let data = pattern_bytes(3 * 1024 * 1024 + 777, 0x3333);
    write_file(&source, &data);
    let output = dir.join("secret.zip");
    let cancel = AtomicBool::new(false);

    let result = create_zip_with_conflict(
        &split_request(
            "job-split-pass",
            &output,
            &[&source],
            Some("open-sesame"),
            Some(ONE_MIB),
        ),
        &cancel,
        |_| {},
        |_| panic!("no conflict expected"),
    )
    .unwrap();
    assert_eq!(result.status, CreateStatus::Completed);
    assert!(split_volume_names(&dir, "secret").len() >= 3);

    for archive in [dir.join("secret.z01"), output.clone()] {
        let locked = list_archive_entries(&archive, None).unwrap();
        assert!(locked.password_required);
        let wrong = list_archive_entries(&archive, Some("wrong")).unwrap_err();
        assert_eq!(wrong.code, ErrorCode::WrongPassword);
        let opened = list_archive_entries(&archive, Some("open-sesame")).unwrap();
        assert!(!opened.password_required);
        assert_eq!(
            read_entry(&archive, "secret.bin", Some("open-sesame")).unwrap(),
            data
        );

        let dest = dir.join(format!(
            "dest-{}",
            archive.extension().unwrap().to_string_lossy()
        ));
        let extracted = extract_archive(
            &extract_request(&archive, &dest, Some("open-sesame")),
            &cancel,
            |_| {},
        )
        .unwrap();
        assert_eq!(extracted.status, ExtractStatus::Completed);
        assert_eq!(fs::read(dest.join("secret.bin")).unwrap(), data);
    }

    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn creates_single_zip_when_result_size_equals_split_size_and_allows_non_zip_names() {
    let dir = temp_dir("split-exact");
    let source = dir.join("data.bin");
    let data = pattern_bytes(3 * 1024 * 1024 + 555, 0x7777);
    write_file(&source, &data);
    let cancel = AtomicBool::new(false);

    let single = dir.join("single.zip");
    let result = create_zip_with_conflict(
        &split_request("job-exact-single", &single, &[&source], None, None),
        &cancel,
        |_| {},
        |_| panic!("no conflict expected"),
    )
    .unwrap();
    assert_eq!(result.status, CreateStatus::Completed);
    let exact_size = fs::metadata(&single).unwrap().len();
    assert!(exact_size >= ONE_MIB);

    let boundary = dir.join("boundary.zip");
    let result = create_zip_with_conflict(
        &split_request(
            "job-exact-boundary",
            &boundary,
            &[&source],
            None,
            Some(exact_size),
        ),
        &cancel,
        |_| {},
        |_| panic!("no conflict expected"),
    )
    .unwrap();
    assert_eq!(result.status, CreateStatus::Completed);
    assert_eq!(
        split_volume_names(&dir, "boundary"),
        vec!["boundary.zip".to_string()]
    );
    assert_eq!(fs::metadata(&boundary).unwrap().len(), exact_size);

    let over = dir.join("over.zip");
    let result = create_zip_with_conflict(
        &split_request(
            "job-exact-over",
            &over,
            &[&source],
            None,
            Some(exact_size - 1),
        ),
        &cancel,
        |_| {},
        |_| panic!("no conflict expected"),
    )
    .unwrap();
    assert_eq!(result.status, CreateStatus::Completed);
    let names = split_volume_names(&dir, "over");
    assert_eq!(names.len(), 2);
    assert_eq!(
        fs::metadata(dir.join("over.z01")).unwrap().len(),
        exact_size - 1
    );
    assert_eq!(fs::metadata(&over).unwrap().len(), 1);

    let korean = dir.join("가나");
    let result = create_zip_with_conflict(
        &split_request("job-korean-name", &korean, &[&source], None, None),
        &cancel,
        |_| {},
        |_| panic!("no conflict expected"),
    )
    .unwrap();
    assert_eq!(result.status, CreateStatus::Completed);
    assert!(korean.exists());

    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn split_creation_keeps_parallel_large_file_progress_and_cancel_contracts() {
    let _guard = lock_large_file_tests();
    let dir = temp_dir("split-large");
    let folder = dir.join("big");
    let data = pattern_bytes(8 * 1024 * 1024 + 4321, 0x4444);
    write_file(&folder.join("big.bin"), &data);
    write_file(&folder.join("note.txt"), b"note");
    let output = dir.join("big.zip");
    let cancel = AtomicBool::new(false);
    let mut progress = Vec::new();
    let mut saw_partial = false;
    let mut saw_spool = false;
    let mut visible = Vec::new();

    let result = create_zip_with_conflict(
        &split_request("job-split-large", &output, &[&folder], None, Some(ONE_MIB)),
        &cancel,
        |update| {
            observe_temp_files(&dir, &mut saw_partial, &mut saw_spool, &mut visible);
            assert!(
                !dir.join("big.z01").exists(),
                "final split piece appeared early"
            );
            assert!(!output.exists(), "final zip appeared early");
            progress.push(update);
        },
        |_| panic!("no conflict expected"),
    )
    .unwrap();
    assert_eq!(result.status, CreateStatus::Completed);
    assert_eq!(result.added_count, 2);
    assert!(saw_partial);
    assert!(visible.is_empty(), "visible temp files: {visible:?}");
    assert_no_partial_files(&dir);
    for name in split_volume_names(&dir, "big") {
        assert_normal_file(&dir.join(name));
    }
    let processed: Vec<u64> = progress
        .iter()
        .map(|update| update.processed_bytes)
        .collect();
    assert_eq!(progress.first().unwrap().processed_bytes, 0);
    assert!(processed.windows(2).all(|pair| pair[1] >= pair[0]));
    let expected_total = data.len() as u64 + 4;
    assert_eq!(*processed.last().unwrap(), expected_total);
    assert_eq!(progress.last().unwrap().completed, 2);
    assert_eq!(
        read_entry(&dir.join("big.z01"), "big/big.bin", None).unwrap(),
        data
    );
    assert_eq!(read_entry(&output, "big/big.bin", None).unwrap(), data);

    let cancel_output = dir.join("cancelled.zip");
    write_file(&cancel_output, b"existing");
    write_file(&dir.join("cancelled.z01"), b"old-part");
    let cancel = AtomicBool::new(false);
    let result = create_zip_with_conflict(
        &split_request(
            "job-split-cancel",
            &cancel_output,
            &[&folder],
            None,
            Some(ONE_MIB),
        ),
        &cancel,
        |update| {
            if update.current_entry.as_deref() == Some("big/big.bin") && update.completed == 0 {
                cancel.store(true, Ordering::SeqCst);
            }
        },
        |_| {
            Ok(ConflictResolution {
                action: ConflictAction::Overwrite,
                apply_all: false,
            })
        },
    )
    .unwrap();
    assert_eq!(result.status, CreateStatus::Cancelled);
    assert_eq!(fs::read(&cancel_output).unwrap(), b"existing");
    assert_eq!(fs::read(dir.join("cancelled.z01")).unwrap(), b"old-part");
    assert_normal_file(&cancel_output);
    assert_normal_file(&dir.join("cancelled.z01"));
    assert_no_partial_files(&dir);

    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn split_conflicts_prompt_once_clean_leftovers_and_rename_without_collisions() {
    let dir = temp_dir("split-conflict");
    let source = dir.join("data.bin");
    let data = pattern_bytes(3 * 1024 * 1024 + 99, 0x5555);
    write_file(&source, &data);
    let output = dir.join("bundle.zip");
    let cancel = AtomicBool::new(false);

    // 기존 .z02 조각만 있어도 충돌은 한 번만 묻고, 덮어쓰면 새 조각으로 바뀐다.
    write_file(&dir.join("bundle.z02"), b"old-z02");
    let mut prompts = 0;
    let result = create_zip_with_conflict(
        &split_request(
            "job-conflict-overwrite",
            &output,
            &[&source],
            None,
            Some(ONE_MIB),
        ),
        &cancel,
        |_| {},
        |_| {
            prompts += 1;
            Ok(ConflictResolution {
                action: ConflictAction::Overwrite,
                apply_all: false,
            })
        },
    )
    .unwrap();
    assert_eq!(prompts, 1);
    assert_eq!(result.status, CreateStatus::Completed);
    let names = split_volume_names(&dir, "bundle");
    assert!(names.len() >= 3);
    assert_ne!(fs::read(dir.join("bundle.z02")).unwrap(), b"old-z02");
    for name in &names {
        assert_normal_file(&dir.join(name));
    }
    assert_no_partial_files(&dir);

    // 예전에 더 높은 번호까지 있던 분할 조각은 덮어쓰기 성공 뒤 정리된다.
    let result = create_zip_with_conflict(
        &split_request(
            "job-conflict-clean",
            &output,
            &[&source],
            None,
            Some(ONE_MIB),
        ),
        &cancel,
        |_| {},
        |_| {
            Ok(ConflictResolution {
                action: ConflictAction::Overwrite,
                apply_all: false,
            })
        },
    )
    .unwrap();
    assert_eq!(result.status, CreateStatus::Completed);
    // 높은 번호의 옛 조각이 남은 상태에서 분할 없이 덮어쓰면 단일 ZIP만 남는다.
    write_file(&dir.join("bundle.z09"), b"stale");
    let result = create_zip_with_conflict(
        &split_request("job-conflict-single", &output, &[&source], None, None),
        &cancel,
        |_| {},
        |_| {
            Ok(ConflictResolution {
                action: ConflictAction::Overwrite,
                apply_all: false,
            })
        },
    )
    .unwrap();
    assert_eq!(result.status, CreateStatus::Completed);
    assert_eq!(
        split_volume_names(&dir, "bundle"),
        vec!["bundle.zip".to_string()]
    );
    assert_normal_file(&output);
    assert_no_partial_files(&dir);

    // 이름 바꿔 저장은 .zip과 .z* 조각 어느 것과도 겹치지 않는 이름을 고른다.
    write_file(&dir.join("bundle (1).z03"), b"occupied");
    let mut prompts = 0;
    let result = create_zip_with_conflict(
        &split_request(
            "job-conflict-rename",
            &output,
            &[&source],
            None,
            Some(ONE_MIB),
        ),
        &cancel,
        |_| {},
        |_| {
            prompts += 1;
            Ok(ConflictResolution {
                action: ConflictAction::Rename,
                apply_all: false,
            })
        },
    )
    .unwrap();
    assert_eq!(prompts, 1);
    assert_eq!(result.status, CreateStatus::Completed);
    assert_eq!(
        result.output_path,
        dir.join("bundle (2).zip").to_string_lossy().into_owned()
    );
    assert_eq!(fs::read(dir.join("bundle (1).z03")).unwrap(), b"occupied");
    assert!(dir.join("bundle (2).z01").exists());
    for name in split_volume_names(&dir, "bundle (2)") {
        assert_normal_file(&dir.join(name));
    }

    // 취소를 고르면 기존 파일을 하나도 바꾸지 않는다.
    let before = fs::read(&output).unwrap();
    let mut prompts = 0;
    let result = create_zip_with_conflict(
        &split_request(
            "job-conflict-cancel",
            &output,
            &[&source],
            None,
            Some(ONE_MIB),
        ),
        &cancel,
        |_| {},
        |_| {
            prompts += 1;
            Ok(ConflictResolution {
                action: ConflictAction::Skip,
                apply_all: false,
            })
        },
    )
    .unwrap();
    assert_eq!(prompts, 1);
    assert_eq!(result.status, CreateStatus::Cancelled);
    assert_eq!(fs::read(&output).unwrap(), before);
    assert_normal_file(&output);
    assert_no_partial_files(&dir);

    // 폴더가 대상이면 충돌 창 없이 충돌 오류로 중단한다.
    let folder_output = dir.join("folder.zip");
    fs::create_dir_all(&folder_output).unwrap();
    let error = create_zip_with_conflict(
        &split_request(
            "job-conflict-folder",
            &folder_output,
            &[&source],
            None,
            Some(ONE_MIB),
        ),
        &cancel,
        |_| {},
        |_| panic!("folder target must not prompt"),
    )
    .unwrap_err();
    assert_eq!(error.code, ErrorCode::NameConflict);

    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn split_creation_hides_temporary_volumes_and_cleans_up_on_failure() {
    let dir = temp_dir("split-hidden");
    let source = dir.join("vanishing.bin");
    let data = pattern_bytes(1536 * 1024 + 11, 0x6666);
    write_file(&source, &data);
    let output = dir.join("hidden.zip");
    write_file(&output, b"existing");
    write_file(&dir.join("hidden.z01"), b"old-part");
    let cancel = AtomicBool::new(false);
    let mut first_progress = true;
    let mut visible = Vec::new();

    let result = create_zip_with_conflict(
        &split_request("job-split-hidden", &output, &[&source], None, Some(ONE_MIB)),
        &cancel,
        |_| {
            visible.extend(visible_temp_files(&dir));
            if first_progress {
                first_progress = false;
                fs::remove_file(&source).unwrap();
            }
        },
        |_| {
            Ok(ConflictResolution {
                action: ConflictAction::Overwrite,
                apply_all: false,
            })
        },
    )
    .unwrap();
    assert_eq!(result.status, CreateStatus::Failed);
    assert!(visible.is_empty(), "visible temp files: {visible:?}");
    assert_no_partial_files(&dir);
    assert_eq!(fs::read(&output).unwrap(), b"existing");
    assert_eq!(fs::read(dir.join("hidden.z01")).unwrap(), b"old-part");
    assert_normal_file(&output);
    assert_normal_file(&dir.join("hidden.z01"));

    let _ = fs::remove_dir_all(&dir);
}

#[cfg(windows)]
#[test]
fn overwrite_failure_restores_backed_up_originals_as_normal_files() {
    let dir = temp_dir("overwrite-rollback");
    let source = dir.join("data.bin");
    let data = pattern_bytes(2 * 1024 * 1024 + 456, 0x8b8b);
    write_file(&source, &data);
    let output = dir.join("bundle.zip");
    let z01 = dir.join("bundle.z01");
    let z02 = dir.join("bundle.z02");
    write_file(&output, b"old-zip");
    write_file(&z01, b"old-z01");
    write_file(&z02, b"old-z02");
    let cancel = AtomicBool::new(false);
    let lock = lock_without_delete_sharing(&output);

    let error = create_zip_with_conflict(
        &split_request(
            "job-overwrite-rollback",
            &output,
            &[&source],
            None,
            Some(ONE_MIB),
        ),
        &cancel,
        |_| {},
        |_| {
            Ok(ConflictResolution {
                action: ConflictAction::Overwrite,
                apply_all: false,
            })
        },
    )
    .unwrap_err();
    drop(lock);

    assert_eq!(error.code, ErrorCode::IoError);
    assert_eq!(error.message, "압축 파일을 저장할 수 없습니다.");
    assert_no_partial_files(&dir);
    assert_eq!(fs::read(&z01).unwrap(), b"old-z01");
    assert_eq!(fs::read(&z02).unwrap(), b"old-z02");
    assert_eq!(fs::read(&output).unwrap(), b"old-zip");
    assert_normal_file(&z01);
    assert_normal_file(&z02);
    assert_normal_file(&output);
    let leftovers: Vec<String> = fs::read_dir(&dir)
        .unwrap()
        .filter_map(|entry| entry.ok())
        .map(|entry| entry.file_name().to_string_lossy().into_owned())
        .filter(|name| name != "data.bin" && !name.starts_with("bundle."))
        .collect();
    assert!(leftovers.is_empty(), "leftover files: {leftovers:?}");
    assert_eq!(
        fs::read_dir(&dir)
            .unwrap()
            .filter_map(|entry| entry.ok())
            .count(),
        4
    );

    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn create_output_conflict_wait_is_excluded_from_progress_time() {
    let dir = temp_dir("conflict-wait");
    let source = dir.join("note.txt");
    write_file(&source, b"content");
    let output = dir.join("bundle.zip");
    write_file(&output, b"existing");
    let cancel = AtomicBool::new(false);
    let mut progress = Vec::new();

    let result = create_zip_with_conflict(
        &request("job-wait", &output, &[&source], None),
        &cancel,
        |update| progress.push(update),
        |_| {
            thread::sleep(Duration::from_millis(600));
            Ok(ConflictResolution {
                action: ConflictAction::Overwrite,
                apply_all: false,
            })
        },
    )
    .unwrap();

    assert_eq!(result.status, CreateStatus::Completed);
    assert!(!progress.is_empty());
    let last = progress.last().unwrap();
    assert!(
        last.elapsed_ms < 300,
        "waiting for the conflict answer leaked into progress time: {} ms",
        last.elapsed_ms
    );

    let _ = fs::remove_dir_all(&dir);
}

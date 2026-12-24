use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};

use doleun_zip_lib::archive::{list_archive_entries, read_entry};
use doleun_zip_lib::conflict::{ConflictAction, ConflictResolution};
use doleun_zip_lib::create::{
    create_zip_with_conflict, inspect_paths, CreateStatus, CreateZipRequest,
};
use doleun_zip_lib::error::ErrorCode;
use doleun_zip_lib::extract::{extract_archive, ExtractRequest, ExtractStatus};

fn temp_dir(name: &str) -> PathBuf {
    let dir =
        std::env::temp_dir().join(format!("doleun_zip_create_{}_{}", name, std::process::id()));
    let _ = fs::remove_dir_all(&dir);
    fs::create_dir_all(&dir).unwrap();
    dir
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

    let _ = fs::remove_dir_all(&dir);
}

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};

use doleun_zip_lib::archive::read_entry;
use doleun_zip_lib::conflict::{ConflictAction, ConflictPrompt, ConflictResolution};
use doleun_zip_lib::create::{
    create_zip_with_conflict_and_journal, CreateStatus, CreateZipRequest,
};
use doleun_zip_lib::create_journal::{
    cleanup_interrupted_creates, create_journal_file, CreateJournal,
};
use doleun_zip_lib::error::ErrorCode;

fn temp_dir(name: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!(
        "doleun_zip_create_journal_{}_{}",
        name,
        std::process::id()
    ));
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

fn pattern_bytes(size: usize, seed: u64) -> Vec<u8> {
    let mut state = seed | 1;
    let mut bytes = Vec::with_capacity(size);
    for _ in 0..size {
        state ^= state << 13;
        state ^= state >> 7;
        state ^= state << 17;
        bytes.push((state & 0xff) as u8);
    }
    bytes
}

fn request(job_id: &str, output: &Path, sources: &[&Path]) -> CreateZipRequest {
    CreateZipRequest {
        job_id: job_id.to_string(),
        output_path: output.to_string_lossy().to_string(),
        sources: sources
            .iter()
            .map(|path| path.to_string_lossy().to_string())
            .collect(),
        password: None,
        split_size_bytes: None,
    }
}

fn override_conflict(
    _prompt: ConflictPrompt,
) -> Result<ConflictResolution, doleun_zip_lib::error::AppError> {
    Ok(ConflictResolution {
        action: ConflictAction::Overwrite,
        apply_all: false,
    })
}

fn journal_has_job(journal_file: &Path, job_id: &str) -> bool {
    let Ok(bytes) = fs::read(journal_file) else {
        return false;
    };
    let Ok(value) = serde_json::from_slice::<serde_json::Value>(&bytes) else {
        return false;
    };
    value
        .get("jobs")
        .and_then(|jobs| jobs.get(job_id))
        .is_some_and(|job| !job.is_null())
}

fn journal_job(journal_file: &Path, job_id: &str) -> Option<serde_json::Value> {
    let bytes = fs::read(journal_file).ok()?;
    let value = serde_json::from_slice::<serde_json::Value>(&bytes).ok()?;
    value
        .get("jobs")
        .and_then(|jobs| jobs.get(job_id))
        .filter(|job| !job.is_null())
        .cloned()
}

fn journal_temp_file(journal_file: &Path) -> PathBuf {
    journal_file.with_extension("json.tmp")
}

fn file_names(dir: &Path) -> Vec<String> {
    let mut names: Vec<String> = fs::read_dir(dir)
        .unwrap()
        .filter_map(|entry| entry.ok())
        .map(|entry| entry.file_name().to_string_lossy().into_owned())
        .collect();
    names.sort();
    names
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

#[test]
fn missing_or_corrupt_journal_does_not_fail_startup() {
    let app_data = temp_dir("cleanup-corrupt");
    cleanup_interrupted_creates(&app_data);

    let journal_file = create_journal_file(&app_data);
    fs::write(&journal_file, b"not json").unwrap();
    cleanup_interrupted_creates(&app_data);

    fs::write(&journal_file, br#"{"jobs": {"broken": {"tempPaths": 5}}}"#).unwrap();
    cleanup_interrupted_creates(&app_data);

    let _ = fs::remove_dir_all(&app_data);
}

#[test]
fn records_pending_paths_during_creation_and_removes_entry_when_completed() {
    let app_data = temp_dir("record-complete");
    let output_dir = temp_dir("record-complete-output");
    let source = output_dir.join("large.bin");
    write_file(&source, &pattern_bytes(2 * 1024 * 1024 + 17, 0x1234));
    let output = output_dir.join("archive.zip");
    let journal_file = create_journal_file(&app_data);
    let cancel = AtomicBool::new(false);
    let mut saw_job = false;
    let mut saw_temp = false;
    let mut saw_spool = false;

    let result = create_zip_with_conflict_and_journal(
        &request("job-complete", &output, &[&source]),
        &cancel,
        |_| {
            let Some(job) = journal_job(&journal_file, "job-complete") else {
                return;
            };
            saw_job = true;
            let temp_paths = job["tempPaths"].as_array().cloned().unwrap_or_default();
            if temp_paths.iter().any(|path| {
                path.as_str()
                    .is_some_and(|path| path.ends_with(".archive.zip.job-complete.partial"))
            }) {
                saw_temp = true;
            }
            let spool_paths = job["spoolPaths"].as_array().cloned().unwrap_or_default();
            if spool_paths.iter().any(|path| {
                path.as_str().is_some_and(|path| {
                    path.ends_with(".archive.zip.job-complete.partial.0.partial")
                })
            }) {
                saw_spool = true;
            }
        },
        override_conflict,
        Some(&journal_file),
    )
    .unwrap();

    assert_eq!(result.status, CreateStatus::Completed);
    assert!(saw_job, "journal entry was not visible during progress");
    assert!(saw_temp, "temp path was not recorded in the journal");
    assert!(saw_spool, "spool path was not recorded in the journal");
    assert!(!journal_has_job(&journal_file, "job-complete"));

    let _ = fs::remove_dir_all(&app_data);
    let _ = fs::remove_dir_all(&output_dir);
}

#[test]
fn removes_journal_entry_when_compression_is_cancelled() {
    let app_data = temp_dir("record-cancel");
    let output_dir = temp_dir("record-cancel-output");
    let source = output_dir.join("large.bin");
    write_file(&source, &pattern_bytes(2 * 1024 * 1024 + 17, 0x2345));
    let output = output_dir.join("archive.zip");
    write_file(&output, b"old archive");
    let journal_file = create_journal_file(&app_data);
    let cancel = AtomicBool::new(false);
    let mut saw_job = false;

    let result = create_zip_with_conflict_and_journal(
        &request("job-cancel", &output, &[&source]),
        &cancel,
        |_| {
            saw_job |= journal_has_job(&journal_file, "job-cancel");
            cancel.store(true, Ordering::SeqCst);
        },
        override_conflict,
        Some(&journal_file),
    )
    .unwrap();

    assert_eq!(result.status, CreateStatus::Cancelled);
    assert!(saw_job, "journal entry was not recorded before cancel");
    assert_eq!(fs::read(&output).unwrap(), b"old archive");
    assert!(no_hidden_or_system_attribute(&output));
    assert!(temp_files(&output_dir).is_empty());
    assert_eq!(
        file_names(&output_dir),
        vec!["archive.zip".to_string(), "large.bin".to_string()]
    );
    assert!(!journal_has_job(&journal_file, "job-cancel"));
    assert!(!journal_temp_file(&journal_file).exists());

    let _ = fs::remove_dir_all(&app_data);
    let _ = fs::remove_dir_all(&output_dir);
}

#[test]
fn removes_journal_entry_when_compression_fails() {
    let app_data = temp_dir("record-failed");
    let output_dir = temp_dir("record-failed-output");
    let source = output_dir.join("large.bin");
    write_file(&source, &pattern_bytes(2 * 1024 * 1024 + 17, 0x3456));
    let output = output_dir.join("archive.zip");
    write_file(&output, b"old archive");
    let journal_file = create_journal_file(&app_data);
    let cancel = AtomicBool::new(false);
    let mut saw_job = false;
    let mut removed_source = false;

    let result = create_zip_with_conflict_and_journal(
        &request("job-failed", &output, &[&source]),
        &cancel,
        |_| {
            saw_job |= journal_has_job(&journal_file, "job-failed");
            if !removed_source {
                removed_source = true;
                fs::remove_file(&source).unwrap();
            }
        },
        override_conflict,
        Some(&journal_file),
    )
    .unwrap();

    assert_eq!(result.status, CreateStatus::Failed);
    assert!(saw_job, "journal entry was not recorded before failure");
    assert_eq!(fs::read(&output).unwrap(), b"old archive");
    assert!(no_hidden_or_system_attribute(&output));
    assert!(temp_files(&output_dir).is_empty());
    assert_eq!(file_names(&output_dir), vec!["archive.zip".to_string()]);
    assert!(!journal_has_job(&journal_file, "job-failed"));
    assert!(!journal_temp_file(&journal_file).exists());

    let _ = fs::remove_dir_all(&app_data);
    let _ = fs::remove_dir_all(&output_dir);
}

#[test]
fn records_split_temp_volume_paths_during_creation() {
    let app_data = temp_dir("record-split");
    let output_dir = temp_dir("record-split-output");
    let source = output_dir.join("large.bin");
    write_file(&source, &pattern_bytes(2 * 1024 * 1024 + 17, 0x4567));
    let output = output_dir.join("bundle.zip");
    let journal_file = create_journal_file(&app_data);
    let cancel = AtomicBool::new(false);
    let mut saw_volume = false;
    let mut request = request("job-split", &output, &[&source]);
    request.split_size_bytes = Some(1024 * 1024);

    let result = create_zip_with_conflict_and_journal(
        &request,
        &cancel,
        |_| {
            let Some(job) = journal_job(&journal_file, "job-split") else {
                return;
            };
            let temp_paths = job["tempPaths"].as_array().cloned().unwrap_or_default();
            if temp_paths.iter().any(|path| {
                path.as_str()
                    .is_some_and(|path| path.ends_with(".bundle.zip.job-split.v1.partial"))
            }) {
                saw_volume = true;
            }
        },
        override_conflict,
        Some(&journal_file),
    )
    .unwrap();

    assert_eq!(result.status, CreateStatus::Completed);
    assert!(
        saw_volume,
        "split temp volume path was not recorded during progress"
    );
    assert!(!journal_has_job(&journal_file, "job-split"));

    let _ = fs::remove_dir_all(&app_data);
    let _ = fs::remove_dir_all(&output_dir);
}

#[cfg(windows)]
const FILE_ATTRIBUTE_HIDDEN: u32 = 0x2;
#[cfg(windows)]
const FILE_ATTRIBUTE_SYSTEM: u32 = 0x4;

#[cfg(windows)]
fn write_hidden_system(path: &Path, data: &[u8]) {
    use std::io::Write;
    use std::os::windows::fs::OpenOptionsExt;

    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).unwrap();
    }
    let mut file = fs::OpenOptions::new()
        .write(true)
        .create(true)
        .truncate(true)
        .attributes(FILE_ATTRIBUTE_HIDDEN | FILE_ATTRIBUTE_SYSTEM)
        .open(path)
        .unwrap();
    file.write_all(data).unwrap();
}

#[cfg(not(windows))]
fn write_hidden_system(path: &Path, data: &[u8]) {
    write_file(path, data);
}

#[cfg(windows)]
fn no_hidden_or_system_attribute(path: &Path) -> bool {
    use std::os::windows::fs::MetadataExt;

    let metadata = fs::metadata(path).unwrap();
    metadata.file_attributes() & (FILE_ATTRIBUTE_HIDDEN | FILE_ATTRIBUTE_SYSTEM) == 0
}

#[cfg(not(windows))]
fn no_hidden_or_system_attribute(path: &Path) -> bool {
    fs::metadata(path).is_ok()
}

#[test]
fn restores_missing_backup_and_deletes_backup_when_final_exists() {
    let app_data = temp_dir("cleanup-backups");
    let output_dir = temp_dir("cleanup-backups-output");
    let missing_final = output_dir.join("missing.zip");
    let missing_backup = output_dir.join(".missing.zip.0.0.backup.partial");
    let existing_final = output_dir.join("existing.zip");
    let existing_backup = output_dir.join(".existing.zip.0.0.backup.partial");
    write_hidden_system(&missing_backup, b"old archive");
    write_hidden_system(&existing_backup, b"replaced archive");
    write_hidden_system(&existing_final, b"new archive");

    let journal_file = create_journal_file(&app_data);
    let journal = CreateJournal::start(&journal_file, "job-backups", &[], &[]);
    journal.add_backup(&missing_backup, &missing_final);
    journal.add_backup(&existing_backup, &existing_final);
    drop(journal);

    cleanup_interrupted_creates(&app_data);

    assert_eq!(fs::read(&missing_final).unwrap(), b"old archive");
    assert!(no_hidden_or_system_attribute(&missing_final));
    assert!(!missing_backup.exists());
    assert_eq!(fs::read(&existing_final).unwrap(), b"new archive");
    assert!(no_hidden_or_system_attribute(&existing_final));
    assert!(!existing_backup.exists());
    assert!(!journal_file.exists());

    let _ = fs::remove_dir_all(&app_data);
    let _ = fs::remove_dir_all(&output_dir);
}

#[cfg(windows)]
#[test]
fn locked_final_output_failure_keeps_original_and_clears_journal() {
    let app_data = temp_dir("locked-single");
    let output_dir = temp_dir("locked-single-output");
    let source = output_dir.join("data.bin");
    write_file(&source, &pattern_bytes(512 * 1024 + 3, 0x7171));
    let output = output_dir.join("archive.zip");
    let original = b"old archive bytes";
    write_file(&output, original);
    let journal_file = create_journal_file(&app_data);
    let cancel = AtomicBool::new(false);
    let lock = lock_without_delete_sharing(&output);

    let error = create_zip_with_conflict_and_journal(
        &request("job-locked-single", &output, &[&source]),
        &cancel,
        |_| {},
        override_conflict,
        Some(&journal_file),
    )
    .unwrap_err();
    drop(lock);

    assert_eq!(error.code, ErrorCode::IoError);
    assert_eq!(error.message, "압축 파일을 저장할 수 없습니다.");
    assert_eq!(fs::read(&output).unwrap(), original);
    assert!(no_hidden_or_system_attribute(&output));
    assert!(temp_files(&output_dir).is_empty());
    assert_eq!(
        file_names(&output_dir),
        vec!["archive.zip".to_string(), "data.bin".to_string()]
    );
    assert!(!journal_has_job(&journal_file, "job-locked-single"));
    assert!(!journal_temp_file(&journal_file).exists());

    let _ = fs::remove_dir_all(&app_data);
    let _ = fs::remove_dir_all(&output_dir);
}

#[cfg(windows)]
#[test]
fn split_rollback_restores_originals_and_clears_journal() {
    let app_data = temp_dir("locked-split");
    let output_dir = temp_dir("locked-split-output");
    let source = output_dir.join("data.bin");
    write_file(&source, &pattern_bytes(1536 * 1024 + 11, 0x8282));
    let output = output_dir.join("bundle.zip");
    let z01 = output_dir.join("bundle.z01");
    let z02 = output_dir.join("bundle.z02");
    write_file(&output, b"old-zip");
    write_file(&z01, b"old-z01");
    write_file(&z02, b"old-z02");
    let journal_file = create_journal_file(&app_data);
    let cancel = AtomicBool::new(false);
    let lock = lock_without_delete_sharing(&output);
    let mut request = request("job-locked-split", &output, &[&source]);
    request.split_size_bytes = Some(1024 * 1024);

    let error = create_zip_with_conflict_and_journal(
        &request,
        &cancel,
        |_| {},
        override_conflict,
        Some(&journal_file),
    )
    .unwrap_err();
    drop(lock);

    assert_eq!(error.code, ErrorCode::IoError);
    assert_eq!(error.message, "압축 파일을 저장할 수 없습니다.");
    assert_eq!(fs::read(&output).unwrap(), b"old-zip");
    assert_eq!(fs::read(&z01).unwrap(), b"old-z01");
    assert_eq!(fs::read(&z02).unwrap(), b"old-z02");
    for path in [&output, &z01, &z02] {
        assert!(
            no_hidden_or_system_attribute(path),
            "original file must keep normal attributes: {}",
            path.display()
        );
    }
    assert!(temp_files(&output_dir).is_empty());
    let mut names: Vec<String> = fs::read_dir(&output_dir)
        .unwrap()
        .filter_map(|entry| entry.ok())
        .map(|entry| entry.file_name().to_string_lossy().into_owned())
        .collect();
    names.sort();
    assert_eq!(
        names,
        vec![
            "bundle.z01".to_string(),
            "bundle.z02".to_string(),
            "bundle.zip".to_string(),
            "data.bin".to_string(),
        ]
    );
    assert!(!journal_has_job(&journal_file, "job-locked-split"));
    assert!(!journal_temp_file(&journal_file).exists());

    let _ = fs::remove_dir_all(&app_data);
    let _ = fs::remove_dir_all(&output_dir);
}

#[test]
fn split_finalize_folder_conflict_removes_temps_and_clears_journal() {
    let app_data = temp_dir("folder-conflict");
    let output_dir = temp_dir("folder-conflict-output");
    let source = output_dir.join("data.bin");
    write_file(&source, &pattern_bytes(1536 * 1024 + 11, 0x9393));
    let output = output_dir.join("bundle.zip");
    write_file(&output, b"old-zip");
    let journal_file = create_journal_file(&app_data);
    let cancel = AtomicBool::new(false);
    let mut created_dir = false;
    let mut request = request("job-folder-conflict", &output, &[&source]);
    request.split_size_bytes = Some(1024 * 1024);

    let error = create_zip_with_conflict_and_journal(
        &request,
        &cancel,
        |_| {
            if !created_dir {
                created_dir = true;
                fs::create_dir_all(output_dir.join("bundle.z01")).unwrap();
            }
        },
        override_conflict,
        Some(&journal_file),
    )
    .unwrap_err();

    assert_eq!(error.code, ErrorCode::NameConflict);
    assert_eq!(fs::read(&output).unwrap(), b"old-zip");
    assert!(no_hidden_or_system_attribute(&output));
    assert!(temp_files(&output_dir).is_empty());
    assert!(output_dir.join("bundle.z01").is_dir());
    let mut names: Vec<String> = fs::read_dir(&output_dir)
        .unwrap()
        .filter_map(|entry| entry.ok())
        .map(|entry| entry.file_name().to_string_lossy().into_owned())
        .collect();
    names.sort();
    assert_eq!(
        names,
        vec![
            "bundle.z01".to_string(),
            "bundle.zip".to_string(),
            "data.bin".to_string(),
        ]
    );
    assert!(!journal_has_job(&journal_file, "job-folder-conflict"));
    assert!(!journal_temp_file(&journal_file).exists());

    let _ = fs::remove_dir_all(&app_data);
    let _ = fs::remove_dir_all(&output_dir);
}

#[test]
fn journal_write_failure_does_not_block_creation() {
    let app_data = temp_dir("journal-unwritable");
    let output_dir = temp_dir("journal-unwritable-output");
    let source = output_dir.join("data.bin");
    let data = pattern_bytes(512 * 1024 + 7, 0xa4a4);
    write_file(&source, &data);
    let output = output_dir.join("bundle.zip");
    let journal_file = create_journal_file(&app_data);
    fs::create_dir_all(&journal_file).unwrap();
    let cancel = AtomicBool::new(false);

    let result = create_zip_with_conflict_and_journal(
        &request("job-journal-unwritable", &output, &[&source]),
        &cancel,
        |_| {},
        override_conflict,
        Some(&journal_file),
    )
    .unwrap();

    assert_eq!(result.status, CreateStatus::Completed);
    assert_eq!(result.added_count, 1);
    assert_eq!(read_entry(&output, "data.bin", None).unwrap(), data);
    assert!(no_hidden_or_system_attribute(&output));
    assert!(journal_file.is_dir());
    assert!(!journal_temp_file(&journal_file).exists());
    assert!(temp_files(&output_dir).is_empty());
    assert_eq!(
        file_names(&output_dir),
        vec!["bundle.zip".to_string(), "data.bin".to_string()]
    );

    let _ = fs::remove_dir_all(&app_data);
    let _ = fs::remove_dir_all(&output_dir);
}

#[test]
fn cleanup_removes_leftover_journal_temp_file() {
    let app_data = temp_dir("cleanup-journal-tmp");
    let journal_file = create_journal_file(&app_data);
    write_file(&journal_file, br#"{"jobs": {}}"#);
    let temp = journal_temp_file(&journal_file);
    write_file(&temp, b"partial journal");

    cleanup_interrupted_creates(&app_data);

    assert!(!temp.exists(), "leftover journal temp file remains");
    assert!(!journal_file.exists());

    let _ = fs::remove_dir_all(&app_data);
}

#[test]
fn cleans_up_leftover_temp_and_spool_files_after_crash() {
    let app_data = temp_dir("cleanup-temp");
    let output_dir = temp_dir("cleanup-temp-output");
    let temp = output_dir.join(".archive.zip.job-crash.partial");
    let volume = output_dir.join(".archive.zip.job-crash.v1.partial");
    let spool = output_dir.join(".archive.zip.job-crash.partial.0.partial");
    write_file(&temp, b"partial");
    write_file(&volume, b"volume");
    write_file(&spool, b"spool");

    let journal_file = create_journal_file(&app_data);
    let journal = CreateJournal::start(
        &journal_file,
        "job-crash",
        &[temp.clone(), volume.clone()],
        std::slice::from_ref(&spool),
    );
    drop(journal);
    assert!(temp.exists());
    assert!(volume.exists());
    assert!(spool.exists());

    cleanup_interrupted_creates(&app_data);

    assert!(!temp.exists());
    assert!(!volume.exists());
    assert!(!spool.exists());
    assert!(!journal_file.exists());

    let _ = fs::remove_dir_all(&app_data);
    let _ = fs::remove_dir_all(&output_dir);
}

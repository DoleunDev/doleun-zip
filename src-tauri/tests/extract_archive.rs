use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::thread;
use std::time::Duration;

use doleun_zip_lib::conflict::{
    ConflictAction, ConflictPolicy, ConflictPrompt, ConflictResolution,
};
use doleun_zip_lib::error::ErrorCode;
use doleun_zip_lib::extract::{
    extract_archive as run_extract, extract_archive_with_conflict, ExtractRequest, ExtractStatus,
};
use doleun_zip_lib::progress::RemainingState;
use zip::write::SimpleFileOptions;
use zip::ZipWriter;

fn temp_dir(name: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!(
        "doleun_zip_extract_{}_{}",
        name,
        std::process::id()
    ));
    let _ = fs::remove_dir_all(&dir);
    fs::create_dir_all(&dir).unwrap();
    dir
}

fn write_zip(path: &PathBuf, files: &[(&str, &[u8])]) {
    let file = fs::File::create(path).unwrap();
    let mut zip = ZipWriter::new(file);
    let stored = SimpleFileOptions::default().compression_method(zip::CompressionMethod::Stored);
    for (name, data) in files {
        zip.start_file(*name, stored).unwrap();
        zip.write_all(data).unwrap();
    }
    zip.finish().unwrap();
}

fn write_deflated_zip(path: &PathBuf, files: &[(&str, &[u8])]) {
    let file = fs::File::create(path).unwrap();
    let mut zip = ZipWriter::new(file);
    let deflated =
        SimpleFileOptions::default().compression_method(zip::CompressionMethod::Deflated);
    for (name, data) in files {
        zip.start_file(*name, deflated).unwrap();
        zip.write_all(data).unwrap();
    }
    zip.finish().unwrap();
}

fn patterned(size: usize, seed: u64) -> Vec<u8> {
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

fn collect_partial_files(dir: &Path, found: &mut Vec<PathBuf>) {
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if path.is_dir() {
            collect_partial_files(&path, found);
        } else if path
            .file_name()
            .and_then(|name| name.to_str())
            .is_some_and(|name| name.contains("partial"))
        {
            found.push(path);
        }
    }
}

fn assert_no_partial_files(dir: &Path) {
    let mut found = Vec::new();
    collect_partial_files(dir, &mut found);
    assert!(found.is_empty(), "leftover partial files: {found:?}");
}

fn crc32(bytes: &[u8]) -> u32 {
    let mut crc = 0xffff_ffffu32;
    for &b in bytes {
        crc ^= b as u32;
        for _ in 0..8 {
            if crc & 1 != 0 {
                crc = (crc >> 1) ^ 0xedb8_8320;
            } else {
                crc >>= 1;
            }
        }
    }
    !crc
}

fn write_raw_zip_with_method(path: &PathBuf, name: &[u8], data: &[u8], method: u16) {
    let crc = crc32(data);
    let mut out: Vec<u8> = Vec::new();
    let put16 = |out: &mut Vec<u8>, v: u16| out.extend_from_slice(&v.to_le_bytes());
    let put32 = |out: &mut Vec<u8>, v: u32| out.extend_from_slice(&v.to_le_bytes());

    put32(&mut out, 0x0403_4b50);
    put16(&mut out, 20);
    put16(&mut out, 0);
    put16(&mut out, method);
    put16(&mut out, 0);
    put16(&mut out, 0);
    put32(&mut out, crc);
    put32(&mut out, data.len() as u32);
    put32(&mut out, data.len() as u32);
    put16(&mut out, name.len() as u16);
    put16(&mut out, 0);
    out.extend_from_slice(name);
    out.extend_from_slice(data);
    let cd_offset = out.len() as u32;

    put32(&mut out, 0x0201_4b50);
    put16(&mut out, 20);
    put16(&mut out, 20);
    put16(&mut out, 0);
    put16(&mut out, method);
    put16(&mut out, 0);
    put16(&mut out, 0);
    put32(&mut out, crc);
    put32(&mut out, data.len() as u32);
    put32(&mut out, data.len() as u32);
    put16(&mut out, name.len() as u16);
    put16(&mut out, 0);
    put16(&mut out, 0);
    put16(&mut out, 0);
    put16(&mut out, 0);
    put32(&mut out, 0);
    put32(&mut out, 0);
    out.extend_from_slice(name);
    let cd_size = out.len() as u32 - cd_offset;

    put32(&mut out, 0x0605_4b50);
    put16(&mut out, 0);
    put16(&mut out, 0);
    put16(&mut out, 1);
    put16(&mut out, 1);
    put32(&mut out, cd_size);
    put32(&mut out, cd_offset);
    put16(&mut out, 0);
    fs::write(path, out).unwrap();
}

fn write_raw_zip(path: &PathBuf, name: &[u8], data: &[u8]) {
    write_raw_zip_with_method(path, name, data, 0);
}

fn write_raw_zip_entries(path: &PathBuf, entries: &[(&[u8], &[u8], u16)]) {
    let mut out: Vec<u8> = Vec::new();
    let put16 = |out: &mut Vec<u8>, v: u16| out.extend_from_slice(&v.to_le_bytes());
    let put32 = |out: &mut Vec<u8>, v: u32| out.extend_from_slice(&v.to_le_bytes());
    let mut central_records = Vec::new();

    for (name, data, method) in entries {
        let offset = out.len() as u32;
        let crc = if *method == 0 { crc32(data) } else { 0 };
        put32(&mut out, 0x0403_4b50);
        put16(&mut out, 20);
        put16(&mut out, 0);
        put16(&mut out, *method);
        put16(&mut out, 0);
        put16(&mut out, 0);
        put32(&mut out, crc);
        put32(&mut out, data.len() as u32);
        put32(&mut out, data.len() as u32);
        put16(&mut out, name.len() as u16);
        put16(&mut out, 0);
        out.extend_from_slice(name);
        out.extend_from_slice(data);

        put32(&mut central_records, 0x0201_4b50);
        put16(&mut central_records, 20);
        put16(&mut central_records, 20);
        put16(&mut central_records, 0);
        put16(&mut central_records, *method);
        put16(&mut central_records, 0);
        put16(&mut central_records, 0);
        put32(&mut central_records, crc);
        put32(&mut central_records, data.len() as u32);
        put32(&mut central_records, data.len() as u32);
        put16(&mut central_records, name.len() as u16);
        put16(&mut central_records, 0);
        put16(&mut central_records, 0);
        put16(&mut central_records, 0);
        put16(&mut central_records, 0);
        put32(&mut central_records, 0);
        put32(&mut central_records, offset);
        central_records.extend_from_slice(name);
    }

    let cd_offset = out.len() as u32;
    out.extend_from_slice(&central_records);
    let cd_size = out.len() as u32 - cd_offset;
    put32(&mut out, 0x0605_4b50);
    put16(&mut out, 0);
    put16(&mut out, 0);
    put16(&mut out, entries.len() as u16);
    put16(&mut out, entries.len() as u16);
    put32(&mut out, cd_size);
    put32(&mut out, cd_offset);
    put16(&mut out, 0);
    fs::write(path, out).unwrap();
}

fn request(
    job_id: &str,
    archive: &Path,
    destination: &Path,
    entries: Option<Vec<&str>>,
) -> ExtractRequest {
    ExtractRequest {
        job_id: job_id.to_string(),
        archive_path: archive.to_string_lossy().to_string(),
        destination: destination.to_string_lossy().to_string(),
        entries: entries.map(|items| items.into_iter().map(str::to_string).collect()),
        password: None,
    }
}

#[test]
fn extracts_all_entries_into_destination_and_reports_progress() {
    let dir = temp_dir("all");
    let zip = dir.join("sample.zip");
    write_zip(
        &zip,
        &[
            ("readme.md", b"hello"),
            ("folder/note.txt", "안녕하세요".as_bytes()),
            ("folder/deep/data.bin", &[1, 2, 3]),
        ],
    );
    let dest = dir.join("sample");
    let cancel = AtomicBool::new(false);
    let mut progress = Vec::new();

    let result = run_extract(&request("job-1", &zip, &dest, None), &cancel, |update| {
        progress.push(update)
    })
    .unwrap();

    assert_eq!(result.status, ExtractStatus::Completed);
    assert_eq!(result.extracted_count, 3);
    assert_eq!(result.destination, dest.to_string_lossy());
    assert!(result.error.is_none());
    assert_eq!(fs::read(dest.join("readme.md")).unwrap(), b"hello");
    assert_eq!(
        fs::read(dest.join("folder/note.txt")).unwrap(),
        "안녕하세요".as_bytes()
    );
    assert_eq!(
        fs::read(dest.join("folder/deep/data.bin")).unwrap(),
        vec![1, 2, 3]
    );

    let completed: Vec<u32> = progress.iter().map(|p| p.completed).collect();
    assert_eq!(completed, vec![0, 1, 2, 3]);
    assert!(progress.iter().all(|p| p.total == 3));
    assert!(progress.iter().all(|p| p.job_id == "job-1"));
    let expected_total = b"hello".len() as u64 + "안녕하세요".len() as u64 + 3;
    assert!(progress.iter().all(|p| p.total_bytes == expected_total));
    let processed: Vec<u64> = progress.iter().map(|p| p.processed_bytes).collect();
    assert_eq!(processed[0], 0);
    assert!(processed.windows(2).all(|pair| pair[1] >= pair[0]));
    assert_eq!(progress.last().unwrap().processed_bytes, expected_total);
    for update in &progress {
        match update.remaining_state {
            RemainingState::Ready => assert!(update.remaining_seconds.is_some()),
            RemainingState::Calculating | RemainingState::Unavailable => {
                assert!(update.remaining_seconds.is_none());
            }
        }
    }

    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn reports_byte_progress_metrics_for_zip_entries_in_order() {
    let dir = temp_dir("byte-progress");
    let zip = dir.join("sizes.zip");
    let first = patterned(4_000, 11);
    let second = patterned(6_000, 22);
    write_deflated_zip(
        &zip,
        &[
            ("first.bin", first.as_slice()),
            ("second.bin", second.as_slice()),
        ],
    );
    let dest = dir.join("dest");
    let cancel = AtomicBool::new(false);
    let mut progress = Vec::new();

    let result = run_extract(
        &request("job-bytes", &zip, &dest, None),
        &cancel,
        |update| progress.push(update),
    )
    .unwrap();

    assert_eq!(result.status, ExtractStatus::Completed);
    assert_eq!(progress.first().unwrap().processed_bytes, 0);
    assert_eq!(progress.first().unwrap().total_bytes, 10_000);
    let processed: Vec<u64> = progress
        .iter()
        .map(|update| update.processed_bytes)
        .collect();
    assert!(processed.windows(2).all(|pair| pair[1] >= pair[0]));
    assert_eq!(*processed.last().unwrap(), 10_000);
    let elapsed: Vec<u64> = progress.iter().map(|update| update.elapsed_ms).collect();
    assert!(elapsed.windows(2).all(|pair| pair[1] >= pair[0]));
    assert!(progress.iter().all(|update| update.total_bytes == 10_000));
    assert!(progress.iter().all(|update| update.job_id == "job-bytes"));
    assert!(progress
        .iter()
        .all(|update| update.speed_bytes_per_second <= 10_000 * 1_000));
    let last = progress.last().unwrap();
    assert!(matches!(
        last.remaining_state,
        RemainingState::Calculating | RemainingState::Ready | RemainingState::Unavailable
    ));

    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn conflict_prompt_wait_is_excluded_from_progress_time() {
    let dir = temp_dir("conflict-wait");
    let zip = dir.join("sample.zip");
    write_zip(&zip, &[("a.txt", b"new"), ("b.txt", b"fresh")]);
    let dest = dir.join("dest");
    fs::create_dir_all(&dest).unwrap();
    fs::write(dest.join("a.txt"), b"keep").unwrap();
    let cancel = AtomicBool::new(false);
    let mut progress = Vec::new();

    let result = extract_archive_with_conflict(
        &request("job-wait", &zip, &dest, None),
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

    assert_eq!(result.status, ExtractStatus::Completed);
    assert!(!progress.is_empty());
    let last = progress.last().unwrap();
    assert!(
        last.elapsed_ms < 300,
        "waiting for the conflict answer leaked into progress time: {} ms",
        last.elapsed_ms
    );

    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn extracts_many_deflated_zip_entries_in_parallel_with_matching_content() {
    let dir = temp_dir("many-deflated");
    let zip = dir.join("many.zip");
    let expected: Vec<(String, Vec<u8>)> = (0..48u64)
        .map(|index| {
            let size = 64 * 1024 + (index as usize * 1379 % (96 * 1024));
            (
                format!("folder-{}/file-{index:02}.bin", index % 5),
                patterned(size, index + 1),
            )
        })
        .collect();
    let files: Vec<(&str, &[u8])> = expected
        .iter()
        .map(|(name, data)| (name.as_str(), data.as_slice()))
        .collect();
    write_deflated_zip(&zip, &files);
    let dest = dir.join("dest");
    let cancel = AtomicBool::new(false);
    let mut progress = Vec::new();

    let result = run_extract(&request("job-many", &zip, &dest, None), &cancel, |update| {
        progress.push(update)
    })
    .unwrap();

    assert_eq!(result.status, ExtractStatus::Completed);
    assert_eq!(result.extracted_count, expected.len() as u32);
    for (name, data) in &expected {
        assert_eq!(
            fs::read(dest.join(name)).unwrap(),
            *data,
            "content mismatch: {name}"
        );
    }
    let completed: Vec<u32> = progress.iter().map(|update| update.completed).collect();
    assert!(completed.windows(2).all(|pair| pair[1] >= pair[0]));
    let mut completed_steps = vec![completed[0]];
    for &value in &completed[1..] {
        if *completed_steps.last().unwrap() != value {
            completed_steps.push(value);
        }
    }
    assert_eq!(
        completed_steps,
        (0..=expected.len() as u32).collect::<Vec<_>>()
    );
    let expected_order: Vec<String> = expected.iter().map(|(name, _)| name.clone()).collect();
    let mut reported: Vec<String> = Vec::new();
    let mut last_completed = 0;
    for update in progress
        .iter()
        .filter(|update| !update.current_entry.is_none())
    {
        if update.completed > last_completed {
            last_completed = update.completed;
            reported.push(update.current_entry.clone().unwrap());
        }
    }
    assert_eq!(reported, expected_order);
    let processed: Vec<u64> = progress
        .iter()
        .map(|update| update.processed_bytes)
        .collect();
    assert!(processed.windows(2).all(|pair| pair[1] >= pair[0]));
    let total_bytes: u64 = expected.iter().map(|(_, data)| data.len() as u64).sum();
    assert_eq!(progress.first().unwrap().total_bytes, total_bytes);
    assert_eq!(*processed.last().unwrap(), total_bytes);
    assert_no_partial_files(&dest);

    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn extracts_only_selected_entries_or_a_selected_folder() {
    let dir = temp_dir("selected");
    let zip = dir.join("sample.zip");
    write_zip(
        &zip,
        &[
            ("folder/a.txt", b"a"),
            ("folder/b.txt", b"b"),
            ("other.txt", b"o"),
        ],
    );

    let dest1 = dir.join("dest1");
    let cancel = AtomicBool::new(false);
    let result1 = run_extract(
        &request(
            "job-sel",
            &zip,
            &dest1,
            Some(vec!["folder/a.txt", "other.txt"]),
        ),
        &cancel,
        |_| {},
    )
    .unwrap();
    assert_eq!(result1.status, ExtractStatus::Completed);
    assert_eq!(result1.extracted_count, 2);
    assert!(dest1.join("folder/a.txt").exists());
    assert!(dest1.join("other.txt").exists());
    assert!(!dest1.join("folder/b.txt").exists());

    let dest2 = dir.join("dest2");
    let result2 = run_extract(
        &request("job-folder", &zip, &dest2, Some(vec!["folder"])),
        &cancel,
        |_| {},
    )
    .unwrap();
    assert_eq!(result2.extracted_count, 2);
    assert!(dest2.join("folder/a.txt").exists());
    assert!(dest2.join("folder/b.txt").exists());
    assert!(!dest2.join("other.txt").exists());

    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn stops_safely_before_writing_when_a_target_name_already_exists() {
    let dir = temp_dir("conflict");
    let zip = dir.join("sample.zip");
    write_zip(&zip, &[("a.txt", b"new"), ("b.txt", b"fresh")]);
    let dest = dir.join("dest");
    fs::create_dir_all(&dest).unwrap();
    fs::write(dest.join("a.txt"), b"keep").unwrap();
    let cancel = AtomicBool::new(false);

    let error =
        run_extract(&request("job-conflict", &zip, &dest, None), &cancel, |_| {}).unwrap_err();

    assert_eq!(error.code, ErrorCode::NameConflict);
    assert_eq!(
        error.message,
        "같은 이름의 파일이 이미 있어 풀기를 중단했습니다."
    );
    assert_eq!(fs::read(dest.join("a.txt")).unwrap(), b"keep");
    assert!(!dest.join("b.txt").exists());

    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn overwrites_conflicting_files_when_the_user_chooses_overwrite() {
    let dir = temp_dir("conflict-overwrite");
    let zip = dir.join("sample.zip");
    write_zip(&zip, &[("a.txt", b"new"), ("b.txt", b"fresh")]);
    let dest = dir.join("dest");
    fs::create_dir_all(&dest).unwrap();
    fs::write(dest.join("a.txt"), b"keep").unwrap();
    let cancel = AtomicBool::new(false);
    let mut prompts = Vec::new();

    let result = extract_archive_with_conflict(
        &request("job-overwrite", &zip, &dest, None),
        &cancel,
        |_| {},
        |prompt| {
            prompts.push(prompt);
            Ok(ConflictResolution {
                action: ConflictAction::Overwrite,
                apply_all: false,
            })
        },
    )
    .unwrap();

    assert_eq!(result.status, ExtractStatus::Completed);
    assert_eq!(result.extracted_count, 2);
    assert_eq!(fs::read(dest.join("a.txt")).unwrap(), b"new");
    assert_eq!(fs::read(dest.join("b.txt")).unwrap(), b"fresh");
    assert_eq!(prompts.len(), 1);
    assert_eq!(prompts[0].job_id, "job-overwrite");
    assert_eq!(prompts[0].conflicts, vec!["a.txt".to_string()]);

    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn skips_conflicting_files_when_the_user_chooses_skip() {
    let dir = temp_dir("conflict-skip");
    let zip = dir.join("sample.zip");
    write_zip(&zip, &[("a.txt", b"new"), ("b.txt", b"fresh")]);
    let dest = dir.join("dest");
    fs::create_dir_all(&dest).unwrap();
    fs::write(dest.join("a.txt"), b"keep").unwrap();
    let cancel = AtomicBool::new(false);
    let mut progress = Vec::new();

    let result = extract_archive_with_conflict(
        &request("job-skip", &zip, &dest, None),
        &cancel,
        |update| progress.push(update),
        |_| {
            Ok(ConflictResolution {
                action: ConflictAction::Skip,
                apply_all: false,
            })
        },
    )
    .unwrap();

    assert_eq!(result.status, ExtractStatus::Completed);
    assert_eq!(result.extracted_count, 1);
    assert_eq!(fs::read(dest.join("a.txt")).unwrap(), b"keep");
    assert_eq!(fs::read(dest.join("b.txt")).unwrap(), b"fresh");
    assert_eq!(progress.first().unwrap().total, 1);
    assert_eq!(progress.last().unwrap().completed, 1);

    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn renames_conflicting_files_with_a_unique_name_in_the_same_folder() {
    let dir = temp_dir("conflict-rename");
    let zip = dir.join("sample.zip");
    write_zip(
        &zip,
        &[("note.txt", b"new"), ("folder/img.png", b"new-image")],
    );
    let dest = dir.join("dest");
    fs::create_dir_all(dest.join("folder")).unwrap();
    fs::write(dest.join("note.txt"), b"keep").unwrap();
    fs::write(dest.join("note (1).txt"), b"keep-1").unwrap();
    fs::write(dest.join("folder/img.png"), b"keep-image").unwrap();
    let cancel = AtomicBool::new(false);

    let result = extract_archive_with_conflict(
        &request("job-rename", &zip, &dest, None),
        &cancel,
        |_| {},
        |_| {
            Ok(ConflictResolution {
                action: ConflictAction::Rename,
                apply_all: false,
            })
        },
    )
    .unwrap();

    assert_eq!(result.status, ExtractStatus::Completed);
    assert_eq!(result.extracted_count, 2);
    assert_eq!(fs::read(dest.join("note.txt")).unwrap(), b"keep");
    assert_eq!(fs::read(dest.join("note (1).txt")).unwrap(), b"keep-1");
    assert_eq!(fs::read(dest.join("note (2).txt")).unwrap(), b"new");
    assert_eq!(
        fs::read(dest.join("folder/img (1).png")).unwrap(),
        b"new-image"
    );

    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn applies_the_same_policy_to_remaining_conflicts_when_apply_all_is_chosen() {
    let dir = temp_dir("conflict-apply-all");
    let zip = dir.join("sample.zip");
    write_zip(&zip, &[("a.txt", b"new-a"), ("b.txt", b"new-b")]);
    let dest = dir.join("dest");
    fs::create_dir_all(&dest).unwrap();
    fs::write(dest.join("a.txt"), b"old-a").unwrap();
    fs::write(dest.join("b.txt"), b"old-b").unwrap();
    let cancel = AtomicBool::new(false);
    let mut prompts = Vec::new();

    let result = extract_archive_with_conflict(
        &request("job-apply-all", &zip, &dest, None),
        &cancel,
        |_| {},
        |prompt| {
            prompts.push(prompt);
            Ok(ConflictResolution {
                action: ConflictAction::Overwrite,
                apply_all: true,
            })
        },
    )
    .unwrap();

    assert_eq!(result.status, ExtractStatus::Completed);
    assert_eq!(result.extracted_count, 2);
    assert_eq!(fs::read(dest.join("a.txt")).unwrap(), b"new-a");
    assert_eq!(fs::read(dest.join("b.txt")).unwrap(), b"new-b");
    assert_eq!(prompts.len(), 1);
    assert_eq!(
        prompts[0].conflicts,
        vec!["a.txt".to_string(), "b.txt".to_string()]
    );

    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn apply_all_rename_renames_every_remaining_conflict_without_prompting_again() {
    let dir = temp_dir("conflict-apply-all-rename");
    let zip = dir.join("sample.zip");
    write_zip(&zip, &[("a.txt", b"new-a"), ("b.txt", b"new-b")]);
    let dest = dir.join("dest");
    fs::create_dir_all(&dest).unwrap();
    fs::write(dest.join("a.txt"), b"old-a").unwrap();
    fs::write(dest.join("b.txt"), b"old-b").unwrap();
    let cancel = AtomicBool::new(false);
    let mut prompts: Vec<ConflictPrompt> = Vec::new();

    let result = extract_archive_with_conflict(
        &request("job-apply-all-rename", &zip, &dest, None),
        &cancel,
        |_| {},
        |prompt| {
            prompts.push(prompt);
            Ok(ConflictResolution {
                action: ConflictAction::Rename,
                apply_all: true,
            })
        },
    )
    .unwrap();

    assert_eq!(result.status, ExtractStatus::Completed);
    assert_eq!(result.extracted_count, 2);
    assert_eq!(prompts.len(), 1);
    assert_eq!(fs::read(dest.join("a.txt")).unwrap(), b"old-a");
    assert_eq!(fs::read(dest.join("b.txt")).unwrap(), b"old-b");
    assert_eq!(fs::read(dest.join("a (1).txt")).unwrap(), b"new-a");
    assert_eq!(fs::read(dest.join("b (1).txt")).unwrap(), b"new-b");

    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn apply_all_skip_skips_every_remaining_conflict_without_prompting_again() {
    let dir = temp_dir("conflict-apply-all-skip");
    let zip = dir.join("sample.zip");
    write_zip(
        &zip,
        &[
            ("a.txt", b"new-a"),
            ("b.txt", b"new-b"),
            ("c.txt", b"new-c"),
        ],
    );
    let dest = dir.join("dest");
    fs::create_dir_all(&dest).unwrap();
    fs::write(dest.join("a.txt"), b"old-a").unwrap();
    fs::write(dest.join("b.txt"), b"old-b").unwrap();
    let cancel = AtomicBool::new(false);
    let mut prompts = Vec::new();

    let result = extract_archive_with_conflict(
        &request("job-apply-all-skip", &zip, &dest, None),
        &cancel,
        |_| {},
        |prompt| {
            prompts.push(prompt);
            Ok(ConflictResolution {
                action: ConflictAction::Skip,
                apply_all: true,
            })
        },
    )
    .unwrap();

    assert_eq!(result.status, ExtractStatus::Completed);
    assert_eq!(result.extracted_count, 1);
    assert_eq!(prompts.len(), 1);
    assert_eq!(fs::read(dest.join("a.txt")).unwrap(), b"old-a");
    assert_eq!(fs::read(dest.join("b.txt")).unwrap(), b"old-b");
    assert_eq!(fs::read(dest.join("c.txt")).unwrap(), b"new-c");

    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn rename_avoids_a_case_insensitive_collision_with_another_target() {
    let dir = temp_dir("conflict-case-insensitive");
    let zip = dir.join("sample.zip");
    write_zip(&zip, &[("a.txt", b"new-a"), ("A (1).txt", b"planned-a1")]);
    let dest = dir.join("dest");
    fs::create_dir_all(&dest).unwrap();
    fs::write(dest.join("a.txt"), b"old-a").unwrap();
    let cancel = AtomicBool::new(false);

    let result = extract_archive_with_conflict(
        &request("job-case", &zip, &dest, None),
        &cancel,
        |_| {},
        |_| {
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
    assert_eq!(fs::read(dest.join("A (1).txt")).unwrap(), b"planned-a1");
    assert_eq!(fs::read(dest.join("a (2).txt")).unwrap(), b"new-a");

    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn stops_without_deleting_when_a_target_path_is_an_existing_directory() {
    let dir = temp_dir("conflict-directory");
    let zip = dir.join("sample.zip");
    write_zip(&zip, &[("folder", b"new-file")]);
    let dest = dir.join("dest");
    fs::create_dir_all(dest.join("folder")).unwrap();
    fs::write(dest.join("folder/keep.txt"), b"keep").unwrap();
    let cancel = AtomicBool::new(false);

    let error = run_extract(&request("job-dir", &zip, &dest, None), &cancel, |_| {}).unwrap_err();

    assert_eq!(error.code, ErrorCode::NameConflict);
    assert_eq!(fs::read(dest.join("folder/keep.txt")).unwrap(), b"keep");

    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn keeps_extracted_files_when_cancelled_midway() {
    let dir = temp_dir("cancel");
    let zip = dir.join("sample.zip");
    write_zip(&zip, &[("a.txt", b"a"), ("b.txt", b"b"), ("c.txt", b"c")]);
    let dest = dir.join("dest");
    let cancel = AtomicBool::new(false);

    let result = run_extract(
        &request("job-cancel", &zip, &dest, None),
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
    assert!(dest.join("a.txt").exists());
    assert!(!dest.join("b.txt").exists());
    assert!(!dest.join("c.txt").exists());

    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn cancels_parallel_zip_extraction_without_leaving_partial_or_extra_files() {
    let dir = temp_dir("cancel-parallel");
    let zip = dir.join("large.zip");
    let data = patterned(2 * 1024 * 1024, 7);
    let files: Vec<(String, Vec<u8>)> = (0..4)
        .map(|index| (format!("large-{index}.bin"), data.clone()))
        .collect();
    let file_refs: Vec<(&str, &[u8])> = files
        .iter()
        .map(|(name, bytes)| (name.as_str(), bytes.as_slice()))
        .collect();
    write_deflated_zip(&zip, &file_refs);
    let dest = dir.join("dest");
    let cancel = AtomicBool::new(false);

    let result = run_extract(
        &request("job-cancel-parallel", &zip, &dest, None),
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
    assert!(dest.join("large-0.bin").exists());
    assert!(!dest.join("large-1.bin").exists());
    assert!(!dest.join("large-2.bin").exists());
    assert!(!dest.join("large-3.bin").exists());
    assert_no_partial_files(&dest);

    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn rejects_entries_that_escape_the_destination_folder() {
    let dir = temp_dir("escape");
    let zip = dir.join("evil.zip");
    write_raw_zip(&zip, b"../evil.txt", b"bad");
    let dest = dir.join("outer").join("dest");
    let cancel = AtomicBool::new(false);

    let error = run_extract(&request("job-evil", &zip, &dest, None), &cancel, |_| {}).unwrap_err();

    assert_eq!(error.code, ErrorCode::UnsafePath);
    assert!(!dir.join("outer").join("evil.txt").exists());
    assert!(!dest.join("evil.txt").exists());

    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn rejects_absolute_entry_paths() {
    let dir = temp_dir("absolute");
    let zip = dir.join("absolute.zip");
    write_raw_zip(&zip, b"C:/evil.txt", b"bad");
    let dest = dir.join("dest");
    let cancel = AtomicBool::new(false);

    let error = run_extract(&request("job-abs", &zip, &dest, None), &cancel, |_| {}).unwrap_err();

    assert_eq!(error.code, ErrorCode::UnsafePath);
    assert!(!dest.join("evil.txt").exists());

    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn rejects_posix_and_unc_absolute_entry_paths() {
    let dir = temp_dir("posix-absolute");
    let cancel = AtomicBool::new(false);

    for (idx, raw_name) in [
        b"/evil.txt".as_slice(),
        b"//server/share/evil.txt".as_slice(),
    ]
    .into_iter()
    .enumerate()
    {
        let zip = dir.join(format!("absolute-{idx}.zip"));
        write_raw_zip(&zip, raw_name, b"bad");
        let dest = dir.join(format!("dest-{idx}"));
        let error =
            run_extract(&request("job-posix", &zip, &dest, None), &cancel, |_| {}).unwrap_err();
        assert_eq!(error.code, ErrorCode::UnsafePath);
        assert!(!dest.join("evil.txt").exists());
    }

    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn stops_safely_when_a_folder_name_is_blocked_by_an_existing_file() {
    let dir = temp_dir("ancestor-conflict");
    let zip = dir.join("sample.zip");
    write_zip(&zip, &[("folder/a.txt", b"new")]);
    let dest = dir.join("dest");
    fs::create_dir_all(&dest).unwrap();
    fs::write(dest.join("folder"), b"keep").unwrap();
    let cancel = AtomicBool::new(false);

    let error =
        run_extract(&request("job-ancestor", &zip, &dest, None), &cancel, |_| {}).unwrap_err();

    assert_eq!(error.code, ErrorCode::NameConflict);
    assert_eq!(fs::read(dest.join("folder")).unwrap(), b"keep");

    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn removes_partially_written_file_and_keeps_completed_count_on_failure() {
    let dir = temp_dir("partial");
    let zip = dir.join("broken-entry.zip");
    write_raw_zip_with_method(&zip, b"broken.bin", &[0xff, 0xff, 0xff, 0xff], 8);
    let dest = dir.join("dest");
    let cancel = AtomicBool::new(false);

    let result = run_extract(&request("job-partial", &zip, &dest, None), &cancel, |_| {}).unwrap();

    assert_eq!(result.status, ExtractStatus::Failed);
    assert_eq!(result.extracted_count, 0);
    assert_eq!(result.error.unwrap().code, ErrorCode::CorruptArchive);
    assert!(!dest.join("broken.bin").exists());

    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn removes_partial_files_and_reports_failure_when_one_parallel_entry_is_corrupt() {
    let dir = temp_dir("parallel-corrupt");
    let zip = dir.join("mixed.zip");
    let bad = [0xffu8, 0xff, 0xff, 0xff];
    write_raw_zip_entries(
        &zip,
        &[
            (b"ok.txt", b"ok", 0),
            (b"bad.bin", &bad, 8),
            (b"later.txt", b"later", 0),
        ],
    );
    let dest = dir.join("dest");
    let cancel = AtomicBool::new(false);

    let result = run_extract(&request("job-mixed", &zip, &dest, None), &cancel, |_| {}).unwrap();

    assert_eq!(result.status, ExtractStatus::Failed);
    assert_eq!(result.error.unwrap().code, ErrorCode::CorruptArchive);
    // 손상 항목이 먼저 실패하면 정상 항목이 끝나기 전에 중단될 수 있어 둘 다 병렬 동작으로 본다.
    let ok_path = dest.join("ok.txt");
    if ok_path.exists() {
        assert_eq!(result.extracted_count, 1);
        assert_eq!(fs::read(&ok_path).unwrap(), b"ok");
    } else {
        assert_eq!(result.extracted_count, 0);
    }
    assert!(!dest.join("bad.bin").exists());
    assert!(!dest.join("later.txt").exists());
    assert_no_partial_files(&dest);

    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn rejects_corrupt_and_unsupported_archives_with_distinct_errors() {
    let dir = temp_dir("errors");
    let corrupt = dir.join("broken.zip");
    fs::write(&corrupt, b"not a zip").unwrap();
    let unsupported = dir.join("book.alz");
    fs::write(&unsupported, b"ALZ").unwrap();
    let dest = dir.join("dest");
    let cancel = AtomicBool::new(false);

    let corrupt_error = run_extract(
        &request("job-corrupt", &corrupt, &dest, None),
        &cancel,
        |_| {},
    )
    .unwrap_err();
    let unsupported_error = run_extract(
        &request("job-unsupported", &unsupported, &dest, None),
        &cancel,
        |_| {},
    )
    .unwrap_err();

    assert_eq!(corrupt_error.code, ErrorCode::CorruptArchive);
    assert_eq!(unsupported_error.code, ErrorCode::UnsupportedFormat);
    assert_ne!(corrupt_error.message, unsupported_error.message);

    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn serializes_extract_contract_payloads_in_camel_case_json() {
    let dir = temp_dir("contract");
    let zip = dir.join("sample.zip");
    write_zip(&zip, &[("a.txt", b"a")]);
    let dest = dir.join("dest");
    let cancel = AtomicBool::new(false);
    let mut first_progress = None;

    let result = run_extract(&request("job-json", &zip, &dest, None), &cancel, |update| {
        if first_progress.is_none() {
            first_progress = Some(update);
        }
    })
    .unwrap();

    let result_value = serde_json::to_value(&result).unwrap();
    assert_eq!(result_value["status"], "completed");
    assert_eq!(result_value["extractedCount"], 1);
    assert_eq!(result_value["destination"], dest.to_string_lossy().as_ref());
    assert!(result_value["error"].is_null());

    let progress_value = serde_json::to_value(first_progress.unwrap()).unwrap();
    assert_eq!(progress_value["jobId"], "job-json");
    assert_eq!(progress_value["completed"], 0);
    assert_eq!(progress_value["total"], 1);
    assert!(progress_value["currentEntry"].is_null());
    assert_eq!(progress_value["processedBytes"], 0);
    assert_eq!(progress_value["totalBytes"], 1);
    assert!(progress_value["elapsedMs"].is_number());
    assert!(progress_value["speedBytesPerSecond"].is_number());
    assert!(progress_value["remainingSeconds"].is_null());
    assert_eq!(progress_value["remainingState"], "calculating");

    let resolution_value = serde_json::to_value(ConflictResolution {
        action: ConflictAction::Rename,
        apply_all: true,
    })
    .unwrap();
    assert_eq!(resolution_value["action"], "rename");
    assert_eq!(resolution_value["applyAll"], true);
    let parsed_resolution: ConflictResolution = serde_json::from_value(serde_json::json!({
        "action": "overwrite",
        "applyAll": true
    }))
    .unwrap();
    assert_eq!(
        parsed_resolution,
        ConflictResolution {
            action: ConflictAction::Overwrite,
            apply_all: true
        }
    );
    assert_eq!(
        serde_json::to_value(ConflictPolicy::Ask).unwrap(),
        serde_json::json!("ask")
    );

    let prompt_value = serde_json::to_value(ConflictPrompt {
        job_id: "job-json".to_string(),
        conflicts: vec!["a.txt".to_string()],
    })
    .unwrap();
    assert_eq!(prompt_value["jobId"], "job-json");
    assert_eq!(prompt_value["conflicts"][0], "a.txt");

    let _ = fs::remove_dir_all(&dir);
}

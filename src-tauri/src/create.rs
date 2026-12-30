use std::collections::HashSet;
use std::fs::{self, File};
use std::io::{self, BufReader, BufWriter, Read, Seek, SeekFrom, Write};
use std::num::Wrapping;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::OnceLock;
use std::time::Instant;

use flate2::write::DeflateEncoder;
use flate2::{Compress, Compression, FlushCompress, Status};
use serde::{Deserialize, Serialize};

use crate::conflict::{apply_conflict_action, ConflictAction, ConflictPrompt, ConflictResolution};
use crate::create_journal::CreateJournal;
use crate::error::AppError;
use crate::progress::{ProgressClock, ProgressSampler, RemainingState};
use crate::workers::{self, RunStatus, WorkerAction, WorkerObserver, CHUNK_SIZE};

const LARGE_FILE_THRESHOLD: u64 = 8 * 1024 * 1024;
const COMPRESSION_BLOCK_SIZE: u64 = 4 * 1024 * 1024;
const ZIP_COMPRESSION_LEVEL: u32 = 7;
const MIN_SPLIT_BYTES: u64 = 1024 * 1024;
const MAX_SPLIT_BYTES: u64 = 4 * 1024 * 1024 * 1024;

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateZipRequest {
    pub job_id: String,
    pub output_path: String,
    pub sources: Vec<String>,
    #[serde(default)]
    pub password: Option<String>,
    #[serde(default)]
    pub split_size_bytes: Option<u64>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateProgress {
    pub job_id: String,
    pub completed: u32,
    pub total: u32,
    pub current_entry: Option<String>,
    pub processed_bytes: u64,
    pub total_bytes: u64,
    pub elapsed_ms: u64,
    pub speed_bytes_per_second: u64,
    pub remaining_seconds: Option<u64>,
    pub remaining_state: RemainingState,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum CreateStatus {
    Completed,
    Cancelled,
    Failed,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateResult {
    pub output_path: String,
    pub added_count: u32,
    pub status: CreateStatus,
    pub error: Option<AppError>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PathInfo {
    pub path: String,
    pub name: String,
    pub is_dir: bool,
}

pub fn inspect_paths(paths: &[String]) -> Result<Vec<PathInfo>, AppError> {
    let mut result = Vec::with_capacity(paths.len());
    for raw in paths {
        let path = Path::new(raw);
        let metadata = fs::metadata(path).map_err(|_| AppError::io_error())?;
        let name = path
            .file_name()
            .map(|value| value.to_string_lossy().into_owned())
            .filter(|value| !value.is_empty())
            .unwrap_or_else(|| raw.clone());
        result.push(PathInfo {
            path: raw.clone(),
            name,
            is_dir: metadata.is_dir(),
        });
    }
    Ok(result)
}

struct PlannedEntry {
    fs_path: Option<PathBuf>,
    archive_name: String,
    is_dir: bool,
    size: u64,
}

fn collect_source(
    source: &Path,
    entries: &mut Vec<PlannedEntry>,
    visited: &mut HashSet<PathBuf>,
) -> Result<(), AppError> {
    let name = source
        .file_name()
        .map(|value| value.to_string_lossy().into_owned())
        .filter(|value| !value.is_empty())
        .ok_or_else(AppError::creation_failed)?;
    collect_entry(source, &name, entries, visited)
}

fn collect_entry(
    path: &Path,
    archive_name: &str,
    entries: &mut Vec<PlannedEntry>,
    visited: &mut HashSet<PathBuf>,
) -> Result<(), AppError> {
    let metadata = fs::metadata(path).map_err(|_| AppError::io_error())?;
    let archive_name = archive_name.replace('\\', "/");
    if metadata.is_dir() {
        let canonical = fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf());
        if !visited.insert(canonical) {
            return Ok(());
        }
        let dir_name = format!("{}/", archive_name.trim_end_matches('/'));
        entries.push(PlannedEntry {
            fs_path: None,
            archive_name: dir_name,
            is_dir: true,
            size: 0,
        });
        let mut children = Vec::new();
        for child in fs::read_dir(path).map_err(|_| AppError::io_error())? {
            children.push(child.map_err(|_| AppError::io_error())?);
        }
        children.sort_by_key(|child| child.file_name());
        for child in children {
            let child_name = child.file_name();
            let child_name = child_name.to_string_lossy();
            if child_name.is_empty() {
                continue;
            }
            let child_archive_name =
                format!("{}/{}", archive_name.trim_end_matches('/'), child_name);
            collect_entry(&child.path(), &child_archive_name, entries, visited)?;
        }
    } else {
        entries.push(PlannedEntry {
            fs_path: Some(path.to_path_buf()),
            archive_name,
            is_dir: false,
            size: metadata.len(),
        });
    }
    Ok(())
}

fn validated_split_size(value: Option<u64>) -> Result<Option<u64>, AppError> {
    match value {
        None => Ok(None),
        Some(size) if (MIN_SPLIT_BYTES..=MAX_SPLIT_BYTES).contains(&size) => Ok(Some(size)),
        Some(_) => Err(AppError::invalid_split_size()),
    }
}

fn split_base_name(path: &Path) -> String {
    let name = path
        .file_name()
        .map(|value| value.to_string_lossy().into_owned())
        .unwrap_or_default();
    let bytes = name.as_bytes();
    if bytes.len() >= 4 && bytes[bytes.len() - 4..].eq_ignore_ascii_case(b".zip") {
        name[..name.len() - 4].to_string()
    } else {
        path.file_stem()
            .map(|value| value.to_string_lossy().into_owned())
            .unwrap_or(name)
    }
}

fn split_piece_name(base: &str, number: usize) -> String {
    format!("{base}.z{number:02}")
}

fn is_split_volume_name(lower_name: &str, base_lower: &str) -> bool {
    let prefix = format!("{base_lower}.z");
    let Some(rest) = lower_name.strip_prefix(&prefix) else {
        return false;
    };
    !rest.is_empty() && rest.bytes().all(|byte| byte.is_ascii_digit())
}

fn output_parent(path: &Path) -> &Path {
    path.parent()
        .filter(|parent| !parent.as_os_str().is_empty())
        .unwrap_or_else(|| Path::new("."))
}

fn existing_output_conflicts(output: &Path) -> Vec<PathBuf> {
    let parent = output_parent(output);
    let base_lower = split_base_name(output).to_lowercase();
    let zip_name_lower = format!("{base_lower}.zip");
    let mut conflicts = Vec::new();
    if output.exists() {
        conflicts.push(output.to_path_buf());
    }
    if let Ok(entries) = fs::read_dir(parent) {
        for entry in entries.flatten() {
            let Some(name) = entry.file_name().to_str().map(str::to_string) else {
                continue;
            };
            let lower = name.to_lowercase();
            if lower != zip_name_lower && !is_split_volume_name(&lower, &base_lower) {
                continue;
            }
            let path = entry.path();
            if !conflicts.iter().any(|existing| existing == &path) {
                conflicts.push(path);
            }
        }
    }
    conflicts
}

fn output_name_taken(path: &Path) -> bool {
    !existing_output_conflicts(path).is_empty()
}

pub fn create_zip_with_conflict<F, C>(
    request: &CreateZipRequest,
    cancel: &AtomicBool,
    on_progress: F,
    on_conflict: C,
) -> Result<CreateResult, AppError>
where
    F: FnMut(CreateProgress),
    C: FnMut(ConflictPrompt) -> Result<ConflictResolution, AppError>,
{
    create_zip_with_conflict_and_journal(request, cancel, on_progress, on_conflict, None)
}

pub fn create_zip_with_conflict_and_journal<F, C>(
    request: &CreateZipRequest,
    cancel: &AtomicBool,
    on_progress: F,
    mut on_conflict: C,
    journal_file: Option<&Path>,
) -> Result<CreateResult, AppError>
where
    F: FnMut(CreateProgress),
    C: FnMut(ConflictPrompt) -> Result<ConflictResolution, AppError>,
{
    let split_size = validated_split_size(request.split_size_bytes)?;
    let started = Instant::now();
    let mut clock = ProgressClock::new();
    let original_output = PathBuf::from(&request.output_path);
    if original_output
        .file_name()
        .and_then(|name| name.to_str())
        .is_none()
    {
        return Err(AppError::save_failed());
    }
    if original_output.exists() && original_output.is_dir() {
        return Err(AppError::output_conflict());
    }

    let mut entries = Vec::new();
    let mut visited = HashSet::new();
    for source in &request.sources {
        if source.is_empty() {
            continue;
        }
        collect_source(Path::new(source), &mut entries, &mut visited)?;
    }
    if entries.is_empty() {
        return Err(AppError::creation_failed());
    }

    let password = request
        .password
        .as_deref()
        .filter(|value| !value.is_empty())
        .map(|value| value.as_bytes().to_vec());

    let mut final_output = original_output.clone();
    let mut overwriting = false;
    let existing_conflicts = existing_output_conflicts(&original_output);
    if existing_conflicts.iter().any(|path| path.is_dir()) {
        return Err(AppError::output_conflict());
    }
    if !existing_conflicts.is_empty() {
        let prompt = ConflictPrompt {
            job_id: request.job_id.clone(),
            conflicts: vec![final_output.to_string_lossy().into_owned()],
        };
        clock.pause(started.elapsed());
        let resolution_result = on_conflict(prompt);
        clock.resume(started.elapsed());
        let resolution = resolution_result?;
        if cancel.load(Ordering::SeqCst) || resolution.action == ConflictAction::Skip {
            return Ok(result_for(
                &original_output,
                0,
                CreateStatus::Cancelled,
                None,
            ));
        }
        overwriting = resolution.action == ConflictAction::Overwrite;
        final_output =
            apply_conflict_action(&original_output, resolution.action, output_name_taken)
                .unwrap_or_else(|| original_output.clone());
        let rename_conflicts = existing_output_conflicts(&final_output);
        if final_output.exists() && final_output.is_dir()
            || rename_conflicts.iter().any(|path| path.is_dir())
        {
            return Err(AppError::output_conflict());
        }
    }

    let parent = final_output
        .parent()
        .filter(|path| !path.as_os_str().is_empty())
        .unwrap_or_else(|| Path::new("."));
    fs::create_dir_all(parent).map_err(|_| AppError::save_failed())?;
    let file_name = final_output
        .file_name()
        .map(|value| value.to_string_lossy().into_owned())
        .ok_or_else(AppError::save_failed)?;
    let temp_path = parent.join(format!(".{}.{}.partial", file_name, request.job_id));
    let journal = journal_file.map(|journal_file| {
        let spool_paths: Vec<PathBuf> = (0..entries.len())
            .map(|index| spool_path(&temp_path, index))
            .collect();
        CreateJournal::start(
            journal_file,
            &request.job_id,
            std::slice::from_ref(&temp_path),
            &spool_paths,
        )
    });

    let result = (|| -> Result<CreateResult, AppError> {
        let total = entries.iter().filter(|entry| !entry.is_dir).count() as u32;
        let total_bytes = entries
            .iter()
            .filter(|entry| !entry.is_dir)
            .map(|entry| entry.size)
            .fold(0u64, u64::saturating_add);
        let processed = AtomicU64::new(0);
        let mut progress = ProgressReporter {
            job_id: request.job_id.clone(),
            total,
            completed: 0,
            processed: &processed,
            started,
            current_entry: None,
            sampler: ProgressSampler::with_clock(total_bytes, clock),
            on_progress,
        };
        progress.emit(None, true);

        let outcome = write_archive(WriteContext {
            temp_path: &temp_path,
            entries: &entries,
            password: password.as_deref(),
            split_size,
            cancel,
            processed: &processed,
            progress: &mut progress,
            journal: journal.as_ref(),
        });
        drop(progress);

        match outcome {
            WriteOutcome::Completed { volumes } => {
                finalize_volumes(
                    volumes,
                    &final_output,
                    overwriting,
                    parent,
                    journal.as_ref(),
                )?;
                Ok(result_for(
                    &final_output,
                    total,
                    CreateStatus::Completed,
                    None,
                ))
            }
            WriteOutcome::Cancelled => {
                let _ = fs::remove_file(&temp_path);
                Ok(result_for(&final_output, 0, CreateStatus::Cancelled, None))
            }
            WriteOutcome::Failed(error) => {
                let _ = fs::remove_file(&temp_path);
                Ok(result_for(
                    &final_output,
                    0,
                    CreateStatus::Failed,
                    Some(error),
                ))
            }
        }
    })();
    if let Some(journal) = &journal {
        journal.finish();
    }
    result
}

fn backup_path(target: &Path, index: usize) -> PathBuf {
    let parent = target.parent().unwrap_or_else(|| Path::new("."));
    let name = target
        .file_name()
        .and_then(|value| value.to_str())
        .unwrap_or("archive");
    for attempt in 0usize.. {
        let candidate = parent.join(format!(".{name}.{index}.{attempt}.backup.partial"));
        if !candidate.exists() {
            return candidate;
        }
    }
    unreachable!()
}

fn remove_temp_files(targets: &[(PathBuf, PathBuf)]) {
    for (temp, _) in targets {
        let _ = fs::remove_file(temp);
    }
}

fn restore_backups(backups: &[(PathBuf, PathBuf)]) {
    for (backup, final_path) in backups.iter().rev() {
        let _ = fs::remove_file(final_path);
        if fs::rename(backup, final_path).is_ok() {
            let _ = mark_visible(final_path);
        }
    }
}

fn rollback_finalization(
    targets: &[(PathBuf, PathBuf)],
    placed: usize,
    backups: &[(PathBuf, PathBuf)],
) {
    for (_, final_path) in targets.iter().take(placed) {
        let _ = fs::remove_file(final_path);
    }
    for (temp, _) in targets.iter().skip(placed) {
        let _ = fs::remove_file(temp);
    }
    restore_backups(backups);
}

fn finalize_volumes(
    volumes: Vec<PathBuf>,
    final_output: &Path,
    overwriting: bool,
    parent: &Path,
    journal: Option<&CreateJournal>,
) -> Result<(), AppError> {
    let base = split_base_name(final_output);
    let z_count = volumes.len().saturating_sub(1);
    let mut targets: Vec<(PathBuf, PathBuf)> = Vec::with_capacity(volumes.len());
    for (index, temp) in volumes.into_iter().enumerate() {
        let final_path = if index < z_count {
            parent.join(split_piece_name(&base, index + 1))
        } else {
            final_output.to_path_buf()
        };
        targets.push((temp, final_path));
    }

    if targets
        .iter()
        .any(|(_, final_path)| final_path.exists() && final_path.is_dir())
    {
        remove_temp_files(&targets);
        return Err(AppError::output_conflict());
    }

    // 기존 최종 파일은 백업으로 옮기기 전부터 숨김+시스템으로 두어 이동 중에도 탐색기에 보이지 않게 한다.
    let mut backups: Vec<(PathBuf, PathBuf)> = Vec::new();
    for (index, (_, final_path)) in targets.iter().enumerate() {
        if !final_path.exists() {
            continue;
        }
        let backup = backup_path(final_path, index);
        if let Some(journal) = journal {
            journal.add_backup(&backup, final_path);
        }
        if mark_hidden_system(final_path).is_err() {
            rollback_finalization(&targets, 0, &backups);
            return Err(AppError::save_failed());
        }
        if fs::rename(final_path, &backup).is_err() {
            let _ = mark_visible(final_path);
            rollback_finalization(&targets, 0, &backups);
            return Err(AppError::save_failed());
        }
        backups.push((backup, final_path.clone()));
    }

    // 최종 위치로 옮긴 뒤에만 숨김+시스템을 지운다. 옮기는 동안에는 계속 숨김+시스템이다.
    for (index, (temp, final_path)) in targets.iter().enumerate() {
        if fs::rename(temp, final_path).is_err() {
            rollback_finalization(&targets, index, &backups);
            return Err(AppError::save_failed());
        }
        if mark_visible(final_path).is_err() {
            rollback_finalization(&targets, index + 1, &backups);
            return Err(AppError::save_failed());
        }
    }
    for (backup, _) in &backups {
        let _ = fs::remove_file(backup);
    }

    if overwriting {
        let new_names: HashSet<String> = targets
            .iter()
            .filter_map(|(_, path)| {
                path.file_name()
                    .and_then(|name| name.to_str())
                    .map(str::to_lowercase)
            })
            .collect();
        let base_lower = base.to_lowercase();
        if let Ok(entries) = fs::read_dir(parent) {
            for entry in entries.flatten() {
                let Some(name) = entry.file_name().to_str().map(str::to_string) else {
                    continue;
                };
                let lower = name.to_lowercase();
                if is_split_volume_name(&lower, &base_lower) && !new_names.contains(&lower) {
                    let _ = fs::remove_file(entry.path());
                }
            }
        }
    }
    Ok(())
}

fn result_for(
    output_path: &Path,
    added_count: u32,
    status: CreateStatus,
    error: Option<AppError>,
) -> CreateResult {
    CreateResult {
        output_path: output_path.to_string_lossy().into_owned(),
        added_count,
        status,
        error,
    }
}

struct ProgressReporter<'a, F> {
    job_id: String,
    total: u32,
    completed: u32,
    processed: &'a AtomicU64,
    started: Instant,
    current_entry: Option<String>,
    sampler: ProgressSampler,
    on_progress: F,
}

impl<F: FnMut(CreateProgress)> ProgressReporter<'_, F> {
    fn emit(&mut self, current_entry: Option<String>, force: bool) {
        let processed = self.processed.load(Ordering::SeqCst);
        let Some(metrics) = self
            .sampler
            .emit_if_due(processed, self.started.elapsed(), force)
        else {
            return;
        };
        (self.on_progress)(CreateProgress {
            job_id: self.job_id.clone(),
            completed: self.completed,
            total: self.total,
            current_entry,
            processed_bytes: metrics.processed_bytes,
            total_bytes: metrics.total_bytes,
            elapsed_ms: metrics.elapsed_ms,
            speed_bytes_per_second: metrics.speed_bytes_per_second,
            remaining_seconds: metrics.remaining_seconds,
            remaining_state: metrics.remaining_state,
        });
    }

    fn emit_current(&mut self, force: bool) {
        let current = self.current_entry.clone();
        self.emit(current, force);
    }

    fn tick(&mut self) {
        self.emit_current(false);
    }

    fn show_current_entry(&mut self, entry_name: String) {
        self.current_entry = Some(entry_name);
        self.emit_current(true);
    }

    fn complete_entry(&mut self, entry_name: String) {
        self.completed += 1;
        self.current_entry = Some(entry_name);
        self.emit_current(true);
    }
}

enum WriteOutcome {
    Completed { volumes: Vec<PathBuf> },
    Cancelled,
    Failed(AppError),
}

fn spool_path(temp_path: &Path, index: usize) -> PathBuf {
    let mut name = temp_path.as_os_str().to_os_string();
    name.push(format!(".{index}.partial"));
    PathBuf::from(name)
}

#[cfg(target_os = "windows")]
const FILE_ATTRIBUTE_HIDDEN: u32 = 0x2;
#[cfg(target_os = "windows")]
const FILE_ATTRIBUTE_SYSTEM: u32 = 0x4;
#[cfg(target_os = "windows")]
const FILE_ATTRIBUTE_NORMAL: u32 = 0x80;
#[cfg(target_os = "windows")]
const FILE_ATTRIBUTE_TEMP: u32 = FILE_ATTRIBUTE_HIDDEN | FILE_ATTRIBUTE_SYSTEM;
#[cfg(target_os = "windows")]
const INVALID_FILE_ATTRIBUTES: u32 = u32::MAX;

#[cfg(target_os = "windows")]
fn update_temp_attributes(path: &Path, hidden_and_system: bool) -> io::Result<()> {
    use std::os::windows::ffi::OsStrExt;

    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn GetFileAttributesW(file_name: *const u16) -> u32;
        fn SetFileAttributesW(file_name: *const u16, attributes: u32) -> i32;
    }

    let wide_path: Vec<u16> = path
        .as_os_str()
        .encode_wide()
        .chain(std::iter::once(0))
        .collect();
    let current = unsafe { GetFileAttributesW(wide_path.as_ptr()) };
    if current == INVALID_FILE_ATTRIBUTES {
        return Err(io::Error::last_os_error());
    }
    let mut updated = if hidden_and_system {
        (current | FILE_ATTRIBUTE_TEMP) & !FILE_ATTRIBUTE_NORMAL
    } else {
        current & !FILE_ATTRIBUTE_TEMP
    };
    if updated == 0 {
        updated = FILE_ATTRIBUTE_NORMAL;
    }
    if unsafe { SetFileAttributesW(wide_path.as_ptr(), updated) } == 0 {
        return Err(io::Error::last_os_error());
    }
    Ok(())
}

/// 출력 폴더에 만드는 임시 파일은 Windows 탐색기의 "숨긴 항목 표시"에서도 보이지 않도록 숨김+시스템 속성으로 만든다.
#[cfg(target_os = "windows")]
fn create_hidden_file(path: &Path) -> io::Result<File> {
    use std::os::windows::fs::OpenOptionsExt;

    let file = fs::OpenOptions::new()
        .write(true)
        .create(true)
        .truncate(true)
        .attributes(FILE_ATTRIBUTE_TEMP)
        .open(path)?;
    // 새 파일은 생성 순간부터 숨김+시스템으로 두고, 이전 실행에서 남은 파일처럼 이미 있던 파일도 속성을 보장한다.
    if let Err(error) = update_temp_attributes(path, true) {
        drop(file);
        let _ = fs::remove_file(path);
        return Err(error);
    }
    Ok(file)
}

#[cfg(not(target_os = "windows"))]
fn create_hidden_file(path: &Path) -> io::Result<File> {
    File::create(path)
}

fn mark_hidden_system(path: &Path) -> io::Result<()> {
    #[cfg(target_os = "windows")]
    {
        update_temp_attributes(path, true)
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = path;
        Ok(())
    }
}

pub(crate) fn mark_visible(path: &Path) -> io::Result<()> {
    #[cfg(target_os = "windows")]
    {
        update_temp_attributes(path, false)
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = path;
        Ok(())
    }
}

fn temp_volume_path(temp_path: &Path, index: usize) -> PathBuf {
    if index == 0 {
        return temp_path.to_path_buf();
    }
    let parent = temp_path.parent().unwrap_or_else(|| Path::new(""));
    let name = temp_path
        .file_name()
        .and_then(|value| value.to_str())
        .unwrap_or("archive");
    let base = name.strip_suffix(".partial").unwrap_or(name);
    parent.join(format!("{base}.v{index}.partial"))
}

struct VolumeWriter {
    temp_path: PathBuf,
    split_limit: Option<u64>,
    current: Option<BufWriter<File>>,
    current_len: u64,
    next_index: usize,
    paths: Vec<PathBuf>,
    journal: Option<CreateJournal>,
}

impl VolumeWriter {
    fn new(
        temp_path: PathBuf,
        split_limit: Option<u64>,
        journal: Option<CreateJournal>,
    ) -> io::Result<Self> {
        let mut writer = Self {
            temp_path,
            split_limit,
            current: None,
            current_len: 0,
            next_index: 0,
            paths: Vec::new(),
            journal,
        };
        writer.open_next()?;
        Ok(writer)
    }

    fn open_next(&mut self) -> io::Result<()> {
        let path = temp_volume_path(&self.temp_path, self.next_index);
        if let Some(journal) = &self.journal {
            journal.add_temp_path(&path);
        }
        let file = create_hidden_file(&path)?;
        self.paths.push(path);
        self.current = Some(BufWriter::with_capacity(CHUNK_SIZE, file));
        self.current_len = 0;
        self.next_index += 1;
        Ok(())
    }

    fn close_current(&mut self) -> io::Result<()> {
        if let Some(mut file) = self.current.take() {
            file.flush()?;
        }
        Ok(())
    }

    fn finish(mut self) -> io::Result<Vec<PathBuf>> {
        self.close_current()?;
        Ok(std::mem::take(&mut self.paths))
    }
}

impl Write for VolumeWriter {
    fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
        if buf.is_empty() {
            return Ok(0);
        }
        if self.current.is_none() {
            self.open_next()?;
        }
        let take = match self.split_limit {
            Some(limit) => {
                if self.current_len >= limit {
                    self.close_current()?;
                    self.open_next()?;
                }
                let room = limit - self.current_len;
                (buf.len() as u64).min(room) as usize
            }
            None => buf.len(),
        };
        let file = self
            .current
            .as_mut()
            .ok_or_else(|| io::Error::other("missing volume"))?;
        file.write_all(&buf[..take])?;
        self.current_len += take as u64;
        Ok(take)
    }

    fn flush(&mut self) -> io::Result<()> {
        match self.current.as_mut() {
            Some(file) => file.flush(),
            None => Ok(()),
        }
    }
}

impl Drop for VolumeWriter {
    fn drop(&mut self) {
        self.current = None;
        for path in &self.paths {
            let _ = fs::remove_file(path);
        }
    }
}

struct WorkerScratch {
    buffer: Vec<u8>,
}

struct CompressedEntry {
    crc: u32,
    uncompressed_size: u32,
    payload: Spool,
}

enum PreparedEntry {
    Directory,
    File(CompressedEntry),
}

fn compress_entry(
    scratch: &mut WorkerScratch,
    entry: &PlannedEntry,
    spool_path: PathBuf,
    cancel: &AtomicBool,
    stop: &AtomicBool,
    processed: &AtomicU64,
) -> Result<Option<PreparedEntry>, AppError> {
    if entry.is_dir {
        return Ok(Some(PreparedEntry::Directory));
    }
    let path = entry.fs_path.as_deref().ok_or_else(AppError::io_error)?;
    let mut reader = File::open(path).map_err(|_| AppError::io_error())?;
    let sink = SpoolSink::new(spool_path);
    let mut encoder = DeflateEncoder::new(sink, Compression::new(ZIP_COMPRESSION_LEVEL));
    let mut hasher = crc32fast::Hasher::new();
    let mut total = 0u64;
    loop {
        if cancel.load(Ordering::SeqCst) || stop.load(Ordering::SeqCst) {
            return Ok(None);
        }
        let read = match reader.read(&mut scratch.buffer) {
            Ok(0) => break,
            Ok(read) => read,
            Err(_) => return Err(AppError::io_error()),
        };
        processed.fetch_add(read as u64, Ordering::SeqCst);
        let chunk = &scratch.buffer[..read];
        hasher.update(chunk);
        encoder
            .write_all(chunk)
            .map_err(|_| AppError::creation_failed())?;
        total += read as u64;
    }
    let sink = encoder.finish().map_err(|_| AppError::creation_failed())?;
    let payload = sink.finish().map_err(|_| AppError::creation_failed())?;
    let uncompressed_size = u32::try_from(total).map_err(|_| AppError::creation_failed())?;
    Ok(Some(PreparedEntry::File(CompressedEntry {
        crc: hasher.finalize(),
        uncompressed_size,
        payload,
    })))
}

fn block_count(size: u64) -> usize {
    size.div_ceil(COMPRESSION_BLOCK_SIZE) as usize
}

struct CompressionBlockJob {
    entry_index: usize,
    block_index: usize,
    offset: u64,
    len: u64,
}

enum WorkJob {
    Entry { entry_index: usize },
    Block(CompressionBlockJob),
}

struct BlockResult {
    entry_index: usize,
    block_index: usize,
    payload: Vec<u8>,
    hasher: crc32fast::Hasher,
    uncompressed_len: u64,
}

enum WorkResult {
    Entry {
        entry_index: usize,
        prepared: PreparedEntry,
    },
    Block(BlockResult),
}

const COMPRESS_OUTPUT_SPARE: usize = 256 * 1024;

fn compress_input(
    compressor: &mut Compress,
    input: &[u8],
    out: &mut Vec<u8>,
) -> Result<(), AppError> {
    let mut consumed = 0usize;
    while consumed < input.len() {
        if out.capacity() - out.len() < CHUNK_SIZE {
            out.reserve(CHUNK_SIZE);
        }
        let before_in = compressor.total_in();
        let before_out = compressor.total_out();
        compressor
            .compress_vec(&input[consumed..], out, FlushCompress::None)
            .map_err(|_| AppError::creation_failed())?;
        let advanced_in = (compressor.total_in() - before_in) as usize;
        let advanced_out = compressor.total_out() - before_out;
        consumed += advanced_in;
        if advanced_in == 0 && advanced_out == 0 {
            return Err(AppError::creation_failed());
        }
    }
    Ok(())
}

/// 블록 끝에서 현재 Deflate 블록을 비최종 상태로 닫고 바이트 경계에 맞춘다.
fn sync_flush_block(compressor: &mut Compress, out: &mut Vec<u8>) -> Result<(), AppError> {
    loop {
        if out.capacity() - out.len() < COMPRESS_OUTPUT_SPARE {
            out.reserve(COMPRESS_OUTPUT_SPARE);
        }
        let spare = out.capacity() - out.len();
        let before_out = compressor.total_out();
        compressor
            .compress_vec(&[], out, FlushCompress::Sync)
            .map_err(|_| AppError::creation_failed())?;
        let produced = (compressor.total_out() - before_out) as usize;
        if produced < spare {
            return Ok(());
        }
    }
}

/// 스트림 마지막에 붙일 빈 최종 Deflate 블록.
fn final_empty_block() -> Result<Vec<u8>, AppError> {
    let mut compressor = Compress::new(Compression::new(ZIP_COMPRESSION_LEVEL), false);
    let mut out = Vec::with_capacity(16);
    let mut reserve = 16usize;
    loop {
        out.reserve(reserve);
        let before_out = compressor.total_out();
        let status = compressor
            .compress_vec(&[], &mut out, FlushCompress::Finish)
            .map_err(|_| AppError::creation_failed())?;
        if status == Status::StreamEnd {
            return Ok(out);
        }
        if compressor.total_out() == before_out {
            reserve = reserve.saturating_mul(2);
            if reserve > CHUNK_SIZE {
                return Err(AppError::creation_failed());
            }
        }
    }
}

fn compress_block(
    scratch: &mut WorkerScratch,
    entry: &PlannedEntry,
    block: &CompressionBlockJob,
    cancel: &AtomicBool,
    stop: &AtomicBool,
    processed: &AtomicU64,
) -> Result<Option<BlockResult>, AppError> {
    let path = entry.fs_path.as_deref().ok_or_else(AppError::io_error)?;
    let mut reader = File::open(path).map_err(|_| AppError::io_error())?;
    reader
        .seek(SeekFrom::Start(block.offset))
        .map_err(|_| AppError::io_error())?;
    let mut compressor = Compress::new(Compression::new(ZIP_COMPRESSION_LEVEL), false);
    let mut out =
        Vec::with_capacity(block.len as usize + (block.len as usize / 16) + COMPRESS_OUTPUT_SPARE);
    let mut hasher = crc32fast::Hasher::new();
    let mut remaining = block.len;
    while remaining > 0 {
        if cancel.load(Ordering::SeqCst) || stop.load(Ordering::SeqCst) {
            return Ok(None);
        }
        let want = remaining.min(CHUNK_SIZE as u64) as usize;
        let mut filled = 0usize;
        while filled < want {
            match reader.read(&mut scratch.buffer[filled..want]) {
                Ok(0) => return Err(AppError::io_error()),
                Ok(read) => filled += read,
                Err(_) => return Err(AppError::io_error()),
            }
        }
        processed.fetch_add(want as u64, Ordering::SeqCst);
        hasher.update(&scratch.buffer[..want]);
        compress_input(&mut compressor, &scratch.buffer[..want], &mut out)?;
        remaining -= want as u64;
    }
    sync_flush_block(&mut compressor, &mut out)?;
    Ok(Some(BlockResult {
        entry_index: block.entry_index,
        block_index: block.block_index,
        payload: out,
        hasher,
        uncompressed_len: block.len,
    }))
}

struct LargeEntrySpool {
    entry_index: usize,
    next_block: usize,
    sink: SpoolSink,
    hasher: crc32fast::Hasher,
    total_uncompressed: u64,
}

impl LargeEntrySpool {
    fn new(entry_index: usize, path: PathBuf) -> io::Result<Self> {
        Ok(Self {
            entry_index,
            next_block: 0,
            sink: SpoolSink::file(path)?,
            hasher: crc32fast::Hasher::new(),
            total_uncompressed: 0,
        })
    }

    fn push_block(&mut self, block: BlockResult, total_blocks: usize) -> Result<bool, AppError> {
        if block.block_index != self.next_block {
            return Err(AppError::creation_failed());
        }
        self.sink
            .write_all(&block.payload)
            .map_err(|_| AppError::creation_failed())?;
        self.hasher.combine(&block.hasher);
        self.total_uncompressed = self
            .total_uncompressed
            .saturating_add(block.uncompressed_len);
        self.next_block += 1;
        Ok(self.next_block >= total_blocks)
    }

    fn finish(mut self) -> Result<PreparedEntry, AppError> {
        let crc = self.hasher.finalize();
        let uncompressed_size =
            u32::try_from(self.total_uncompressed).map_err(|_| AppError::creation_failed())?;
        let final_block = final_empty_block()?;
        self.sink
            .write_all(&final_block)
            .map_err(|_| AppError::creation_failed())?;
        let payload = self
            .sink
            .finish()
            .map_err(|_| AppError::creation_failed())?;
        Ok(PreparedEntry::File(CompressedEntry {
            crc,
            uncompressed_size,
            payload,
        }))
    }
}

struct CreateZipObserver<'r, 'p, 'c, F> {
    progress: &'r mut ProgressReporter<'p, F>,
    entries: &'r [PlannedEntry],
    zip: &'r mut ZipBuilder<VolumeWriter>,
    cancel: &'c AtomicBool,
    spool_base: PathBuf,
    large: Option<LargeEntrySpool>,
}

impl<F: FnMut(CreateProgress)> WorkerObserver<WorkResult> for CreateZipObserver<'_, '_, '_, F> {
    fn on_result(&mut self, _index: usize, result: WorkResult) -> Result<WorkerAction, AppError> {
        if self.cancel.load(Ordering::SeqCst) {
            return Ok(WorkerAction::Stop);
        }
        match result {
            WorkResult::Entry {
                entry_index,
                prepared,
            } => self.commit_entry(entry_index, prepared)?,
            WorkResult::Block(block) => self.handle_block(block)?,
        }
        Ok(WorkerAction::Continue)
    }

    fn on_tick(&mut self) -> Result<(), AppError> {
        self.progress.tick();
        Ok(())
    }
}

impl<F: FnMut(CreateProgress)> CreateZipObserver<'_, '_, '_, F> {
    fn commit_entry(
        &mut self,
        entry_index: usize,
        prepared: PreparedEntry,
    ) -> Result<(), AppError> {
        let entry = self
            .entries
            .get(entry_index)
            .ok_or_else(AppError::creation_failed)?;
        let archive_name = entry.archive_name.clone();
        let is_dir = entry.is_dir;
        self.zip
            .add_prepared_entry(&archive_name, prepared)
            .map_err(|_| AppError::creation_failed())?;
        if !is_dir {
            self.progress.complete_entry(archive_name);
        }
        Ok(())
    }

    fn handle_block(&mut self, block: BlockResult) -> Result<(), AppError> {
        let entry_index = block.entry_index;
        let (entry_name, entry_size) = {
            let entry = self
                .entries
                .get(entry_index)
                .ok_or_else(AppError::creation_failed)?;
            (entry.archive_name.clone(), entry.size)
        };
        let total_blocks = block_count(entry_size);
        let needs_new_spool = match &self.large {
            Some(state) => state.entry_index != entry_index,
            None => true,
        };
        if needs_new_spool {
            if self.large.is_some() {
                return Err(AppError::creation_failed());
            }
            let path = spool_path(&self.spool_base, entry_index);
            let state =
                LargeEntrySpool::new(entry_index, path).map_err(|_| AppError::creation_failed())?;
            self.large = Some(state);
            self.progress.show_current_entry(entry_name);
        }
        let state = self.large.as_mut().ok_or_else(AppError::creation_failed)?;
        if !state.push_block(block, total_blocks)? {
            return Ok(());
        }
        let state = self.large.take().ok_or_else(AppError::creation_failed)?;
        let prepared = state.finish()?;
        self.commit_entry(entry_index, prepared)
    }
}

struct WriteContext<'a, 'p, F> {
    temp_path: &'a Path,
    entries: &'a [PlannedEntry],
    password: Option<&'a [u8]>,
    split_size: Option<u64>,
    cancel: &'a AtomicBool,
    processed: &'a AtomicU64,
    progress: &'a mut ProgressReporter<'p, F>,
    journal: Option<&'a CreateJournal>,
}

fn write_archive<F: FnMut(CreateProgress)>(context: WriteContext<'_, '_, F>) -> WriteOutcome {
    let WriteContext {
        temp_path,
        entries,
        password,
        split_size,
        cancel,
        processed,
        progress,
        journal,
    } = context;
    let writer = match VolumeWriter::new(temp_path.to_path_buf(), split_size, journal.cloned()) {
        Ok(writer) => writer,
        Err(_) => return WriteOutcome::Failed(AppError::save_failed()),
    };
    let mut zip = ZipBuilder::new(writer, password, split_size);
    let max_in_flight = workers::worker_count();
    let spool_base = temp_path.to_path_buf();
    let mut jobs = Vec::new();
    for (entry_index, entry) in entries.iter().enumerate() {
        if !entry.is_dir && entry.size >= LARGE_FILE_THRESHOLD {
            for block_index in 0..block_count(entry.size) {
                let offset = block_index as u64 * COMPRESSION_BLOCK_SIZE;
                let len = (entry.size - offset).min(COMPRESSION_BLOCK_SIZE);
                jobs.push(WorkJob::Block(CompressionBlockJob {
                    entry_index,
                    block_index,
                    offset,
                    len,
                }));
            }
        } else {
            jobs.push(WorkJob::Entry { entry_index });
        }
    }
    let outcome = {
        let mut observer = CreateZipObserver {
            progress,
            entries,
            zip: &mut zip,
            cancel,
            spool_base: spool_base.clone(),
            large: None,
        };
        workers::run_ordered_with_observer(
            &jobs,
            cancel,
            max_in_flight,
            || WorkerScratch {
                buffer: vec![0u8; CHUNK_SIZE],
            },
            |scratch, _index, job, stop| match job {
                WorkJob::Entry { entry_index } => compress_entry(
                    scratch,
                    &entries[*entry_index],
                    spool_path(&spool_base, *entry_index),
                    cancel,
                    stop,
                    processed,
                )
                .map(|prepared| {
                    prepared.map(|prepared| WorkResult::Entry {
                        entry_index: *entry_index,
                        prepared,
                    })
                }),
                WorkJob::Block(block) => compress_block(
                    scratch,
                    &entries[block.entry_index],
                    block,
                    cancel,
                    stop,
                    processed,
                )
                .map(|result| result.map(WorkResult::Block)),
            },
            &mut observer,
        )
    };
    match outcome {
        Ok(RunStatus::Completed) => {
            if cancel.load(Ordering::SeqCst) {
                return WriteOutcome::Cancelled;
            }
            match zip.finish().and_then(|writer| writer.finish()) {
                Ok(volumes) => WriteOutcome::Completed { volumes },
                Err(_) => WriteOutcome::Failed(AppError::save_failed()),
            }
        }
        Ok(RunStatus::Cancelled) => WriteOutcome::Cancelled,
        Err(error) => WriteOutcome::Failed(error),
    }
}

const SPOOL_MEMORY_LIMIT: usize = 1024 * 1024;

/// 압축한 항목 데이터를 메모리에 두다가 한도를 넘으면 임시 파일로 흘려 보낸다.
/// 동시에 작업 중인 항목 수를 제한하므로 메모리 사용도 작업자 수만큼으로 묶인다.
enum Spool {
    Memory(Vec<u8>),
    File { path: PathBuf, len: u64 },
}

impl Spool {
    fn len(&self) -> u64 {
        match self {
            Spool::Memory(bytes) => bytes.len() as u64,
            Spool::File { len, .. } => *len,
        }
    }

    fn read_chunks<F>(&self, mut on_chunk: F) -> io::Result<()>
    where
        F: FnMut(&[u8]) -> io::Result<()>,
    {
        match self {
            Spool::Memory(bytes) => {
                for chunk in bytes.chunks(CHUNK_SIZE) {
                    on_chunk(chunk)?;
                }
                Ok(())
            }
            Spool::File { path, len } => {
                let mut reader = BufReader::new(File::open(path)?);
                let mut remaining = *len;
                let mut buffer = vec![0u8; CHUNK_SIZE];
                while remaining > 0 {
                    let want = remaining.min(CHUNK_SIZE as u64) as usize;
                    let read = reader.read(&mut buffer[..want])?;
                    if read == 0 {
                        return Err(io::Error::new(
                            io::ErrorKind::UnexpectedEof,
                            "spool ended early",
                        ));
                    }
                    on_chunk(&buffer[..read])?;
                    remaining -= read as u64;
                }
                Ok(())
            }
        }
    }
}

impl Drop for Spool {
    fn drop(&mut self) {
        if let Spool::File { path, .. } = self {
            let _ = fs::remove_file(path);
        }
    }
}

struct SpoolSink {
    memory: Vec<u8>,
    file: Option<BufWriter<File>>,
    path: Option<PathBuf>,
    len: u64,
}

impl SpoolSink {
    fn new(path: PathBuf) -> Self {
        Self {
            memory: Vec::new(),
            file: None,
            path: Some(path),
            len: 0,
        }
    }

    /// 큰 파일 항목처럼 블록 결과를 바로 항목 spool 파일 하나에 순서대로 쓰는 경우.
    fn file(path: PathBuf) -> io::Result<Self> {
        let file = create_hidden_file(&path)?;
        Ok(Self {
            memory: Vec::new(),
            file: Some(BufWriter::new(file)),
            path: Some(path),
            len: 0,
        })
    }

    fn finish(mut self) -> io::Result<Spool> {
        if let Some(mut file) = self.file.take() {
            let flushed = file.flush();
            drop(file);
            flushed?;
            let path = self
                .path
                .take()
                .ok_or_else(|| io::Error::other("missing spool path"))?;
            Ok(Spool::File {
                path,
                len: self.len,
            })
        } else {
            self.path = None;
            Ok(Spool::Memory(std::mem::take(&mut self.memory)))
        }
    }
}

impl Write for SpoolSink {
    fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
        if buf.is_empty() {
            return Ok(0);
        }
        if self.file.is_none() && self.memory.len().saturating_add(buf.len()) <= SPOOL_MEMORY_LIMIT
        {
            self.memory.extend_from_slice(buf);
            self.len += buf.len() as u64;
            return Ok(buf.len());
        }
        if self.file.is_none() {
            let path = self
                .path
                .as_ref()
                .ok_or_else(|| io::Error::other("missing spool path"))?;
            let file = create_hidden_file(path)?;
            let mut file = BufWriter::new(file);
            if !self.memory.is_empty() {
                file.write_all(&self.memory)?;
            }
            self.memory = Vec::new();
            self.file = Some(file);
        }
        let file = self.file.as_mut().expect("spool file was opened above");
        file.write_all(buf)?;
        self.len += buf.len() as u64;
        Ok(buf.len())
    }

    fn flush(&mut self) -> io::Result<()> {
        match self.file.as_mut() {
            Some(file) => file.flush(),
            None => Ok(()),
        }
    }
}

impl Drop for SpoolSink {
    fn drop(&mut self) {
        let _ = self.file.take();
        if let Some(path) = self.path.take() {
            let _ = fs::remove_file(path);
        }
    }
}

fn crc_table() -> &'static [u32; 256] {
    static TABLE: OnceLock<[u32; 256]> = OnceLock::new();
    TABLE.get_or_init(|| {
        let mut table = [0u32; 256];
        for (index, slot) in table.iter_mut().enumerate() {
            let mut crc = index as u32;
            for _ in 0..8 {
                if crc & 1 != 0 {
                    crc = (crc >> 1) ^ 0xedb8_8320;
                } else {
                    crc >>= 1;
                }
            }
            *slot = crc;
        }
        table
    })
}

/// ZipCrypto 키 상태를 바이트마다 갱신하는 CRC32. 파일 체크섬에는 빠른 구현을 쓴다.
fn crc32_update(crc: u32, byte: u8) -> u32 {
    (crc >> 8) ^ crc_table()[((crc ^ byte as u32) & 0xff) as usize]
}

/// PKZIP 2.0 이후의 전통적인 ZipCrypto 키 상태. 파일마다 비밀번호에서 새로 만든다.
struct ZipCryptoKeys {
    key_0: Wrapping<u32>,
    key_1: Wrapping<u32>,
    key_2: Wrapping<u32>,
}

impl ZipCryptoKeys {
    fn derive(password: &[u8]) -> Self {
        let mut keys = Self {
            key_0: Wrapping(0x1234_5678),
            key_1: Wrapping(0x2345_6789),
            key_2: Wrapping(0x3456_7890),
        };
        for &byte in password {
            keys.update(byte);
        }
        keys
    }

    fn update(&mut self, byte: u8) {
        self.key_0 = Wrapping(crc32_update(self.key_0.0, byte));
        self.key_1 =
            (self.key_1 + (self.key_0 & Wrapping(0xff))) * Wrapping(0x0808_8405) + Wrapping(1);
        self.key_2 = Wrapping(crc32_update(self.key_2.0, (self.key_1 >> 24).0 as u8));
    }

    fn stream_byte(&mut self) -> u8 {
        let base = Wrapping((self.key_2.0 & 0xffff) as u16 | 2);
        ((base * (base ^ Wrapping(1))) >> 8).0 as u8
    }

    fn encrypt_byte(&mut self, plain: u8) -> u8 {
        let cipher = self.stream_byte() ^ plain;
        self.update(plain);
        cipher
    }

    fn encrypt_slice(&mut self, data: &mut [u8]) {
        for byte in data {
            *byte = self.encrypt_byte(*byte);
        }
    }
}

const FLAG_ENCRYPTED: u16 = 0x0001;
const FLAG_UTF8: u16 = 0x0800;
const DOS_DATE_1980: u16 = 0x0021;

struct CentralRecord {
    flags: u16,
    method: u16,
    time: u16,
    date: u16,
    crc: u32,
    compressed_size: u32,
    uncompressed_size: u32,
    external_attr: u32,
    offset: u64,
    name: Vec<u8>,
}

struct ZipBuilder<W: Write> {
    writer: W,
    offset: u64,
    records: Vec<CentralRecord>,
    password: Option<Vec<u8>>,
    split_size: Option<u64>,
}

impl<W: Write> ZipBuilder<W> {
    fn new(writer: W, password: Option<&[u8]>, split_size: Option<u64>) -> Self {
        Self {
            writer,
            offset: 0,
            records: Vec::new(),
            password: password.map(|value| value.to_vec()),
            split_size,
        }
    }

    fn write_bytes(&mut self, bytes: &[u8]) -> io::Result<()> {
        self.writer.write_all(bytes)?;
        self.offset = self
            .offset
            .checked_add(bytes.len() as u64)
            .ok_or_else(|| io::Error::new(io::ErrorKind::InvalidData, "archive too large"))?;
        Ok(())
    }

    fn add_prepared_entry(&mut self, name: &str, prepared: PreparedEntry) -> io::Result<()> {
        let mut name = name.replace('\\', "/");
        let (is_dir, file) = match prepared {
            PreparedEntry::Directory => (true, None),
            PreparedEntry::File(file) => (false, Some(file)),
        };
        if is_dir && !name.ends_with('/') {
            name.push('/');
        }
        let name_bytes = name.into_bytes();
        let mut flags = FLAG_UTF8;
        let mut method = 0u16;
        let mut crc = 0u32;
        let mut compressed_size = 0u32;
        let mut uncompressed_size = 0u32;
        let mut external_attr = 0u32;

        if is_dir {
            external_attr = 0x10;
        } else if let Some(file) = &file {
            method = 8;
            crc = file.crc;
            uncompressed_size = file.uncompressed_size;
            let encrypted = self.password.is_some();
            if encrypted {
                flags |= FLAG_ENCRYPTED;
            }
            let header_len = if encrypted { 12u64 } else { 0 };
            let payload_len = file
                .payload
                .len()
                .checked_add(header_len)
                .ok_or_else(|| io::Error::new(io::ErrorKind::InvalidData, "entry too large"))?;
            compressed_size = u32::try_from(payload_len)
                .map_err(|_| io::Error::new(io::ErrorKind::InvalidData, "entry too large"))?;
        }

        let entry_offset = self.offset;
        let mut header = Vec::with_capacity(30 + name_bytes.len());
        put_u32(&mut header, 0x0403_4b50);
        put_u16(&mut header, 20);
        put_u16(&mut header, flags);
        put_u16(&mut header, method);
        put_u16(&mut header, 0);
        put_u16(&mut header, DOS_DATE_1980);
        put_u32(&mut header, crc);
        put_u32(&mut header, compressed_size);
        put_u32(&mut header, uncompressed_size);
        put_u16(&mut header, name_bytes.len() as u16);
        put_u16(&mut header, 0);
        header.extend_from_slice(&name_bytes);
        self.write_bytes(&header)?;

        if let Some(file) = file {
            let keys = self.password.as_deref().map(ZipCryptoKeys::derive);
            if let Some(mut keys) = keys {
                let mut crypto_header = [0u8; 12];
                for (index, slot) in crypto_header.iter_mut().take(11).enumerate() {
                    *slot = entry_offset.wrapping_add(index as u64) as u8 ^ 0xa5;
                }
                crypto_header[11] = (crc >> 24) as u8;
                for slot in crypto_header.iter_mut() {
                    *slot = keys.encrypt_byte(*slot);
                }
                self.write_bytes(&crypto_header)?;
                let mut buffer = Vec::with_capacity(CHUNK_SIZE);
                file.payload.read_chunks(|chunk| {
                    buffer.clear();
                    buffer.extend_from_slice(chunk);
                    keys.encrypt_slice(&mut buffer);
                    self.write_bytes(&buffer)
                })?;
            } else {
                file.payload.read_chunks(|chunk| self.write_bytes(chunk))?;
            }
        }

        self.records.push(CentralRecord {
            flags,
            method,
            time: 0,
            date: DOS_DATE_1980,
            crc,
            compressed_size,
            uncompressed_size,
            external_attr,
            offset: entry_offset,
            name: name_bytes,
        });
        Ok(())
    }

    fn finish(mut self) -> io::Result<W> {
        let central_offset = self.offset;
        let central_len: u64 = self
            .records
            .iter()
            .map(|record| 46u64 + record.name.len() as u64)
            .sum();
        let total_len = central_offset
            .checked_add(central_len)
            .and_then(|value| value.checked_add(22))
            .ok_or_else(|| io::Error::new(io::ErrorKind::InvalidData, "archive too large"))?;
        let split = self.split_size.filter(|&size| total_len > size && size > 0);
        let last_disk = split.map(|size| (total_len - 1) / size);
        let count = u16::try_from(self.records.len())
            .map_err(|_| io::Error::new(io::ErrorKind::InvalidData, "too many entries"))?;
        let mut central = Vec::new();
        let mut cd_cursor = central_offset;
        let mut entries_on_last_disk = 0u16;
        for record in &self.records {
            let (disk, relative_offset) = match split {
                Some(size) => {
                    let disk = record.offset / size;
                    let relative = record.offset % size;
                    (
                        u16::try_from(disk).map_err(|_| {
                            io::Error::new(io::ErrorKind::InvalidData, "too many disks")
                        })?,
                        u32::try_from(relative).map_err(|_| {
                            io::Error::new(io::ErrorKind::InvalidData, "archive too large")
                        })?,
                    )
                }
                None => (
                    0u16,
                    u32::try_from(record.offset).map_err(|_| {
                        io::Error::new(io::ErrorKind::InvalidData, "archive too large")
                    })?,
                ),
            };
            if let (Some(size), Some(last)) = (split, last_disk) {
                if cd_cursor / size == last {
                    entries_on_last_disk = entries_on_last_disk.saturating_add(1);
                }
            }
            put_u32(&mut central, 0x0201_4b50);
            put_u16(&mut central, 20);
            put_u16(&mut central, 20);
            put_u16(&mut central, record.flags);
            put_u16(&mut central, record.method);
            put_u16(&mut central, record.time);
            put_u16(&mut central, record.date);
            put_u32(&mut central, record.crc);
            put_u32(&mut central, record.compressed_size);
            put_u32(&mut central, record.uncompressed_size);
            put_u16(&mut central, record.name.len() as u16);
            put_u16(&mut central, 0);
            put_u16(&mut central, 0);
            put_u16(&mut central, disk);
            put_u16(&mut central, 0);
            put_u32(&mut central, record.external_attr);
            put_u32(&mut central, relative_offset);
            central.extend_from_slice(&record.name);
            cd_cursor = cd_cursor
                .checked_add(46u64 + record.name.len() as u64)
                .ok_or_else(|| io::Error::new(io::ErrorKind::InvalidData, "archive too large"))?;
        }
        self.write_bytes(&central)?;
        let mut end = Vec::with_capacity(22);
        put_u32(&mut end, 0x0605_4b50);
        match split {
            Some(size) => {
                let last = last_disk.unwrap_or(0);
                let cd_disk = central_offset / size;
                let cd_offset = central_offset % size;
                put_u16(
                    &mut end,
                    u16::try_from(last).map_err(|_| {
                        io::Error::new(io::ErrorKind::InvalidData, "too many disks")
                    })?,
                );
                put_u16(
                    &mut end,
                    u16::try_from(cd_disk).map_err(|_| {
                        io::Error::new(io::ErrorKind::InvalidData, "too many disks")
                    })?,
                );
                put_u16(&mut end, entries_on_last_disk);
                put_u16(&mut end, count);
                put_u32(
                    &mut end,
                    u32::try_from(central_len).map_err(|_| {
                        io::Error::new(io::ErrorKind::InvalidData, "archive too large")
                    })?,
                );
                put_u32(
                    &mut end,
                    u32::try_from(cd_offset).map_err(|_| {
                        io::Error::new(io::ErrorKind::InvalidData, "archive too large")
                    })?,
                );
            }
            None => {
                put_u16(&mut end, 0);
                put_u16(&mut end, 0);
                put_u16(&mut end, count);
                put_u16(&mut end, count);
                put_u32(
                    &mut end,
                    u32::try_from(central_len).map_err(|_| {
                        io::Error::new(io::ErrorKind::InvalidData, "archive too large")
                    })?,
                );
                put_u32(
                    &mut end,
                    u32::try_from(central_offset).map_err(|_| {
                        io::Error::new(io::ErrorKind::InvalidData, "archive too large")
                    })?,
                );
            }
        }
        put_u16(&mut end, 0);
        self.write_bytes(&end)?;
        Ok(self.writer)
    }
}

fn put_u16(out: &mut Vec<u8>, value: u16) {
    out.extend_from_slice(&value.to_le_bytes());
}

fn put_u32(out: &mut Vec<u8>, value: u32) {
    out.extend_from_slice(&value.to_le_bytes());
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::create_journal::create_journal_file;

    #[test]
    fn finalize_records_overwrite_backups_in_the_create_journal() {
        let root = std::env::temp_dir().join(format!(
            "doleun_zip_finalize_journal_{}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&root);
        let output_dir = root.join("output");
        let app_data = root.join("app-data");
        fs::create_dir_all(&output_dir).unwrap();
        fs::create_dir_all(&app_data).unwrap();
        let final_output = output_dir.join("bundle.zip");
        let temp = output_dir.join(".bundle.zip.job-finalize.partial");
        fs::write(&final_output, b"old archive").unwrap();
        fs::write(&temp, b"new archive").unwrap();
        let journal_file = create_journal_file(&app_data);
        let journal = CreateJournal::start(
            &journal_file,
            "job-finalize",
            std::slice::from_ref(&temp),
            &[],
        );

        finalize_volumes(vec![temp], &final_output, true, &output_dir, Some(&journal)).unwrap();

        let value: serde_json::Value =
            serde_json::from_slice(&fs::read(&journal_file).unwrap()).unwrap();
        let backups = value["jobs"]["job-finalize"]["backups"].as_array().unwrap();
        assert_eq!(backups.len(), 1);
        assert_eq!(
            backups[0]["finalPath"].as_str().unwrap(),
            final_output.to_string_lossy()
        );
        assert!(backups[0]["backupPath"]
            .as_str()
            .unwrap()
            .ends_with(".bundle.zip.0.0.backup.partial"));
        assert_eq!(fs::read(&final_output).unwrap(), b"new archive");

        let _ = fs::remove_dir_all(&root);
    }
}

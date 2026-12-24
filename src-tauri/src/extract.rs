use std::collections::{HashMap, HashSet, VecDeque};
use std::fs::{self, File};
use std::io::{self, BufReader, Read, Write};
use std::path::{Component, Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};

use flate2::read::GzDecoder;
use rar_rs::{
    ArchiveReader as RarArchiveReader, EntryId as RarEntryId, ReadOptions as RarReadOptions,
};
use serde::{Deserialize, Serialize};
use tar::Archive as TarArchive;
use zip::ZipArchive;

use crate::archive::{detect_format, list_raw_entries, normalize_path, ArchiveFormat};
use crate::conflict::{apply_conflict_action, ConflictAction, ConflictPrompt, ConflictResolution};
use crate::error::AppError;

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExtractRequest {
    pub job_id: String,
    pub archive_path: String,
    pub destination: String,
    #[serde(default)]
    pub entries: Option<Vec<String>>,
    #[serde(default)]
    pub password: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExtractProgress {
    pub job_id: String,
    pub completed: u32,
    pub total: u32,
    pub current_entry: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum ExtractStatus {
    Completed,
    Cancelled,
    Failed,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExtractResult {
    pub destination: String,
    pub extracted_count: u32,
    pub status: ExtractStatus,
    pub error: Option<AppError>,
}

struct Target {
    index: usize,
    entry_path: String,
    relative: PathBuf,
}

struct PlannedTarget {
    index: usize,
    entry_path: String,
    output_path: PathBuf,
}

enum RunOutcome {
    Completed,
    Cancelled,
    Failed(AppError),
}

enum EntryOutcome {
    Completed,
    Cancelled,
    Failed(AppError),
}

struct RunContext<'a, F> {
    job_id: &'a str,
    cancel: &'a AtomicBool,
    total: u32,
    completed: u32,
    on_progress: F,
}

impl<F> RunContext<'_, F>
where
    F: FnMut(ExtractProgress),
{
    fn emit(&mut self, current_entry: Option<String>) {
        (self.on_progress)(ExtractProgress {
            job_id: self.job_id.to_string(),
            completed: self.completed,
            total: self.total,
            current_entry,
        });
    }

    fn complete_entry(&mut self, entry_path: String) {
        self.completed += 1;
        self.emit(Some(entry_path));
    }
}

pub fn extract_archive<F>(
    request: &ExtractRequest,
    cancel: &AtomicBool,
    on_progress: F,
) -> Result<ExtractResult, AppError>
where
    F: FnMut(ExtractProgress),
{
    extract_archive_with_conflict(request, cancel, on_progress, |_| {
        Err(AppError::name_conflict())
    })
}

pub fn extract_archive_with_conflict<F, C>(
    request: &ExtractRequest,
    cancel: &AtomicBool,
    on_progress: F,
    mut on_conflict: C,
) -> Result<ExtractResult, AppError>
where
    F: FnMut(ExtractProgress),
    C: FnMut(ConflictPrompt) -> Result<ConflictResolution, AppError>,
{
    let archive_path = Path::new(&request.archive_path);
    let format = detect_format(archive_path).ok_or_else(AppError::unsupported_format)?;
    let password = request
        .password
        .as_deref()
        .filter(|value| !value.is_empty());
    let listing = list_raw_entries(archive_path, format, password)?;
    if listing.password_required {
        return Err(AppError::password_required());
    }
    let destinations = plan_targets(&listing.entries, request)?;
    let destination_root = PathBuf::from(&request.destination);
    ensure_ancestors_available(&destination_root, &destinations)?;

    let default_paths: Vec<PathBuf> = destinations
        .iter()
        .map(|target| destination_root.join(&target.relative))
        .collect();
    let mut conflicts: Vec<usize> = Vec::new();
    let mut reserved: HashSet<String> = HashSet::new();

    for (index, path) in default_paths.iter().enumerate() {
        if path.exists() {
            if path.is_dir() {
                return Err(AppError::name_conflict());
            }
            conflicts.push(index);
        } else {
            reserved.insert(path_key(path));
        }
    }

    let mut planned: Vec<Option<PlannedTarget>> = Vec::with_capacity(destinations.len());
    let mut sticky_action: Option<ConflictAction> = None;
    let mut next_conflict = 0usize;

    for (target_index, target) in destinations.iter().enumerate() {
        if cancel.load(Ordering::SeqCst) {
            return Ok(result_for(request, 0, ExtractStatus::Cancelled, None));
        }

        let default_path = &default_paths[target_index];
        let is_conflict = conflicts.get(next_conflict) == Some(&target_index);
        if !is_conflict {
            planned.push(Some(PlannedTarget {
                index: target.index,
                entry_path: target.entry_path.clone(),
                output_path: default_path.clone(),
            }));
            continue;
        }

        let action = if let Some(action) = sticky_action {
            action
        } else {
            let prompt = ConflictPrompt {
                job_id: request.job_id.clone(),
                conflicts: conflicts[next_conflict..]
                    .iter()
                    .map(|&index| destinations[index].entry_path.clone())
                    .collect(),
            };
            let resolution = on_conflict(prompt)?;
            if cancel.load(Ordering::SeqCst) {
                return Ok(result_for(request, 0, ExtractStatus::Cancelled, None));
            }
            if resolution.apply_all {
                sticky_action = Some(resolution.action);
            }
            resolution.action
        };
        next_conflict += 1;

        let resolved = apply_conflict_action(default_path, action, |candidate| {
            candidate.exists() || reserved.contains(&path_key(candidate))
        });
        match resolved {
            Some(output_path) => {
                reserved.insert(path_key(&output_path));
                planned.push(Some(PlannedTarget {
                    index: target.index,
                    entry_path: target.entry_path.clone(),
                    output_path,
                }));
            }
            None => planned.push(None),
        }
    }

    let total = planned.iter().filter(|target| target.is_some()).count() as u32;
    fs::create_dir_all(&destination_root).map_err(|_| AppError::io_error())?;

    let mut run = RunContext {
        job_id: &request.job_id,
        cancel,
        total,
        completed: 0,
        on_progress,
    };
    run.emit(None);

    let outcome = match format {
        ArchiveFormat::Zip => extract_zip_targets(archive_path, planned, password, &mut run),
        ArchiveFormat::SevenZ => extract_sevenz_targets(archive_path, planned, password, &mut run),
        ArchiveFormat::Rar => extract_rar_targets(archive_path, planned, password, &mut run),
        ArchiveFormat::Tar => extract_tar_targets(archive_path, planned, false, &mut run),
        ArchiveFormat::TarGz => extract_tar_targets(archive_path, planned, true, &mut run),
        ArchiveFormat::Gzip => extract_gzip_targets(archive_path, planned, &mut run),
    };

    Ok(match outcome {
        RunOutcome::Completed => result_for(request, run.completed, ExtractStatus::Completed, None),
        RunOutcome::Cancelled => result_for(request, run.completed, ExtractStatus::Cancelled, None),
        RunOutcome::Failed(error) => failed_result(request, run.completed, error),
    })
}

fn extract_zip_targets<F>(
    archive_path: &Path,
    planned: Vec<Option<PlannedTarget>>,
    password: Option<&str>,
    run: &mut RunContext<F>,
) -> RunOutcome
where
    F: FnMut(ExtractProgress),
{
    let cancel = run.cancel;
    if cancel.load(Ordering::SeqCst) {
        return RunOutcome::Cancelled;
    }
    let file = match File::open(archive_path) {
        Ok(file) => file,
        Err(_) => return RunOutcome::Failed(AppError::io_error()),
    };
    let mut archive = match ZipArchive::new(BufReader::new(file)) {
        Ok(archive) => archive,
        Err(_) => return RunOutcome::Failed(AppError::corrupt_archive()),
    };
    for target in planned.into_iter().flatten() {
        if cancel.load(Ordering::SeqCst) {
            return RunOutcome::Cancelled;
        }
        let zip_result = match password {
            Some(password) => archive.by_index_decrypt(target.index, password.as_bytes()),
            None => archive.by_index(target.index),
        }
        .map_err(map_zip_unlock_error);
        let mut zip_file = match zip_result {
            Ok(file) => file,
            Err(error) => return RunOutcome::Failed(error),
        };
        match write_entry(&mut zip_file, &target.output_path, cancel) {
            EntryOutcome::Completed => run.complete_entry(target.entry_path),
            EntryOutcome::Cancelled => return RunOutcome::Cancelled,
            EntryOutcome::Failed(error) => return RunOutcome::Failed(error),
        }
    }
    RunOutcome::Completed
}

fn map_zip_unlock_error(error: zip::result::ZipError) -> AppError {
    match error {
        zip::result::ZipError::InvalidPassword => AppError::wrong_password(),
        zip::result::ZipError::UnsupportedArchive(message)
            if message == zip::result::ZipError::PASSWORD_REQUIRED =>
        {
            AppError::password_required()
        }
        _ => AppError::corrupt_archive(),
    }
}

fn extract_sevenz_targets<F>(
    archive_path: &Path,
    planned: Vec<Option<PlannedTarget>>,
    password: Option<&str>,
    run: &mut RunContext<F>,
) -> RunOutcome
where
    F: FnMut(ExtractProgress),
{
    let cancel = run.cancel;
    if cancel.load(Ordering::SeqCst) {
        return RunOutcome::Cancelled;
    }
    let file = match File::open(archive_path) {
        Ok(file) => file,
        Err(_) => return RunOutcome::Failed(AppError::io_error()),
    };
    let password = password.map(sevenz_rust2::Password::from);
    let mut reader = match sevenz_rust2::ArchiveReader::new(
        file,
        password
            .clone()
            .unwrap_or_else(sevenz_rust2::Password::empty),
    ) {
        Ok(reader) => reader,
        Err(error) => {
            return RunOutcome::Failed(map_sevenz_extract_error(error, password.is_some()))
        }
    };
    let mut targets_by_name: HashMap<String, VecDeque<PlannedTarget>> = HashMap::new();
    for target in planned.into_iter().flatten() {
        targets_by_name
            .entry(target.entry_path.clone())
            .or_default()
            .push_back(target);
    }
    let mut failure: Option<AppError> = None;
    let result = reader.for_each_entries(|entry, data| {
        if cancel.load(Ordering::SeqCst) {
            return Err(sevenz_rust2::Error::Other("cancelled".into()));
        }
        let name = normalize_path(&entry.name);
        let Some(mut queued) = targets_by_name.remove(&name) else {
            return Ok(true);
        };
        let target = queued
            .pop_front()
            .expect("a queued target always has one entry");
        if !queued.is_empty() {
            targets_by_name.insert(name, queued);
        }
        match write_entry(data, &target.output_path, cancel) {
            EntryOutcome::Completed => {
                run.complete_entry(target.entry_path);
                Ok(true)
            }
            EntryOutcome::Cancelled => Err(sevenz_rust2::Error::Other("cancelled".into())),
            EntryOutcome::Failed(error) => {
                failure = Some(error);
                Err(sevenz_rust2::Error::Other("failed".into()))
            }
        }
    });
    match result {
        Ok(()) if targets_by_name.is_empty() => RunOutcome::Completed,
        Ok(()) => RunOutcome::Failed(AppError::corrupt_archive()),
        Err(_) if cancel.load(Ordering::SeqCst) => RunOutcome::Cancelled,
        Err(error) => RunOutcome::Failed(
            failure.unwrap_or_else(|| map_sevenz_extract_error(error, password.is_some())),
        ),
    }
}

fn map_sevenz_extract_error(error: sevenz_rust2::Error, password_provided: bool) -> AppError {
    match error {
        sevenz_rust2::Error::PasswordRequired => {
            if password_provided {
                AppError::wrong_password()
            } else {
                AppError::password_required()
            }
        }
        sevenz_rust2::Error::MaybeBadPassword(_)
        | sevenz_rust2::Error::ChecksumVerificationFailed => {
            if password_provided {
                AppError::wrong_password()
            } else {
                AppError::password_required()
            }
        }
        _ => AppError::corrupt_archive(),
    }
}

fn extract_rar_targets<F>(
    archive_path: &Path,
    planned: Vec<Option<PlannedTarget>>,
    password: Option<&str>,
    run: &mut RunContext<F>,
) -> RunOutcome
where
    F: FnMut(ExtractProgress),
{
    let cancel = run.cancel;
    if cancel.load(Ordering::SeqCst) {
        return RunOutcome::Cancelled;
    }
    if File::open(archive_path).is_err() {
        return RunOutcome::Failed(AppError::io_error());
    }
    let archive_result = match password {
        Some(password) => RarArchiveReader::open_with_password(archive_path, password),
        None => RarArchiveReader::open(archive_path),
    };
    let mut archive = match archive_result {
        Ok(archive) => archive,
        Err(error) => return RunOutcome::Failed(map_rar_extract_error(error, password.is_some())),
    };
    let ids: Vec<RarEntryId> = archive.entries().map(|entry| entry.id()).collect();
    for target in planned.into_iter().flatten() {
        if cancel.load(Ordering::SeqCst) {
            return RunOutcome::Cancelled;
        }
        let Some(&id) = ids.get(target.index) else {
            return RunOutcome::Failed(AppError::corrupt_archive());
        };
        match write_rar_entry(&mut archive, id, &target.output_path, cancel) {
            EntryOutcome::Completed => run.complete_entry(target.entry_path),
            EntryOutcome::Cancelled => return RunOutcome::Cancelled,
            EntryOutcome::Failed(error) => return RunOutcome::Failed(error),
        }
    }
    RunOutcome::Completed
}

fn map_rar_extract_error(error: rar_rs::RarError, password_provided: bool) -> AppError {
    match error.code() {
        rar_rs::ErrorCode::WrongPassword | rar_rs::ErrorCode::Encrypted => {
            if password_provided {
                AppError::wrong_password()
            } else {
                AppError::password_required()
            }
        }
        _ => AppError::corrupt_archive(),
    }
}

fn extract_tar_targets<F>(
    archive_path: &Path,
    planned: Vec<Option<PlannedTarget>>,
    gzip: bool,
    run: &mut RunContext<F>,
) -> RunOutcome
where
    F: FnMut(ExtractProgress),
{
    let cancel = run.cancel;
    if cancel.load(Ordering::SeqCst) {
        return RunOutcome::Cancelled;
    }
    let file = match File::open(archive_path) {
        Ok(file) => file,
        Err(_) => return RunOutcome::Failed(AppError::io_error()),
    };
    let reader: Box<dyn Read> = if gzip {
        Box::new(GzDecoder::new(BufReader::new(file)))
    } else {
        Box::new(BufReader::new(file))
    };
    let mut archive = TarArchive::new(reader);
    let entries = match archive.entries() {
        Ok(entries) => entries,
        Err(_) => return RunOutcome::Failed(AppError::corrupt_archive()),
    };
    let mut planned_by_index: HashMap<usize, PlannedTarget> = planned
        .into_iter()
        .flatten()
        .map(|target| (target.index, target))
        .collect();
    for (index, entry_result) in entries.enumerate() {
        if cancel.load(Ordering::SeqCst) {
            return RunOutcome::Cancelled;
        }
        let mut entry = match entry_result {
            Ok(entry) => entry,
            Err(_) => return RunOutcome::Failed(AppError::corrupt_archive()),
        };
        let Some(target) = planned_by_index.remove(&index) else {
            continue;
        };
        match write_entry(&mut entry, &target.output_path, cancel) {
            EntryOutcome::Completed => run.complete_entry(target.entry_path),
            EntryOutcome::Cancelled => return RunOutcome::Cancelled,
            EntryOutcome::Failed(error) => return RunOutcome::Failed(error),
        }
    }
    if planned_by_index.is_empty() {
        RunOutcome::Completed
    } else {
        RunOutcome::Failed(AppError::corrupt_archive())
    }
}

fn extract_gzip_targets<F>(
    archive_path: &Path,
    planned: Vec<Option<PlannedTarget>>,
    run: &mut RunContext<F>,
) -> RunOutcome
where
    F: FnMut(ExtractProgress),
{
    let cancel = run.cancel;
    let Some(target) = planned.into_iter().flatten().next() else {
        return RunOutcome::Completed;
    };
    if cancel.load(Ordering::SeqCst) {
        return RunOutcome::Cancelled;
    }
    let file = match File::open(archive_path) {
        Ok(file) => file,
        Err(_) => return RunOutcome::Failed(AppError::io_error()),
    };
    let mut decoder = GzDecoder::new(BufReader::new(file));
    match write_entry(&mut decoder, &target.output_path, cancel) {
        EntryOutcome::Completed => {
            run.complete_entry(target.entry_path);
            RunOutcome::Completed
        }
        EntryOutcome::Cancelled => RunOutcome::Cancelled,
        EntryOutcome::Failed(error) => RunOutcome::Failed(error),
    }
}

fn write_entry<R: Read + ?Sized>(
    reader: &mut R,
    output_path: &Path,
    cancel: &AtomicBool,
) -> EntryOutcome {
    if let Some(parent) = output_path.parent() {
        if fs::create_dir_all(parent).is_err() {
            return EntryOutcome::Failed(AppError::io_error());
        }
    }
    let mut output = match File::create(output_path) {
        Ok(file) => file,
        Err(_) => return EntryOutcome::Failed(AppError::io_error()),
    };

    let mut buffer = [0u8; 64 * 1024];
    let outcome = loop {
        if cancel.load(Ordering::SeqCst) {
            break EntryOutcome::Cancelled;
        }
        match reader.read(&mut buffer) {
            Ok(0) => break EntryOutcome::Completed,
            Ok(read) => {
                if output.write_all(&buffer[..read]).is_err() {
                    break EntryOutcome::Failed(AppError::io_error());
                }
            }
            Err(_) => break EntryOutcome::Failed(AppError::corrupt_archive()),
        }
    };
    drop(output);

    match outcome {
        EntryOutcome::Completed => EntryOutcome::Completed,
        other => {
            let _ = fs::remove_file(output_path);
            other
        }
    }
}

struct CancellableFile<'a> {
    file: File,
    cancel: &'a AtomicBool,
    io_failed: bool,
}

impl Write for CancellableFile<'_> {
    fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
        if self.cancel.load(Ordering::SeqCst) {
            return Err(io::Error::new(io::ErrorKind::Interrupted, "cancelled"));
        }
        match self.file.write(buf) {
            Ok(written) => Ok(written),
            Err(error) => {
                self.io_failed = true;
                Err(error)
            }
        }
    }

    fn flush(&mut self) -> io::Result<()> {
        self.file.flush()
    }
}

fn write_rar_entry(
    archive: &mut RarArchiveReader,
    id: RarEntryId,
    output_path: &Path,
    cancel: &AtomicBool,
) -> EntryOutcome {
    if let Some(parent) = output_path.parent() {
        if fs::create_dir_all(parent).is_err() {
            return EntryOutcome::Failed(AppError::io_error());
        }
    }
    let file = match File::create(output_path) {
        Ok(file) => file,
        Err(_) => return EntryOutcome::Failed(AppError::io_error()),
    };
    let mut writer = CancellableFile {
        file,
        cancel,
        io_failed: false,
    };
    let result = archive.copy_entry_to_with(id, &mut writer, RarReadOptions::default());
    let io_failed = writer.io_failed;
    drop(writer);

    if result.is_ok() && !cancel.load(Ordering::SeqCst) && !io_failed {
        return EntryOutcome::Completed;
    }
    let _ = fs::remove_file(output_path);
    if cancel.load(Ordering::SeqCst) {
        EntryOutcome::Cancelled
    } else if io_failed {
        EntryOutcome::Failed(AppError::io_error())
    } else {
        match result {
            Err(error) => EntryOutcome::Failed(map_rar_extract_error(error, true)),
            Ok(_) => EntryOutcome::Failed(AppError::io_error()),
        }
    }
}

fn plan_targets(
    raw_entries: &[crate::archive::RawArchiveEntry],
    request: &ExtractRequest,
) -> Result<Vec<Target>, AppError> {
    let mut targets = Vec::new();
    for entry in raw_entries {
        if entry.is_dir {
            continue;
        }
        let decoded = entry.name.clone();
        if decoded.is_empty() || !matches_selection(&request.entries, &decoded) {
            continue;
        }
        let relative = safe_relative_path(&decoded).ok_or_else(AppError::unsafe_path)?;
        targets.push(Target {
            index: entry.index,
            entry_path: decoded,
            relative,
        });
    }
    Ok(targets)
}

fn ensure_ancestors_available(destination_root: &Path, targets: &[Target]) -> Result<(), AppError> {
    for target in targets {
        let mut current = destination_root.to_path_buf();
        let mut components = target.relative.components().peekable();
        while let Some(component) = components.next() {
            current.push(component.as_os_str());
            if components.peek().is_some() && current.exists() && !current.is_dir() {
                return Err(AppError::name_conflict());
            }
        }
    }
    Ok(())
}

/// Windows는 파일 이름의 대소문자를 구분하지 않으므로 같은 경로인지 비교할 때 소문자로 맞춘다.
fn path_key(path: &Path) -> String {
    path.to_string_lossy().to_lowercase()
}

fn result_for(
    request: &ExtractRequest,
    completed: u32,
    status: ExtractStatus,
    error: Option<AppError>,
) -> ExtractResult {
    ExtractResult {
        destination: request.destination.clone(),
        extracted_count: completed,
        status,
        error,
    }
}

fn failed_result(request: &ExtractRequest, completed: u32, error: AppError) -> ExtractResult {
    result_for(request, completed, ExtractStatus::Failed, Some(error))
}

fn matches_selection(selection: &Option<Vec<String>>, entry_path: &str) -> bool {
    match selection {
        None => true,
        Some(items) => items.iter().any(|item| {
            let wanted = normalize_path(item);
            if wanted.is_empty() {
                return false;
            }
            entry_path == wanted || entry_path.starts_with(&format!("{wanted}/"))
        }),
    }
}

fn safe_relative_path(path: &str) -> Option<PathBuf> {
    let normalized = path.replace('\\', "/");
    if normalized.is_empty() || normalized.starts_with('/') {
        return None;
    }
    let mut relative = PathBuf::new();
    for component in Path::new(&normalized).components() {
        match component {
            Component::Normal(part) => relative.push(part),
            _ => return None,
        }
    }
    if relative.as_os_str().is_empty() {
        None
    } else {
        Some(relative)
    }
}

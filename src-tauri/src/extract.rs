use std::collections::HashSet;
use std::fs::{self, File};
use std::io::{self, BufReader, Read, Write};
use std::path::{Component, Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};

use serde::{Deserialize, Serialize};
use zip::{HasZipMetadata, ZipArchive};

use crate::archive::{decode_entry_name, is_zip_extension, normalize_path, UTF8_FLAG};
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

pub fn extract_zip<F>(
    request: &ExtractRequest,
    cancel: &AtomicBool,
    on_progress: F,
) -> Result<ExtractResult, AppError>
where
    F: FnMut(ExtractProgress),
{
    extract_zip_with_conflict(request, cancel, on_progress, |_| {
        Err(AppError::name_conflict())
    })
}

pub fn extract_zip_with_conflict<F, C>(
    request: &ExtractRequest,
    cancel: &AtomicBool,
    mut on_progress: F,
    mut on_conflict: C,
) -> Result<ExtractResult, AppError>
where
    F: FnMut(ExtractProgress),
    C: FnMut(ConflictPrompt) -> Result<ConflictResolution, AppError>,
{
    let archive_path = Path::new(&request.archive_path);
    if !is_zip_extension(archive_path) {
        return Err(AppError::unsupported_format());
    }

    let file = File::open(archive_path).map_err(|_| AppError::io_error())?;
    let mut archive =
        ZipArchive::new(BufReader::new(file)).map_err(|_| AppError::corrupt_archive())?;

    let destinations = plan_targets(&mut archive, request)?;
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

    let mut completed = 0u32;
    on_progress(ExtractProgress {
        job_id: request.job_id.clone(),
        completed,
        total,
        current_entry: None,
    });

    for target in planned.into_iter().flatten() {
        if cancel.load(Ordering::SeqCst) {
            return Ok(result_for(
                request,
                completed,
                ExtractStatus::Cancelled,
                None,
            ));
        }

        let mut zip_file = match archive.by_index(target.index) {
            Ok(file) => file,
            Err(_) => {
                return Ok(failed_result(
                    request,
                    completed,
                    AppError::corrupt_archive(),
                ));
            }
        };

        let output_path = target.output_path;
        if let Some(parent) = output_path.parent() {
            if fs::create_dir_all(parent).is_err() {
                return Ok(failed_result(request, completed, AppError::io_error()));
            }
        }
        let mut output = match File::create(&output_path) {
            Ok(file) => file,
            Err(_) => return Ok(failed_result(request, completed, AppError::io_error())),
        };

        let mut buffer = [0u8; 64 * 1024];
        let copy_result: Result<bool, AppError> = loop {
            if cancel.load(Ordering::SeqCst) {
                break Ok(true);
            }
            match zip_file.read(&mut buffer) {
                Ok(0) => break Ok(false),
                Ok(read) => {
                    if output.write_all(&buffer[..read]).is_err() {
                        break Err(AppError::io_error());
                    }
                }
                Err(_) => break Err(AppError::corrupt_archive()),
            }
        };
        drop(output);

        match copy_result {
            Ok(true) => {
                let _ = fs::remove_file(&output_path);
                return Ok(result_for(
                    request,
                    completed,
                    ExtractStatus::Cancelled,
                    None,
                ));
            }
            Err(error) => {
                let _ = fs::remove_file(&output_path);
                return Ok(failed_result(request, completed, error));
            }
            Ok(false) => {}
        }

        completed += 1;
        on_progress(ExtractProgress {
            job_id: request.job_id.clone(),
            completed,
            total,
            current_entry: Some(target.entry_path),
        });
    }

    Ok(result_for(
        request,
        completed,
        ExtractStatus::Completed,
        None,
    ))
}

fn plan_targets<R: Read + io::Seek>(
    archive: &mut ZipArchive<R>,
    request: &ExtractRequest,
) -> Result<Vec<Target>, AppError> {
    let mut targets = Vec::new();
    for index in 0..archive.len() {
        let file = archive
            .by_index_raw(index)
            .map_err(|_| AppError::corrupt_archive())?;
        if file.is_dir() {
            continue;
        }
        let raw_name = file.name_raw();
        let has_utf8_flag = file.get_metadata().flags.as_u16() & UTF8_FLAG != 0;
        let decoded = normalize_path(&decode_entry_name(raw_name, has_utf8_flag));
        if decoded.is_empty() || !matches_selection(&request.entries, &decoded) {
            continue;
        }
        let relative = safe_relative_path(&decoded).ok_or_else(AppError::unsafe_path)?;
        targets.push(Target {
            index,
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

use std::fs::{self, File};
use std::io::{self, BufReader};
use std::path::{Component, Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};

use serde::{Deserialize, Serialize};
use zip::{HasZipMetadata, ZipArchive};

use crate::archive::{decode_entry_name, is_zip_extension, normalize_path, UTF8_FLAG};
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

pub fn extract_zip<F>(
    request: &ExtractRequest,
    cancel: &AtomicBool,
    mut on_progress: F,
) -> Result<ExtractResult, AppError>
where
    F: FnMut(ExtractProgress),
{
    let archive_path = Path::new(&request.archive_path);
    if !is_zip_extension(archive_path) {
        return Err(AppError::unsupported_format());
    }

    let file = File::open(archive_path).map_err(|_| AppError::io_error())?;
    let mut archive =
        ZipArchive::new(BufReader::new(file)).map_err(|_| AppError::corrupt_archive())?;

    let mut targets: Vec<(usize, String, PathBuf)> = Vec::new();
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
        targets.push((index, decoded, relative));
    }

    let destination_root = PathBuf::from(&request.destination);
    for (_, _, relative) in &targets {
        if destination_root.join(relative).exists() {
            return Err(AppError::name_conflict());
        }
    }

    fs::create_dir_all(&destination_root).map_err(|_| AppError::io_error())?;

    let total = targets.len() as u32;
    let mut completed = 0u32;
    on_progress(ExtractProgress {
        job_id: request.job_id.clone(),
        completed,
        total,
        current_entry: None,
    });

    for (index, entry_path, relative) in targets {
        if cancel.load(Ordering::SeqCst) {
            return Ok(ExtractResult {
                destination: request.destination.clone(),
                extracted_count: completed,
                status: ExtractStatus::Cancelled,
                error: None,
            });
        }

        let mut zip_file = match archive.by_index(index) {
            Ok(file) => file,
            Err(_) => {
                return Ok(failed_result(
                    request,
                    completed,
                    AppError::corrupt_archive(),
                ))
            }
        };

        let output_path = destination_root.join(&relative);
        if let Some(parent) = output_path.parent() {
            if fs::create_dir_all(parent).is_err() {
                return Ok(failed_result(request, completed, AppError::io_error()));
            }
        }
        let mut output = match File::create(&output_path) {
            Ok(file) => file,
            Err(_) => return Ok(failed_result(request, completed, AppError::io_error())),
        };
        if io::copy(&mut zip_file, &mut output).is_err() {
            return Ok(failed_result(
                request,
                completed,
                AppError::corrupt_archive(),
            ));
        }

        completed += 1;
        on_progress(ExtractProgress {
            job_id: request.job_id.clone(),
            completed,
            total,
            current_entry: Some(entry_path),
        });
    }

    Ok(ExtractResult {
        destination: request.destination.clone(),
        extracted_count: completed,
        status: ExtractStatus::Completed,
        error: None,
    })
}

fn failed_result(request: &ExtractRequest, completed: u32, error: AppError) -> ExtractResult {
    ExtractResult {
        destination: request.destination.clone(),
        extracted_count: completed,
        status: ExtractStatus::Failed,
        error: Some(error),
    }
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

use std::fs;
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;

use serde::{Deserialize, Serialize};

use crate::error::AppError;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReadingPosition {
    pub entry_path: String,
    pub page: u32,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct StoredPosition {
    size: u64,
    modified_ms: u64,
    entry_path: String,
    page: u32,
}

pub fn reading_positions_file(app_data_dir: &Path) -> PathBuf {
    app_data_dir.join("reading-positions.json")
}

fn path_key(archive_path: &Path) -> String {
    archive_path.to_string_lossy().to_lowercase()
}

fn fingerprint(archive_path: &Path) -> Option<(u64, u64)> {
    let metadata = fs::metadata(archive_path).ok()?;
    let modified = metadata.modified().ok()?;
    let modified_ms = modified
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_millis() as u64)
        .unwrap_or(0);
    Some((metadata.len(), modified_ms))
}

fn read_entries(file: &Path) -> serde_json::Map<String, serde_json::Value> {
    fs::read(file)
        .ok()
        .and_then(|bytes| serde_json::from_slice::<serde_json::Value>(&bytes).ok())
        .and_then(|value| value.as_object().cloned())
        .unwrap_or_default()
}

/// 저장된 위치가 없거나, 압축 파일의 크기·수정 시각이 바뀌었거나, 기록이 손상됐으면 `None`을 돌려준다.
pub fn load_reading_position(file: &Path, archive_path: &Path) -> Option<ReadingPosition> {
    let key = path_key(archive_path);
    let raw = read_entries(file).remove(&key)?;
    let stored: StoredPosition = serde_json::from_value(raw).ok()?;
    let (size, modified_ms) = fingerprint(archive_path)?;
    if stored.size != size || stored.modified_ms != modified_ms {
        return None;
    }
    if stored.page == 0 || stored.entry_path.is_empty() {
        return None;
    }
    Some(ReadingPosition {
        entry_path: stored.entry_path,
        page: stored.page,
    })
}

pub fn save_reading_position(
    file: &Path,
    archive_path: &Path,
    position: &ReadingPosition,
) -> Result<(), AppError> {
    if position.page == 0 || position.entry_path.is_empty() {
        return Err(AppError::io_error());
    }
    let (size, modified_ms) = fingerprint(archive_path).ok_or_else(AppError::io_error)?;
    let mut entries = read_entries(file);
    let stored = StoredPosition {
        size,
        modified_ms,
        entry_path: position.entry_path.clone(),
        page: position.page,
    };
    let value = serde_json::to_value(stored).map_err(|_| AppError::io_error())?;
    entries.insert(path_key(archive_path), value);
    if let Some(parent) = file.parent() {
        fs::create_dir_all(parent).map_err(|_| AppError::io_error())?;
    }
    let bytes = serde_json::to_vec_pretty(&serde_json::Value::Object(entries))
        .map_err(|_| AppError::io_error())?;
    let temp = file.with_extension("json.tmp");
    fs::write(&temp, bytes).map_err(|_| AppError::io_error())?;
    if fs::rename(&temp, file).is_err() {
        let _ = fs::remove_file(&temp);
        return Err(AppError::io_error());
    }
    Ok(())
}

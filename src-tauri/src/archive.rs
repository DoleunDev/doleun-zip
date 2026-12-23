use std::fs::File;
use std::io::BufReader;
use std::path::Path;

use encoding_rs::EUC_KR;
use serde::Serialize;
use zip::{HasZipMetadata, ZipArchive};

pub(crate) const UTF8_FLAG: u16 = 0x0800;

pub(crate) fn is_zip_extension(path: &Path) -> bool {
    path.extension()
        .and_then(|ext| ext.to_str())
        .map(|ext| ext.eq_ignore_ascii_case("zip"))
        .unwrap_or(false)
}

use crate::error::AppError;

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ArchiveEntry {
    pub path: String,
    pub is_dir: bool,
    pub size: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ArchiveListing {
    pub entries: Vec<ArchiveEntry>,
}

pub fn list_archive_entries(path: &Path) -> Result<ArchiveListing, AppError> {
    if !is_zip_extension(path) {
        return Err(AppError::unsupported_format());
    }

    let file = File::open(path).map_err(|_| AppError::io_error())?;
    let reader = BufReader::new(file);
    let mut archive = ZipArchive::new(reader).map_err(|_| AppError::corrupt_archive())?;

    let mut entries = Vec::with_capacity(archive.len());
    for index in 0..archive.len() {
        let file = archive
            .by_index_raw(index)
            .map_err(|_| AppError::corrupt_archive())?;
        let raw_name = file.name_raw();
        let has_utf8_flag = file.get_metadata().flags.as_u16() & UTF8_FLAG != 0;
        let decoded = decode_entry_name(raw_name, has_utf8_flag);
        let normalized = normalize_path(&decoded);
        if normalized.is_empty() {
            continue;
        }
        entries.push(ArchiveEntry {
            path: normalized,
            is_dir: file.is_dir(),
            size: file.size(),
        });
    }

    entries.sort_by(|a, b| a.path.cmp(&b.path));

    Ok(ArchiveListing { entries })
}

pub(crate) fn decode_entry_name(raw: &[u8], has_utf8_flag: bool) -> String {
    if has_utf8_flag {
        return String::from_utf8_lossy(raw).into_owned();
    }
    match std::str::from_utf8(raw) {
        Ok(utf8) => utf8.to_string(),
        Err(_) => {
            let (decoded, _, _) = EUC_KR.decode(raw);
            decoded.into_owned()
        }
    }
}

pub(crate) fn normalize_path(raw: &str) -> String {
    let replaced = raw.replace('\\', "/");
    let trimmed = replaced.trim_end_matches('/');
    let trimmed = trimmed.strip_prefix("./").unwrap_or(trimmed);
    trimmed.trim_matches('/').to_string()
}

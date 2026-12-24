use std::fs::File;
use std::io::{BufReader, Read, Seek, SeekFrom};
use std::path::Path;

use encoding_rs::EUC_KR;
use flate2::read::GzDecoder;
use serde::Serialize;
use zip::{HasZipMetadata, ZipArchive};

use crate::error::AppError;

pub(crate) const UTF8_FLAG: u16 = 0x0800;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum ArchiveFormat {
    Zip,
    SevenZ,
    Rar,
    Tar,
    TarGz,
    Gzip,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct RawArchiveEntry {
    pub index: usize,
    pub name: String,
    pub is_dir: bool,
    pub size: u64,
}

pub(crate) fn detect_format(path: &Path) -> Option<ArchiveFormat> {
    let file_name = path.file_name()?.to_str()?.to_ascii_lowercase();
    if file_name.ends_with(".tar.gz") || file_name.ends_with(".tgz") {
        return Some(ArchiveFormat::TarGz);
    }
    let extension = path.extension()?.to_str()?.to_ascii_lowercase();
    match extension.as_str() {
        "zip" => Some(ArchiveFormat::Zip),
        "7z" => Some(ArchiveFormat::SevenZ),
        "rar" => Some(ArchiveFormat::Rar),
        "tar" => Some(ArchiveFormat::Tar),
        "gz" => Some(ArchiveFormat::Gzip),
        _ => None,
    }
}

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
    let format = detect_format(path).ok_or_else(AppError::unsupported_format)?;
    let raw_entries = list_raw_entries(path, format)?;
    let mut entries: Vec<ArchiveEntry> = raw_entries
        .into_iter()
        .filter(|entry| !entry.name.is_empty())
        .map(|entry| ArchiveEntry {
            path: entry.name,
            is_dir: entry.is_dir,
            size: entry.size,
        })
        .collect();
    entries.sort_by(|a, b| a.path.cmp(&b.path));
    Ok(ArchiveListing { entries })
}

pub(crate) fn list_raw_entries(
    path: &Path,
    format: ArchiveFormat,
) -> Result<Vec<RawArchiveEntry>, AppError> {
    match format {
        ArchiveFormat::Zip => list_zip_entries(path),
        ArchiveFormat::SevenZ => list_sevenz_entries(path),
        ArchiveFormat::Rar => list_rar_entries(path),
        ArchiveFormat::Tar => list_tar_entries(path, false),
        ArchiveFormat::TarGz => list_tar_entries(path, true),
        ArchiveFormat::Gzip => list_gzip_entries(path),
    }
}

fn list_zip_entries(path: &Path) -> Result<Vec<RawArchiveEntry>, AppError> {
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
        entries.push(RawArchiveEntry {
            index,
            name: normalized,
            is_dir: file.is_dir(),
            size: file.size(),
        });
    }
    Ok(entries)
}

fn list_sevenz_entries(path: &Path) -> Result<Vec<RawArchiveEntry>, AppError> {
    let file = File::open(path).map_err(|_| AppError::io_error())?;
    let reader = sevenz_rust2::ArchiveReader::new(file, sevenz_rust2::Password::empty())
        .map_err(|_| AppError::corrupt_archive())?;
    Ok(reader
        .archive()
        .files
        .iter()
        .enumerate()
        .filter(|(_, entry)| !entry.is_anti_item)
        .filter_map(|(index, entry)| {
            let name = normalize_path(&entry.name);
            if name.is_empty() {
                return None;
            }
            Some(RawArchiveEntry {
                index,
                name,
                is_dir: entry.is_directory,
                size: entry.size,
            })
        })
        .collect())
}

fn list_rar_entries(path: &Path) -> Result<Vec<RawArchiveEntry>, AppError> {
    File::open(path).map_err(|_| AppError::io_error())?;
    let archive = rar_rs::ArchiveReader::open(path).map_err(|_| AppError::corrupt_archive())?;
    Ok(archive
        .entries()
        .enumerate()
        .filter_map(|(index, entry)| {
            let name = normalize_path(entry.name());
            if name.is_empty() {
                return None;
            }
            Some(RawArchiveEntry {
                index,
                name,
                is_dir: entry.is_dir(),
                size: entry.unpacked_size(),
            })
        })
        .collect())
}

fn list_tar_entries(path: &Path, gzip: bool) -> Result<Vec<RawArchiveEntry>, AppError> {
    let file = File::open(path).map_err(|_| AppError::io_error())?;
    let reader: Box<dyn Read> = if gzip {
        Box::new(GzDecoder::new(BufReader::new(file)))
    } else {
        Box::new(BufReader::new(file))
    };
    let mut archive = tar::Archive::new(reader);
    let entries = archive.entries().map_err(|_| AppError::corrupt_archive())?;
    let mut result = Vec::new();
    for (index, entry_result) in entries.enumerate() {
        let entry = entry_result.map_err(|_| AppError::corrupt_archive())?;
        let entry_path = entry.path().map_err(|_| AppError::corrupt_archive())?;
        let name = normalize_path(&entry_path.to_string_lossy());
        if name.is_empty() {
            continue;
        }
        let is_dir = entry.header().entry_type().is_dir();
        result.push(RawArchiveEntry {
            index,
            name,
            is_dir,
            size: entry.size(),
        });
    }
    Ok(result)
}

fn list_gzip_entries(path: &Path) -> Result<Vec<RawArchiveEntry>, AppError> {
    let mut file = File::open(path).map_err(|_| AppError::io_error())?;
    let length = file.metadata().map_err(|_| AppError::io_error())?.len();
    if length < 18 {
        return Err(AppError::corrupt_archive());
    }

    let mut magic = [0u8; 2];
    file.read_exact(&mut magic)
        .map_err(|_| AppError::io_error())?;
    if magic != [0x1f, 0x8b] {
        return Err(AppError::corrupt_archive());
    }

    file.seek(SeekFrom::End(-4))
        .map_err(|_| AppError::io_error())?;
    let mut size_bytes = [0u8; 4];
    file.read_exact(&mut size_bytes)
        .map_err(|_| AppError::io_error())?;
    let size = u32::from_le_bytes(size_bytes) as u64;

    let file_name = path
        .file_name()
        .and_then(|name| name.to_str())
        .unwrap_or("extracted");
    let stripped =
        if file_name.len() > 3 && file_name[file_name.len() - 3..].eq_ignore_ascii_case(".gz") {
            &file_name[..file_name.len() - 3]
        } else {
            file_name
        };
    let name = normalize_path(if stripped.is_empty() {
        file_name
    } else {
        stripped
    });
    if name.is_empty() {
        return Err(AppError::corrupt_archive());
    }

    Ok(vec![RawArchiveEntry {
        index: 0,
        name,
        is_dir: false,
        size,
    }])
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
    trimmed.to_string()
}

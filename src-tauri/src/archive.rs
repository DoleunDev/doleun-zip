use std::collections::HashSet;
use std::fs::File;
use std::io::{self, BufReader, Read};
use std::path::Path;

use encoding_rs::EUC_KR;
use flate2::read::GzDecoder;
use serde::Serialize;
use zip::result::ZipError;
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

pub(crate) struct RawListing {
    pub entries: Vec<RawArchiveEntry>,
    pub password_required: bool,
}

pub(crate) fn detect_format(path: &Path) -> Option<ArchiveFormat> {
    let file_name = path.file_name()?.to_str()?.to_ascii_lowercase();
    if file_name.ends_with(".tar.gz") {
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
    pub password_required: bool,
}

pub fn list_archive_entries(
    path: &Path,
    password: Option<&str>,
) -> Result<ArchiveListing, AppError> {
    let format = detect_format(path).ok_or_else(AppError::unsupported_format)?;
    let listing = list_raw_entries(path, format, password)?;
    let mut entries: Vec<ArchiveEntry> = listing
        .entries
        .into_iter()
        .filter(|entry| !entry.name.is_empty())
        .map(|entry| ArchiveEntry {
            path: entry.name,
            is_dir: entry.is_dir,
            size: entry.size,
        })
        .collect();
    entries.sort_by(|a, b| a.path.cmp(&b.path));
    Ok(ArchiveListing {
        entries,
        password_required: listing.password_required,
    })
}

pub(crate) fn list_raw_entries(
    path: &Path,
    format: ArchiveFormat,
    password: Option<&str>,
) -> Result<RawListing, AppError> {
    let password = password.filter(|value| !value.is_empty());
    match format {
        ArchiveFormat::Zip => list_zip_entries(path, password),
        ArchiveFormat::SevenZ => list_sevenz_entries(path, password),
        ArchiveFormat::Rar => list_rar_entries(path, password),
        ArchiveFormat::Tar => Ok(RawListing {
            entries: list_tar_entries(path, false)?,
            password_required: false,
        }),
        ArchiveFormat::TarGz => Ok(RawListing {
            entries: list_tar_entries(path, true)?,
            password_required: false,
        }),
        ArchiveFormat::Gzip => Ok(RawListing {
            entries: list_gzip_entries(path)?,
            password_required: false,
        }),
    }
}

fn list_zip_entries(path: &Path, password: Option<&str>) -> Result<RawListing, AppError> {
    let file = File::open(path).map_err(|_| AppError::io_error())?;
    let reader = BufReader::new(file);
    let mut archive = ZipArchive::new(reader).map_err(|_| AppError::corrupt_archive())?;

    let mut entries = Vec::with_capacity(archive.len());
    let mut first_encrypted = None;
    for index in 0..archive.len() {
        let file = archive
            .by_index_raw(index)
            .map_err(|_| AppError::corrupt_archive())?;
        let is_encrypted = file.encrypted();
        if is_encrypted && first_encrypted.is_none() {
            first_encrypted = Some(index);
        }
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

    if let (Some(password), Some(index)) = (password, first_encrypted) {
        archive
            .by_index_decrypt(index, password.as_bytes())
            .map_err(map_zip_error)?;
        Ok(RawListing {
            entries,
            password_required: false,
        })
    } else {
        Ok(RawListing {
            entries,
            password_required: first_encrypted.is_some(),
        })
    }
}

fn list_sevenz_entries(path: &Path, password: Option<&str>) -> Result<RawListing, AppError> {
    let file = File::open(path).map_err(|_| AppError::io_error())?;
    let password = password.map(sevenz_rust2::Password::from);
    let reader = match sevenz_rust2::ArchiveReader::new(
        file,
        password
            .clone()
            .unwrap_or_else(sevenz_rust2::Password::empty),
    ) {
        Ok(reader) => reader,
        Err(error) => return map_sevenz_open_error(error, password.is_some()),
    };

    let archive = reader.archive();
    let has_encrypted_content =
        (0..archive.files.len()).any(|index| archive.is_file_encrypted(index));
    let entries = archive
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
        .collect();

    if let Some(password) = password {
        if has_encrypted_content {
            validate_sevenz_password(path, &password)?;
        }
        Ok(RawListing {
            entries,
            password_required: false,
        })
    } else {
        Ok(RawListing {
            entries,
            password_required: has_encrypted_content,
        })
    }
}

fn map_sevenz_open_error(
    error: sevenz_rust2::Error,
    password_provided: bool,
) -> Result<RawListing, AppError> {
    match error {
        sevenz_rust2::Error::PasswordRequired => {
            if password_provided {
                Err(AppError::wrong_password())
            } else {
                Ok(RawListing {
                    entries: Vec::new(),
                    password_required: true,
                })
            }
        }
        sevenz_rust2::Error::MaybeBadPassword(_)
        | sevenz_rust2::Error::ChecksumVerificationFailed => {
            if password_provided {
                Err(AppError::wrong_password())
            } else {
                Err(AppError::corrupt_archive())
            }
        }
        _ => Err(AppError::corrupt_archive()),
    }
}

fn validate_sevenz_password(
    path: &Path,
    password: &sevenz_rust2::Password,
) -> Result<(), AppError> {
    let file = File::open(path).map_err(|_| AppError::io_error())?;
    let mut reader = sevenz_rust2::ArchiveReader::new(file, password.clone())
        .map_err(map_sevenz_password_error)?;
    let encrypted_names: HashSet<String> = reader
        .archive()
        .files
        .iter()
        .enumerate()
        .filter(|(index, _)| reader.archive().is_file_encrypted(*index))
        .map(|(_, entry)| normalize_path(&entry.name))
        .collect();
    let mut matched = false;
    let result = reader.for_each_entries_with_decision(|entry, data| {
        let name = normalize_path(&entry.name);
        if !encrypted_names.contains(&name) {
            return Ok(sevenz_rust2::EntryDecision::Continue);
        }
        matched = true;
        io::copy(data, &mut io::sink()).map_err(sevenz_rust2::Error::from)?;
        Ok(sevenz_rust2::EntryDecision::Stop)
    });
    match result {
        Ok(()) if matched => Ok(()),
        Ok(()) => Err(AppError::corrupt_archive()),
        Err(error) => Err(map_sevenz_password_error(error)),
    }
}

fn map_sevenz_password_error(error: sevenz_rust2::Error) -> AppError {
    match error {
        sevenz_rust2::Error::MaybeBadPassword(_)
        | sevenz_rust2::Error::PasswordRequired
        | sevenz_rust2::Error::ChecksumVerificationFailed => AppError::wrong_password(),
        _ => AppError::corrupt_archive(),
    }
}

fn list_rar_entries(path: &Path, password: Option<&str>) -> Result<RawListing, AppError> {
    File::open(path).map_err(|_| AppError::io_error())?;
    let archive_result = match password {
        Some(password) => rar_rs::ArchiveReader::open_with_password(path, password),
        None => rar_rs::ArchiveReader::open(path),
    };
    let mut archive = match archive_result {
        Ok(archive) => archive,
        Err(error) => return map_rar_open_error(error, password.is_some()),
    };

    let mut entries = Vec::new();
    let mut first_encrypted = None;
    for (index, entry) in archive.entries().enumerate() {
        if entry.is_encrypted() && first_encrypted.is_none() {
            first_encrypted = Some(entry.id());
        }
        let name = normalize_path(entry.name());
        if name.is_empty() {
            continue;
        }
        entries.push(RawArchiveEntry {
            index,
            name,
            is_dir: entry.is_dir(),
            size: entry.unpacked_size(),
        });
    }

    if let (Some(_), Some(id)) = (password, first_encrypted) {
        let mut sink = io::sink();
        archive
            .copy_entry_to_with(id, &mut sink, rar_rs::ReadOptions::default())
            .map_err(map_rar_read_error)?;
        Ok(RawListing {
            entries,
            password_required: false,
        })
    } else {
        Ok(RawListing {
            entries,
            password_required: first_encrypted.is_some(),
        })
    }
}

fn map_rar_open_error(
    error: rar_rs::RarError,
    password_provided: bool,
) -> Result<RawListing, AppError> {
    match error.code() {
        rar_rs::ErrorCode::WrongPassword | rar_rs::ErrorCode::Encrypted => {
            if password_provided {
                Err(AppError::wrong_password())
            } else {
                Ok(RawListing {
                    entries: Vec::new(),
                    password_required: true,
                })
            }
        }
        _ => Err(AppError::corrupt_archive()),
    }
}

fn map_rar_read_error(error: rar_rs::RarError) -> AppError {
    match error.code() {
        rar_rs::ErrorCode::WrongPassword | rar_rs::ErrorCode::Encrypted => {
            AppError::wrong_password()
        }
        _ => AppError::corrupt_archive(),
    }
}

fn map_zip_error(error: ZipError) -> AppError {
    match error {
        ZipError::InvalidPassword => AppError::wrong_password(),
        ZipError::UnsupportedArchive(message) if message == ZipError::PASSWORD_REQUIRED => {
            AppError::password_required()
        }
        _ => AppError::corrupt_archive(),
    }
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
    let file = File::open(path).map_err(|_| AppError::io_error())?;
    let mut decoder = GzDecoder::new(BufReader::new(file));
    let mut size = 0u64;
    let mut buffer = [0u8; 64 * 1024];
    loop {
        match decoder.read(&mut buffer) {
            Ok(0) => break,
            Ok(read) => size += read as u64,
            Err(_) => return Err(AppError::corrupt_archive()),
        }
    }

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

use std::collections::HashSet;
use std::fs::File;
use std::io::{self, BufReader, Read};
use std::path::Path;

use encoding_rs::EUC_KR;
use flate2::bufread::GzDecoder;
use serde::Serialize;
use zip::result::ZipError;
use zip::{HasZipMetadata, ZipArchive};

use crate::error::{AppError, ErrorCode};
use crate::split::{next_rar_part_name, resolve_archive, ArchiveSource};

pub(crate) const UTF8_FLAG: u16 = 0x0800;

const STREAM_BUFFER_SIZE: usize = 64 * 1024;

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
    let source = resolve_archive(path)?;
    let listing = list_raw_entries(&source, password)?;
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

pub(crate) fn normalize_password(password: Option<&str>) -> Option<&str> {
    password.filter(|value| !value.is_empty())
}

pub(crate) fn list_raw_entries(
    source: &ArchiveSource,
    password: Option<&str>,
) -> Result<RawListing, AppError> {
    let password = normalize_password(password);
    match source.format {
        ArchiveFormat::Zip => list_zip_entries(source, password),
        ArchiveFormat::SevenZ => list_sevenz_entries(source, password),
        ArchiveFormat::Rar => list_rar_entries(source, password),
        ArchiveFormat::Tar => Ok(RawListing {
            entries: list_tar_entries(source.primary_path(), false)?,
            password_required: false,
        }),
        ArchiveFormat::TarGz => Ok(RawListing {
            entries: list_tar_entries(source.primary_path(), true)?,
            password_required: false,
        }),
        ArchiveFormat::Gzip => Ok(RawListing {
            entries: list_gzip_entries(source.primary_path())?,
            password_required: false,
        }),
    }
}

fn list_zip_entries(
    source: &ArchiveSource,
    password: Option<&str>,
) -> Result<RawListing, AppError> {
    let reader = source.open_reader()?;
    let mut archive =
        ZipArchive::new(BufReader::new(reader)).map_err(|_| AppError::corrupt_archive())?;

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

fn list_sevenz_entries(
    source: &ArchiveSource,
    password: Option<&str>,
) -> Result<RawListing, AppError> {
    let reader_source = source.open_reader()?;
    let password = password.map(sevenz_rust2::Password::from);
    let reader = match sevenz_rust2::ArchiveReader::new(
        reader_source,
        password
            .clone()
            .unwrap_or_else(sevenz_rust2::Password::empty),
    ) {
        Ok(reader) => reader,
        Err(error) => {
            let error = map_sevenz_error(error, password.is_some());
            if error.code == ErrorCode::PasswordRequired {
                return Ok(RawListing {
                    entries: Vec::new(),
                    password_required: true,
                });
            }
            return Err(error);
        }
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
            validate_sevenz_password(source, &password)?;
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

fn validate_sevenz_password(
    source: &ArchiveSource,
    password: &sevenz_rust2::Password,
) -> Result<(), AppError> {
    let reader_source = source.open_reader()?;
    let mut reader = sevenz_rust2::ArchiveReader::new(reader_source, password.clone())
        .map_err(|error| map_sevenz_error(error, true))?;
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
        Err(error) => Err(map_sevenz_error(error, true)),
    }
}

pub(crate) fn map_sevenz_error(error: sevenz_rust2::Error, password_provided: bool) -> AppError {
    match error {
        sevenz_rust2::Error::PasswordRequired | sevenz_rust2::Error::MaybeBadPassword(_) => {
            if password_provided {
                AppError::wrong_password()
            } else {
                AppError::password_required()
            }
        }
        // 7z checks the password through a CRC, so a wrong password can surface as a CRC error.
        sevenz_rust2::Error::ChecksumVerificationFailed => {
            if password_provided {
                AppError::wrong_password()
            } else {
                AppError::corrupt_archive()
            }
        }
        _ => AppError::corrupt_archive(),
    }
}

fn list_rar_entries(
    source: &ArchiveSource,
    password: Option<&str>,
) -> Result<RawListing, AppError> {
    let path = source.primary_path();
    File::open(path).map_err(|_| AppError::io_error())?;
    let archive_result = match password {
        Some(password) => rar_rs::ArchiveReader::open_with_password(path, password),
        None => rar_rs::ArchiveReader::open(path),
    };
    let mut archive = match archive_result {
        Ok(archive) => archive,
        Err(error) => {
            let error = map_rar_error(error, password.is_some(), path);
            if error.code == ErrorCode::PasswordRequired {
                return Ok(RawListing {
                    entries: Vec::new(),
                    password_required: true,
                });
            }
            return Err(error);
        }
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

    if password.is_some() {
        if let Some(id) = first_encrypted {
            let mut sink = io::sink();
            archive
                .copy_entry_to_with(id, &mut sink, rar_rs::ReadOptions::default())
                .map_err(|error| map_rar_error(error, true, path))?;
        }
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

pub(crate) fn map_rar_error(
    error: rar_rs::RarError,
    password_provided: bool,
    archive_path: &Path,
) -> AppError {
    match error.code() {
        rar_rs::ErrorCode::WrongPassword | rar_rs::ErrorCode::Encrypted => {
            if password_provided {
                AppError::wrong_password()
            } else {
                AppError::password_required()
            }
        }
        rar_rs::ErrorCode::MissingVolume => match next_rar_part_name(archive_path) {
            Some(name) => AppError::missing_part(&name),
            None => AppError::missing_part_unnamed(),
        },
        _ => AppError::corrupt_archive(),
    }
}

pub(crate) fn map_zip_error(error: ZipError) -> AppError {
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
        Box::new(GzDecoder::new(BufReader::with_capacity(
            STREAM_BUFFER_SIZE,
            file,
        )))
    } else {
        Box::new(BufReader::with_capacity(STREAM_BUFFER_SIZE, file))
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

fn gzip_entry_name(path: &Path) -> Result<String, AppError> {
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
        Err(AppError::corrupt_archive())
    } else {
        Ok(name)
    }
}

fn list_gzip_entries(path: &Path) -> Result<Vec<RawArchiveEntry>, AppError> {
    let file = File::open(path).map_err(|_| AppError::io_error())?;
    let mut decoder = GzDecoder::new(BufReader::with_capacity(STREAM_BUFFER_SIZE, file));
    let mut size = 0u64;
    let mut buffer = [0u8; STREAM_BUFFER_SIZE];
    loop {
        match decoder.read(&mut buffer) {
            Ok(0) => break,
            Ok(read) => size += read as u64,
            Err(_) => return Err(AppError::corrupt_archive()),
        }
    }

    let name = gzip_entry_name(path)?;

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

pub fn read_entry(
    path: &Path,
    entry_path: &str,
    password: Option<&str>,
) -> Result<Vec<u8>, AppError> {
    let source = resolve_archive(path)?;
    let password = normalize_password(password);
    let wanted = normalize_path(entry_path);
    if wanted.is_empty() {
        return Err(AppError::corrupt_archive());
    }
    match source.format {
        ArchiveFormat::Zip => read_zip_entry(&source, &wanted, password),
        ArchiveFormat::SevenZ => read_sevenz_entry(&source, &wanted, password),
        ArchiveFormat::Rar => read_rar_entry(&source, &wanted, password),
        ArchiveFormat::Tar => read_tar_entry(&source, &wanted, false),
        ArchiveFormat::TarGz => read_tar_entry(&source, &wanted, true),
        ArchiveFormat::Gzip => read_gzip_entry(&source, &wanted),
    }
}

fn read_zip_entry(
    source: &ArchiveSource,
    wanted: &str,
    password: Option<&str>,
) -> Result<Vec<u8>, AppError> {
    let reader = source.open_reader()?;
    let mut archive =
        ZipArchive::new(BufReader::new(reader)).map_err(|_| AppError::corrupt_archive())?;
    let mut found = None;
    for index in 0..archive.len() {
        let file = archive
            .by_index_raw(index)
            .map_err(|_| AppError::corrupt_archive())?;
        if file.is_dir() {
            continue;
        }
        let raw_name = file.name_raw();
        let has_utf8_flag = file.get_metadata().flags.as_u16() & UTF8_FLAG != 0;
        let decoded = decode_entry_name(raw_name, has_utf8_flag);
        if normalize_path(&decoded) == wanted {
            found = Some(index);
            break;
        }
    }
    let Some(index) = found else {
        return Err(AppError::corrupt_archive());
    };
    let mut file = match password {
        Some(password) => archive.by_index_decrypt(index, password.as_bytes()),
        None => archive.by_index(index),
    }
    .map_err(map_zip_error)?;
    let mut bytes = Vec::with_capacity(file.size() as usize);
    file.read_to_end(&mut bytes)
        .map_err(|_| AppError::corrupt_archive())?;
    Ok(bytes)
}

fn read_sevenz_entry(
    source: &ArchiveSource,
    wanted: &str,
    password: Option<&str>,
) -> Result<Vec<u8>, AppError> {
    let reader_source = source.open_reader()?;
    let password = password.map(sevenz_rust2::Password::from);
    let mut reader = sevenz_rust2::ArchiveReader::new(
        reader_source,
        password
            .clone()
            .unwrap_or_else(sevenz_rust2::Password::empty),
    )
    .map_err(|error| map_sevenz_error(error, password.is_some()))?;
    let mut found: Option<Vec<u8>> = None;
    let mut read_failure: Option<AppError> = None;
    let result = reader.for_each_entries(|entry, data| {
        if normalize_path(&entry.name) != wanted {
            return Ok(true);
        }
        let mut bytes = Vec::new();
        match data.read_to_end(&mut bytes) {
            Ok(_) => {
                found = Some(bytes);
                Ok(false)
            }
            Err(_) => {
                read_failure = Some(AppError::corrupt_archive());
                Err(sevenz_rust2::Error::Other("entry read failed".into()))
            }
        }
    });
    match result {
        Ok(()) => found.ok_or_else(AppError::corrupt_archive),
        Err(error) => {
            Err(read_failure.unwrap_or_else(|| map_sevenz_error(error, password.is_some())))
        }
    }
}

fn read_rar_entry(
    source: &ArchiveSource,
    wanted: &str,
    password: Option<&str>,
) -> Result<Vec<u8>, AppError> {
    let path = source.primary_path();
    File::open(path).map_err(|_| AppError::io_error())?;
    let archive_result = match password {
        Some(password) => rar_rs::ArchiveReader::open_with_password(path, password),
        None => rar_rs::ArchiveReader::open(path),
    };
    let mut archive =
        archive_result.map_err(|error| map_rar_error(error, password.is_some(), path))?;
    let mut target = None;
    for entry in archive.entries() {
        if entry.is_dir() {
            continue;
        }
        let name = normalize_path(entry.name());
        if name == wanted {
            target = Some(entry.id());
            break;
        }
    }
    let Some(id) = target else {
        return Err(AppError::corrupt_archive());
    };
    let mut bytes = Vec::new();
    archive
        .copy_entry_to_with(id, &mut bytes, rar_rs::ReadOptions::default())
        .map_err(|error| map_rar_error(error, password.is_some(), path))?;
    Ok(bytes)
}

fn read_tar_entry(source: &ArchiveSource, wanted: &str, gzip: bool) -> Result<Vec<u8>, AppError> {
    let path = source.primary_path();
    let file = File::open(path).map_err(|_| AppError::io_error())?;
    let reader: Box<dyn Read> = if gzip {
        Box::new(GzDecoder::new(BufReader::with_capacity(
            STREAM_BUFFER_SIZE,
            file,
        )))
    } else {
        Box::new(BufReader::with_capacity(STREAM_BUFFER_SIZE, file))
    };
    let mut archive = tar::Archive::new(reader);
    let entries = archive.entries().map_err(|_| AppError::corrupt_archive())?;
    for entry_result in entries {
        let mut entry = entry_result.map_err(|_| AppError::corrupt_archive())?;
        if entry.header().entry_type().is_dir() {
            continue;
        }
        let name = entry
            .path()
            .map_err(|_| AppError::corrupt_archive())?
            .to_string_lossy()
            .into_owned();
        if normalize_path(&name) != wanted {
            continue;
        }
        let mut bytes = Vec::new();
        entry
            .read_to_end(&mut bytes)
            .map_err(|_| AppError::corrupt_archive())?;
        return Ok(bytes);
    }
    Err(AppError::corrupt_archive())
}

fn read_gzip_entry(source: &ArchiveSource, wanted: &str) -> Result<Vec<u8>, AppError> {
    let path = source.primary_path();
    if gzip_entry_name(path)? != wanted {
        return Err(AppError::corrupt_archive());
    }
    let file = File::open(path).map_err(|_| AppError::io_error())?;
    let mut decoder = GzDecoder::new(BufReader::with_capacity(STREAM_BUFFER_SIZE, file));
    let mut bytes = Vec::new();
    decoder
        .read_to_end(&mut bytes)
        .map_err(|_| AppError::corrupt_archive())?;
    Ok(bytes)
}

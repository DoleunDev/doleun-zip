use std::collections::HashSet;
use std::fs::{self, File};
use std::io::{self, BufWriter, Read, Write};
use std::num::Wrapping;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::OnceLock;

use flate2::write::DeflateEncoder;
use flate2::Compression;
use serde::{Deserialize, Serialize};

use crate::conflict::{apply_conflict_action, ConflictAction, ConflictPrompt, ConflictResolution};
use crate::error::AppError;

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateZipRequest {
    pub job_id: String,
    pub output_path: String,
    pub sources: Vec<String>,
    #[serde(default)]
    pub password: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateProgress {
    pub job_id: String,
    pub completed: u32,
    pub total: u32,
    pub current_entry: Option<String>,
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
        });
    }
    Ok(())
}

pub fn create_zip_with_conflict<F, C>(
    request: &CreateZipRequest,
    cancel: &AtomicBool,
    on_progress: F,
    mut on_conflict: C,
) -> Result<CreateResult, AppError>
where
    F: FnMut(CreateProgress),
    C: FnMut(ConflictPrompt) -> Result<ConflictResolution, AppError>,
{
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
    if final_output.exists() {
        let prompt = ConflictPrompt {
            job_id: request.job_id.clone(),
            conflicts: vec![final_output.to_string_lossy().into_owned()],
        };
        let resolution = on_conflict(prompt)?;
        if cancel.load(Ordering::SeqCst) || resolution.action == ConflictAction::Skip {
            return Ok(result_for(
                &original_output,
                0,
                CreateStatus::Cancelled,
                None,
            ));
        }
        final_output =
            apply_conflict_action(&original_output, resolution.action, |path| path.exists())
                .unwrap_or_else(|| original_output.clone());
        if final_output.exists() && final_output.is_dir() {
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

    let total = entries.iter().filter(|entry| !entry.is_dir).count() as u32;
    let mut progress = ProgressReporter {
        job_id: request.job_id.clone(),
        total,
        completed: 0,
        on_progress,
    };
    progress.emit(None);

    let outcome = write_archive(
        &temp_path,
        &entries,
        password.as_deref(),
        cancel,
        &mut progress,
    );
    drop(progress);

    match outcome {
        WriteOutcome::Completed => {
            if final_output.exists() && final_output.is_dir() {
                let _ = fs::remove_file(&temp_path);
                return Err(AppError::output_conflict());
            }
            if fs::rename(&temp_path, &final_output).is_err() {
                let _ = fs::remove_file(&temp_path);
                return Err(AppError::save_failed());
            }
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

struct ProgressReporter<F> {
    job_id: String,
    total: u32,
    completed: u32,
    on_progress: F,
}

impl<F: FnMut(CreateProgress)> ProgressReporter<F> {
    fn emit(&mut self, current_entry: Option<String>) {
        (self.on_progress)(CreateProgress {
            job_id: self.job_id.clone(),
            completed: self.completed,
            total: self.total,
            current_entry,
        });
    }
}

enum WriteOutcome {
    Completed,
    Cancelled,
    Failed(AppError),
}

fn write_archive<F: FnMut(CreateProgress)>(
    temp_path: &Path,
    entries: &[PlannedEntry],
    password: Option<&[u8]>,
    cancel: &AtomicBool,
    progress: &mut ProgressReporter<F>,
) -> WriteOutcome {
    let file = match File::create(temp_path) {
        Ok(file) => file,
        Err(_) => return WriteOutcome::Failed(AppError::save_failed()),
    };
    let mut zip = ZipBuilder::new(BufWriter::new(file), password);
    let mut buffer = Vec::new();

    for entry in entries {
        if cancel.load(Ordering::SeqCst) {
            return WriteOutcome::Cancelled;
        }
        let data = if entry.is_dir {
            None
        } else if let Some(path) = &entry.fs_path {
            buffer.clear();
            let mut source = match File::open(path) {
                Ok(source) => source,
                Err(_) => return WriteOutcome::Failed(AppError::io_error()),
            };
            if source.read_to_end(&mut buffer).is_err() {
                return WriteOutcome::Failed(AppError::io_error());
            }
            Some(buffer.as_slice())
        } else {
            None
        };

        if zip
            .add_entry(&entry.archive_name, entry.is_dir, data)
            .is_err()
        {
            return WriteOutcome::Failed(AppError::creation_failed());
        }
        if !entry.is_dir {
            progress.completed += 1;
            progress.emit(Some(entry.archive_name.clone()));
        }
    }

    if cancel.load(Ordering::SeqCst) {
        return WriteOutcome::Cancelled;
    }
    match zip.finish() {
        Ok(mut writer) => {
            if writer.flush().is_err() {
                return WriteOutcome::Failed(AppError::save_failed());
            }
            WriteOutcome::Completed
        }
        Err(_) => WriteOutcome::Failed(AppError::save_failed()),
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

fn crc32_update(crc: u32, byte: u8) -> u32 {
    (crc >> 8) ^ crc_table()[((crc ^ byte as u32) & 0xff) as usize]
}

fn crc32(data: &[u8]) -> u32 {
    let mut crc = 0xffff_ffffu32;
    for &byte in data {
        crc = crc32_update(crc, byte);
    }
    !crc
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
    offset: u32,
    name: Vec<u8>,
}

struct ZipBuilder<W: Write> {
    writer: W,
    offset: u32,
    records: Vec<CentralRecord>,
    password: Option<Vec<u8>>,
}

impl<W: Write> ZipBuilder<W> {
    fn new(writer: W, password: Option<&[u8]>) -> Self {
        Self {
            writer,
            offset: 0,
            records: Vec::new(),
            password: password.map(|value| value.to_vec()),
        }
    }

    fn write_bytes(&mut self, bytes: &[u8]) -> io::Result<()> {
        self.writer.write_all(bytes)?;
        self.offset = self
            .offset
            .checked_add(bytes.len() as u32)
            .ok_or_else(|| io::Error::new(io::ErrorKind::InvalidData, "archive too large"))?;
        Ok(())
    }

    fn add_entry(&mut self, name: &str, is_dir: bool, data: Option<&[u8]>) -> io::Result<()> {
        let mut name = name.replace('\\', "/");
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
        let mut payload = Vec::new();

        if is_dir {
            external_attr = 0x10;
        } else {
            let raw = data.unwrap_or(&[]);
            crc = crc32(raw);
            uncompressed_size = raw.len() as u32;
            let mut encoder = DeflateEncoder::new(Vec::new(), Compression::default());
            encoder.write_all(raw)?;
            let compressed = encoder.finish()?;
            method = 8;
            let mut compressed_bytes = compressed;
            if let Some(password) = &self.password {
                flags |= FLAG_ENCRYPTED;
                let mut keys = ZipCryptoKeys::derive(password);
                let mut header = [0u8; 12];
                for (index, slot) in header.iter_mut().take(11).enumerate() {
                    *slot = self.offset.wrapping_add(index as u32) as u8 ^ 0xa5;
                }
                header[11] = (crc >> 24) as u8;
                payload.reserve(12 + compressed_bytes.len());
                for &byte in &header {
                    payload.push(keys.encrypt_byte(byte));
                }
                for &byte in &compressed_bytes {
                    payload.push(keys.encrypt_byte(byte));
                }
                compressed_bytes.clear();
            } else {
                payload = compressed_bytes;
            }
            compressed_size = payload.len() as u32;
        }

        let offset = self.offset;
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
        self.write_bytes(&payload)?;

        self.records.push(CentralRecord {
            flags,
            method,
            time: 0,
            date: DOS_DATE_1980,
            crc,
            compressed_size,
            uncompressed_size,
            external_attr,
            offset,
            name: name_bytes,
        });
        Ok(())
    }

    fn finish(mut self) -> io::Result<W> {
        let central_offset = self.offset;
        let mut central = Vec::new();
        for record in &self.records {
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
            put_u16(&mut central, 0);
            put_u16(&mut central, 0);
            put_u32(&mut central, record.external_attr);
            put_u32(&mut central, record.offset);
            central.extend_from_slice(&record.name);
        }
        self.write_bytes(&central)?;
        let count = u16::try_from(self.records.len())
            .map_err(|_| io::Error::new(io::ErrorKind::InvalidData, "too many entries"))?;
        let mut end = Vec::with_capacity(22);
        put_u32(&mut end, 0x0605_4b50);
        put_u16(&mut end, 0);
        put_u16(&mut end, 0);
        put_u16(&mut end, count);
        put_u16(&mut end, count);
        put_u32(&mut end, central.len() as u32);
        put_u32(&mut end, central_offset);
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

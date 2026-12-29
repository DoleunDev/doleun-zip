use std::collections::HashMap;
use std::fs::{self, File};
use std::io::{self, Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::sync::Arc;

use crate::archive::ArchiveFormat;
use crate::error::AppError;
use crate::split_zip;

/// 압축 파일을 이루는 실제 경로 목록. 단일 파일은 조각이 하나다.
pub(crate) struct ArchiveSource {
    pub format: ArchiveFormat,
    parts: Vec<PathBuf>,
    zip_overlay: Option<Arc<Vec<u8>>>,
}

impl ArchiveSource {
    fn plain(format: ArchiveFormat, parts: Vec<PathBuf>) -> Self {
        Self {
            format,
            parts,
            zip_overlay: None,
        }
    }

    fn zip(parts: Vec<PathBuf>) -> Result<Self, AppError> {
        let zip_overlay = split_zip::normalize_split_zip(&parts)?;
        Ok(Self {
            format: ArchiveFormat::Zip,
            parts,
            zip_overlay,
        })
    }

    pub(crate) fn primary_path(&self) -> &Path {
        &self.parts[0]
    }

    pub(crate) fn open_reader(&self) -> Result<MultiPartReader, AppError> {
        MultiPartReader::open(&self.parts)
    }

    pub(crate) fn open_zip_reader(&self) -> Result<MultiPartReader, AppError> {
        match &self.zip_overlay {
            Some(overlay) => MultiPartReader::open_with_overlay(&self.parts, overlay.clone()),
            None => MultiPartReader::open(&self.parts),
        }
    }
}

struct DirectoryIndex {
    by_lower: HashMap<String, PathBuf>,
    names: Vec<String>,
}

impl DirectoryIndex {
    fn read(dir: &Path) -> Self {
        let mut by_lower = HashMap::new();
        let mut names = Vec::new();
        if let Ok(entries) = fs::read_dir(dir) {
            for entry in entries.flatten() {
                let Some(name) = entry.file_name().to_str().map(str::to_string) else {
                    continue;
                };
                by_lower.insert(name.to_ascii_lowercase(), entry.path());
                names.push(name);
            }
        }
        Self { by_lower, names }
    }

    fn get(&self, file_name: &str) -> Option<&PathBuf> {
        self.by_lower.get(&file_name.to_ascii_lowercase())
    }
}

pub(crate) fn resolve_archive(path: &Path) -> Result<ArchiveSource, AppError> {
    let name = path
        .file_name()
        .and_then(|name| name.to_str())
        .ok_or_else(AppError::unsupported_format)?;
    let parent = path
        .parent()
        .filter(|parent| !parent.as_os_str().is_empty())
        .unwrap_or_else(|| Path::new("."));

    if let Some((base, number, width)) = parse_rar_part(name) {
        let index = DirectoryIndex::read(parent);
        let parts = rar_parts(&index, &base, number, width)?;
        // RAR은 첫 조각 경로만 넘기면 라이브러리가 나머지 조각을 직접 찾는다.
        return Ok(ArchiveSource::plain(
            ArchiveFormat::Rar,
            vec![parts[0].clone()],
        ));
    }

    if ascii_ends_with(name, ".rar") && parse_rar_part(name).is_none() {
        let index = DirectoryIndex::read(parent);
        let base = &name[..name.len() - 4];
        if let Some(first) = legacy_rar_first_if_present(&index, base)? {
            return Ok(ArchiveSource::plain(ArchiveFormat::Rar, vec![first]));
        }
    }

    if let Some((base, number, width)) = parse_zip_volume(name) {
        let index = DirectoryIndex::read(parent);
        let parts = zip_volume_parts(&index, &base, number, width)?;
        return ArchiveSource::zip(parts);
    }

    if ascii_ends_with(name, ".zip") {
        let base = &name[..name.len() - 4];
        let index = DirectoryIndex::read(parent);
        let first_volume = index
            .names
            .iter()
            .filter_map(|candidate| parse_zip_volume(candidate))
            .find(|(candidate, number, _)| *number == 1 && candidate.eq_ignore_ascii_case(base));
        if let Some((_, _, width)) = first_volume {
            if !base.is_empty() {
                let parts = zip_volume_parts(&index, base, 1, width)?;
                return ArchiveSource::zip(parts);
            }
        }
    }

    if let Some((base, format, number, width)) = parse_numbered_split(name) {
        let index = DirectoryIndex::read(parent);
        let parts = numbered_parts(&index, &base, format, number, width)?;
        return if format == ArchiveFormat::Zip {
            ArchiveSource::zip(parts)
        } else {
            Ok(ArchiveSource::plain(format, parts))
        };
    }

    let format = crate::archive::detect_format(path).ok_or_else(AppError::unsupported_format)?;
    Ok(ArchiveSource::plain(format, vec![path.to_path_buf()]))
}

fn ascii_ends_with(name: &str, suffix: &str) -> bool {
    name.len() >= suffix.len()
        && name.as_bytes()[name.len() - suffix.len()..].eq_ignore_ascii_case(suffix.as_bytes())
}

/// `{base}.part{N}.rar` -> (base, N, digit width)
fn parse_rar_part(name: &str) -> Option<(String, usize, usize)> {
    if !ascii_ends_with(name, ".rar") {
        return None;
    }
    let stem = &name[..name.len() - 4];
    let lower = stem.to_ascii_lowercase();
    let index = lower.rfind(".part")?;
    let tail = &stem[index + 5..];
    if tail.is_empty() || !tail.bytes().all(|byte| byte.is_ascii_digit()) {
        return None;
    }
    let number = tail.parse::<usize>().ok()?;
    if number == 0 {
        return None;
    }
    let base = &stem[..index];
    if base.is_empty() {
        return None;
    }
    Some((base.to_string(), number, tail.len()))
}

/// `{base}.z{N}` -> (base, N, digit width)
fn parse_zip_volume(name: &str) -> Option<(String, usize, usize)> {
    let dot = name.rfind('.')?;
    let extension = &name[dot + 1..];
    if extension.len() < 2 || !extension.as_bytes()[0].eq_ignore_ascii_case(&b'z') {
        return None;
    }
    let digits = &extension[1..];
    if !digits.bytes().all(|byte| byte.is_ascii_digit()) {
        return None;
    }
    let number = digits.parse::<usize>().ok()?;
    if number == 0 {
        return None;
    }
    let base = &name[..dot];
    if base.is_empty() {
        return None;
    }
    Some((base.to_string(), number, digits.len()))
}

/// `{base}.{zip|7z}.{NNN}` -> (base-with-extension, format, N, digit width)
fn parse_numbered_split(name: &str) -> Option<(String, ArchiveFormat, usize, usize)> {
    let dot = name.rfind('.')?;
    let tail = &name[dot + 1..];
    if tail.is_empty() || !tail.bytes().all(|byte| byte.is_ascii_digit()) {
        return None;
    }
    let number = tail.parse::<usize>().ok()?;
    if number == 0 {
        return None;
    }
    let before = &name[..dot];
    let inner_dot = before.rfind('.')?;
    let inner_extension = before[inner_dot + 1..].to_ascii_lowercase();
    let format = match inner_extension.as_str() {
        "zip" => ArchiveFormat::Zip,
        "7z" => ArchiveFormat::SevenZ,
        _ => return None,
    };
    if inner_dot == 0 {
        return None;
    }
    Some((before.to_string(), format, number, tail.len()))
}

fn rar_parts(
    index: &DirectoryIndex,
    base: &str,
    selected_number: usize,
    width: usize,
) -> Result<Vec<PathBuf>, AppError> {
    let max = index
        .names
        .iter()
        .filter_map(|name| parse_rar_part(name))
        .filter(|(candidate, _, _)| candidate.eq_ignore_ascii_case(base))
        .map(|(_, number, _)| number)
        .max()
        .unwrap_or(0)
        .max(selected_number);
    if max == 0 {
        return Err(AppError::missing_part(&rar_part_name(base, 1, width)));
    }
    let mut parts = Vec::with_capacity(max);
    for number in 1..=max {
        let expected = rar_part_name(base, number, width);
        let Some(path) = index.get(&expected) else {
            return Err(AppError::missing_part(&expected));
        };
        parts.push(path.clone());
    }
    Ok(parts)
}

fn rar_part_name(base: &str, number: usize, width: usize) -> String {
    format!("{base}.part{number:0width$}.rar", width = width)
}

fn zip_volume_name(base: &str, number: usize, width: usize) -> String {
    format!("{base}.z{number:0width$}")
}

fn zip_volume_parts(
    index: &DirectoryIndex,
    base: &str,
    selected_number: usize,
    width: usize,
) -> Result<Vec<PathBuf>, AppError> {
    let mut available: HashMap<usize, (PathBuf, usize)> = HashMap::new();
    for name in &index.names {
        if let Some((candidate, number, candidate_width)) = parse_zip_volume(name) {
            if candidate.eq_ignore_ascii_case(base) {
                if let Some(path) = index.get(name) {
                    available.insert(number, (path.clone(), candidate_width));
                }
            }
        }
    }
    let final_name = format!("{base}.zip");
    let Some(final_path) = index.get(&final_name) else {
        return Err(AppError::missing_part(&final_name));
    };
    let max = available
        .keys()
        .copied()
        .max()
        .unwrap_or(0)
        .max(selected_number);
    let width = available
        .iter()
        .min_by_key(|(number, _)| **number)
        .map(|(_, (_, candidate_width))| *candidate_width)
        .unwrap_or(width);
    let mut parts = Vec::with_capacity(max + 1);
    for number in 1..=max {
        let Some((path, _)) = available.get(&number) else {
            let expected = zip_volume_name(base, number, width);
            return Err(AppError::missing_part(&expected));
        };
        parts.push(path.clone());
    }
    parts.push(final_path.clone());
    if let Some(expected_disks) = split_zip::standard_disk_count(&parts) {
        if expected_disks > parts.len() {
            let expected = zip_volume_name(base, parts.len(), width);
            return Err(AppError::missing_part(&expected));
        }
        if expected_disks < parts.len() {
            parts.truncate(expected_disks - 1);
            parts.push(final_path.clone());
        }
    } else if let Some(expected_total) = zip_expected_total(final_path) {
        if total_size(&parts)? < expected_total {
            let missing = zip_volume_name(base, max + 1, width);
            return Err(AppError::missing_part(&missing));
        }
    }
    Ok(parts)
}

fn numbered_parts(
    index: &DirectoryIndex,
    base: &str,
    format: ArchiveFormat,
    selected_number: usize,
    width: usize,
) -> Result<Vec<PathBuf>, AppError> {
    let mut available: HashMap<usize, (PathBuf, usize)> = HashMap::new();
    for name in &index.names {
        if let Some((candidate, candidate_format, number, candidate_width)) =
            parse_numbered_split(name)
        {
            if candidate_format == format && candidate.eq_ignore_ascii_case(base) {
                if let Some(path) = index.get(name) {
                    available.insert(number, (path.clone(), candidate_width));
                }
            }
        }
    }
    let max = available
        .keys()
        .copied()
        .max()
        .unwrap_or(0)
        .max(selected_number);
    let width = available
        .iter()
        .min_by_key(|(number, _)| **number)
        .map(|(_, (_, candidate_width))| *candidate_width)
        .unwrap_or(width);
    let mut parts = Vec::with_capacity(max.max(1));
    for number in 1..=max {
        let Some((path, _)) = available.get(&number) else {
            let expected = format!("{base}.{number:0width$}");
            return Err(AppError::missing_part(&expected));
        };
        parts.push(path.clone());
    }
    if parts.is_empty() {
        let expected = format!("{base}.{number:0width$}", number = 1);
        return Err(AppError::missing_part(&expected));
    }
    if format == ArchiveFormat::SevenZ {
        if let Some(expected_total) = sevenz_expected_total(&parts[0]) {
            if total_size(&parts)? < expected_total {
                let missing = format!("{base}.{number:0width$}", number = max + 1);
                return Err(AppError::missing_part(&missing));
            }
        }
    }
    if format == ArchiveFormat::Zip && !zip_has_eocd(&parts[parts.len() - 1]) {
        let missing = format!("{base}.{number:0width$}", number = max + 1);
        return Err(AppError::missing_part(&missing));
    }
    Ok(parts)
}

fn total_size(parts: &[PathBuf]) -> Result<u64, AppError> {
    let mut total = 0u64;
    for part in parts {
        let size = fs::metadata(part).map_err(|_| AppError::io_error())?.len();
        total = total.saturating_add(size);
    }
    Ok(total)
}

fn sevenz_expected_total(first_part: &Path) -> Option<u64> {
    let mut file = File::open(first_part).ok()?;
    let mut header = [0u8; 32];
    file.read_exact(&mut header).ok()?;
    if header[..6] != [0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c] {
        return None;
    }
    let next_header_offset = u64::from_le_bytes(header[12..20].try_into().ok()?);
    let next_header_size = u64::from_le_bytes(header[20..28].try_into().ok()?);
    Some(
        32u64
            .saturating_add(next_header_offset)
            .saturating_add(next_header_size),
    )
}

fn read_zip_tail(last_part: &Path) -> Option<Vec<u8>> {
    let mut file = File::open(last_part).ok()?;
    let size = file.metadata().ok()?.len();
    let read_len = size.min(65_557) as usize;
    let start = size - read_len as u64;
    file.seek(SeekFrom::Start(start)).ok()?;
    let mut tail = vec![0u8; read_len];
    file.read_exact(&mut tail).ok()?;
    Some(tail)
}

fn zip_has_eocd(last_part: &Path) -> bool {
    read_zip_tail(last_part)
        .map(|tail| {
            tail.windows(4)
                .any(|window| window == [0x50, 0x4b, 0x05, 0x06])
        })
        .unwrap_or(false)
}

fn zip_expected_total(last_part: &Path) -> Option<u64> {
    let tail = read_zip_tail(last_part)?;
    let position = tail
        .windows(4)
        .rposition(|window| window == [0x50, 0x4b, 0x05, 0x06])?;
    if tail.len() < position + 22 {
        return None;
    }
    let disk_number = u16::from_le_bytes(tail[position + 4..position + 6].try_into().ok()?);
    let cd_disk = u16::from_le_bytes(tail[position + 6..position + 8].try_into().ok()?);
    if disk_number != 0 || cd_disk != 0 {
        return None;
    }
    let cd_size = u32::from_le_bytes(tail[position + 12..position + 16].try_into().ok()?);
    let cd_offset = u32::from_le_bytes(tail[position + 16..position + 20].try_into().ok()?);
    if cd_size == u32::MAX || cd_offset == u32::MAX {
        return None;
    }
    let comment_len = u16::from_le_bytes(tail[position + 20..position + 22].try_into().ok()?);
    Some(cd_offset as u64 + cd_size as u64 + 22 + comment_len as u64)
}

/// 구형 RAR(`{base}.rar`, `{base}.r00`...)의 첫 조각이 있으면 조각 누락을 확인하고 돌려준다.
fn legacy_rar_first_if_present(
    index: &DirectoryIndex,
    base: &str,
) -> Result<Option<PathBuf>, AppError> {
    let max = index
        .names
        .iter()
        .filter_map(|name| {
            if ascii_ends_with(name, ".rar") && name.len() > 4 {
                let candidate = &name[..name.len() - 4];
                if candidate.eq_ignore_ascii_case(base) {
                    return Some(1u64);
                }
            }
            legacy_rar_volume_number(name)
                .filter(|(candidate, _)| candidate.eq_ignore_ascii_case(base))
                .map(|(_, number)| number)
        })
        .max()
        .unwrap_or(0);
    if max <= 1 {
        return Ok(None);
    }
    for number in 1..=max {
        let expected = legacy_rar_part_name(base, number);
        if index.get(&expected).is_none() {
            return Err(AppError::missing_part(&expected));
        }
    }
    Ok(index.get(&format!("{base}.rar")).cloned())
}

fn legacy_rar_volume_number(name: &str) -> Option<(String, u64)> {
    let lower = name.to_ascii_lowercase();
    if lower.len() < 5 {
        return None;
    }
    let bytes = lower.as_bytes();
    let dot = bytes.len() - 4;
    if bytes[dot] != b'.' {
        return None;
    }
    let letter = bytes[dot + 1];
    if !(b'r'..=b'z').contains(&letter)
        || !bytes[dot + 2].is_ascii_digit()
        || !bytes[dot + 3].is_ascii_digit()
    {
        return None;
    }
    let number = lower[dot + 2..].parse::<u64>().ok()?;
    let base = &name[..dot];
    if base.is_empty() {
        return None;
    }
    Some((
        base.to_string(),
        2 + u64::from(letter - b'r') * 100 + number,
    ))
}

fn legacy_rar_part_name(base: &str, number: u64) -> String {
    if number <= 1 {
        return format!("{base}.rar");
    }
    let index = number - 2;
    let letter = (b'r' + (index / 100) as u8) as char;
    let suffix = index % 100;
    format!("{base}.{letter}{suffix:02}")
}

/// 분할 RAR의 마지막 조각이 빠졌을 때 다음 조각 이름을 만든다.
pub(crate) fn next_rar_part_name(path: &Path) -> Option<String> {
    let name = path.file_name()?.to_str()?;
    let parent = path
        .parent()
        .filter(|parent| !parent.as_os_str().is_empty())
        .unwrap_or_else(|| Path::new("."));
    let index = DirectoryIndex::read(parent);
    if let Some((base, _number, width)) = parse_rar_part(name) {
        let max = index
            .names
            .iter()
            .filter_map(|candidate| parse_rar_part(candidate))
            .filter(|(candidate, _, _)| candidate.eq_ignore_ascii_case(&base))
            .map(|(_, number, _)| number)
            .max()
            .unwrap_or(1);
        return Some(rar_part_name(&base, max + 1, width));
    }
    let base = if ascii_ends_with(name, ".rar") {
        name[..name.len() - 4].to_string()
    } else {
        legacy_rar_volume_number(name)?.0
    };
    let max = index
        .names
        .iter()
        .filter_map(|candidate| {
            if ascii_ends_with(candidate, ".rar") && candidate.len() > 4 {
                let candidate_base = &candidate[..candidate.len() - 4];
                if candidate_base.eq_ignore_ascii_case(&base) {
                    return Some(1u64);
                }
            }
            legacy_rar_volume_number(candidate)
                .filter(|(candidate_base, _)| candidate_base.eq_ignore_ascii_case(&base))
                .map(|(_, number)| number)
        })
        .max()
        .unwrap_or(0);
    if max <= 1 {
        return None;
    }
    Some(legacy_rar_part_name(&base, max + 1))
}

/// 여러 조각 파일을 하나의 연속된 파일처럼 읽고 찾는다.
pub(crate) struct MultiPartReader {
    files: Vec<File>,
    offsets: Vec<u64>,
    lengths: Vec<u64>,
    data_len: u64,
    overlay: Option<Arc<Vec<u8>>>,
    total: u64,
    position: u64,
    file_position: Option<(usize, u64)>,
}

impl MultiPartReader {
    pub(crate) fn open(parts: &[PathBuf]) -> Result<Self, AppError> {
        Self::open_internal(parts, None)
    }

    pub(crate) fn open_with_overlay(
        parts: &[PathBuf],
        overlay: Arc<Vec<u8>>,
    ) -> Result<Self, AppError> {
        Self::open_internal(parts, Some(overlay))
    }

    fn open_internal(parts: &[PathBuf], overlay: Option<Arc<Vec<u8>>>) -> Result<Self, AppError> {
        let mut files = Vec::with_capacity(parts.len());
        let mut offsets = Vec::with_capacity(parts.len());
        let mut lengths = Vec::with_capacity(parts.len());
        let mut data_len = 0u64;
        for part in parts {
            let file = File::open(part).map_err(|_| AppError::io_error())?;
            let length = file.metadata().map_err(|_| AppError::io_error())?.len();
            files.push(file);
            offsets.push(data_len);
            lengths.push(length);
            data_len += length;
        }
        let overlay_len = overlay
            .as_ref()
            .map(|bytes| bytes.len() as u64)
            .unwrap_or(0);
        Ok(Self {
            files,
            offsets,
            lengths,
            data_len,
            overlay,
            total: data_len + overlay_len,
            position: 0,
            file_position: None,
        })
    }

    fn locate(&self) -> Option<usize> {
        if self.position >= self.data_len {
            return None;
        }
        for index in 0..self.files.len() {
            let start = self.offsets[index];
            let end = start + self.lengths[index];
            if self.position >= start && self.position < end {
                return Some(index);
            }
        }
        None
    }
}

impl Read for MultiPartReader {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        if buf.is_empty() || self.position >= self.total {
            return Ok(0);
        }
        if self.position >= self.data_len {
            let Some(overlay) = self.overlay.as_ref() else {
                return Ok(0);
            };
            let local = (self.position - self.data_len) as usize;
            let want = buf.len().min(overlay.len().saturating_sub(local));
            if want == 0 {
                return Ok(0);
            }
            buf[..want].copy_from_slice(&overlay[local..local + want]);
            self.position += want as u64;
            return Ok(want);
        }
        let Some(index) = self.locate() else {
            return Ok(0);
        };
        let local = self.position - self.offsets[index];
        let available = self.lengths[index] - local;
        let want = buf.len().min(available as usize);
        if self.file_position != Some((index, local)) {
            self.files[index].seek(SeekFrom::Start(local))?;
            self.file_position = Some((index, local));
        }
        match self.files[index].read(&mut buf[..want]) {
            Ok(read) => {
                self.file_position = Some((index, local + read as u64));
                self.position += read as u64;
                Ok(read)
            }
            Err(error) => {
                self.file_position = None;
                Err(error)
            }
        }
    }
}

impl Seek for MultiPartReader {
    fn seek(&mut self, pos: SeekFrom) -> io::Result<u64> {
        let target = match pos {
            SeekFrom::Start(offset) => Some(offset),
            SeekFrom::Current(delta) => {
                if delta >= 0 {
                    self.position.checked_add(delta as u64)
                } else {
                    self.position.checked_sub(delta.unsigned_abs())
                }
            }
            SeekFrom::End(delta) => {
                if delta >= 0 {
                    self.total.checked_add(delta as u64)
                } else {
                    self.total.checked_sub(delta.unsigned_abs())
                }
            }
        };
        let Some(target) = target else {
            return Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                "invalid seek position",
            ));
        };
        self.position = target;
        Ok(target)
    }
}

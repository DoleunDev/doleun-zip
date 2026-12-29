use std::fs;
use std::io::{Read, Seek, SeekFrom};
use std::path::PathBuf;
use std::sync::Arc;

use crate::error::AppError;
use crate::split::MultiPartReader;

const EOCD_SIGNATURE: [u8; 4] = [0x50, 0x4b, 0x05, 0x06];
const ZIP64_EOCD_SIGNATURE: [u8; 4] = [0x50, 0x4b, 0x06, 0x06];
const ZIP64_LOCATOR_SIGNATURE: [u8; 4] = [0x50, 0x4b, 0x06, 0x07];
const CENTRAL_HEADER_SIGNATURE: [u8; 4] = [0x50, 0x4b, 0x01, 0x02];
const ZIP64_EXTRA_ID: u16 = 0x0001;
const EOCD_SEARCH_LIMIT: usize = 65_535 + 22;

#[derive(Debug)]
pub(crate) struct ZipEndRecord {
    pub(crate) disk_index: u32,
    pub(crate) cd_disk: u32,
    pub(crate) entries_total: u64,
    pub(crate) cd_size: u64,
    pub(crate) cd_offset: u64,
    pub(crate) comment: Vec<u8>,
}

fn part_starts(parts: &[PathBuf]) -> Option<Vec<u64>> {
    let mut starts = Vec::with_capacity(parts.len());
    let mut total = 0u64;
    for part in parts {
        let length = fs::metadata(part).ok()?.len();
        starts.push(total);
        total = total.checked_add(length)?;
    }
    Some(starts)
}

pub(crate) fn read_zip_end(parts: &[PathBuf]) -> Option<ZipEndRecord> {
    let starts = part_starts(parts)?;
    let last_length = fs::metadata(parts.last()?).ok()?.len();
    let total = starts.last().copied()?.checked_add(last_length)?;
    if total < 22 {
        return None;
    }

    let mut reader = MultiPartReader::open(parts).ok()?;
    let tail_len = usize::try_from(total.min(EOCD_SEARCH_LIMIT as u64)).ok()?;
    let tail_start = total - tail_len as u64;
    reader.seek(SeekFrom::Start(tail_start)).ok()?;
    let mut tail = vec![0u8; tail_len];
    reader.read_exact(&mut tail).ok()?;

    let mut eocd_position = None;
    for position in (0..=tail.len().saturating_sub(22)).rev() {
        if tail[position..position + 4] != EOCD_SIGNATURE {
            continue;
        }
        let comment_len = u16::from_le_bytes([tail[position + 20], tail[position + 21]]) as usize;
        if position + 22 + comment_len == tail.len() {
            eocd_position = Some(position);
            break;
        }
    }
    let position = eocd_position?;
    let eocd = &tail[position..];

    let mut record = ZipEndRecord {
        disk_index: u32::from(u16::from_le_bytes([eocd[4], eocd[5]])),
        cd_disk: u32::from(u16::from_le_bytes([eocd[6], eocd[7]])),
        entries_total: u64::from(u16::from_le_bytes([eocd[10], eocd[11]])),
        cd_size: u64::from(u32::from_le_bytes(eocd[12..16].try_into().ok()?)),
        cd_offset: u64::from(u32::from_le_bytes(eocd[16..20].try_into().ok()?)),
        comment: eocd[22..].to_vec(),
    };

    let eocd_absolute = tail_start.checked_add(position as u64)?;
    if eocd_absolute >= 20 {
        let mut locator = [0u8; 20];
        reader.seek(SeekFrom::Start(eocd_absolute - 20)).ok()?;
        reader.read_exact(&mut locator).ok()?;
        if locator[..4] == ZIP64_LOCATOR_SIGNATURE {
            let zip64_disk = u32::from_le_bytes(locator[4..8].try_into().ok()?) as usize;
            let zip64_offset = u64::from_le_bytes(locator[8..16].try_into().ok()?);
            if let Some(&disk_start) = starts.get(zip64_disk) {
                let zip64_absolute = disk_start.checked_add(zip64_offset)?;
                if zip64_absolute < total {
                    reader.seek(SeekFrom::Start(zip64_absolute)).ok()?;
                    let mut zip64_record = [0u8; 56];
                    if reader.read_exact(&mut zip64_record).is_ok()
                        && zip64_record[..4] == ZIP64_EOCD_SIGNATURE
                    {
                        let record_size = u64::from_le_bytes(zip64_record[4..12].try_into().ok()?);
                        if record_size >= 44 {
                            record.disk_index =
                                u32::from_le_bytes(zip64_record[16..20].try_into().ok()?);
                            record.cd_disk =
                                u32::from_le_bytes(zip64_record[20..24].try_into().ok()?);
                            record.entries_total =
                                u64::from_le_bytes(zip64_record[32..40].try_into().ok()?);
                            record.cd_size =
                                u64::from_le_bytes(zip64_record[40..48].try_into().ok()?);
                            record.cd_offset =
                                u64::from_le_bytes(zip64_record[48..56].try_into().ok()?);
                        }
                    }
                }
            }
        }
    }

    Some(record)
}

/// 디스크 번호와 디스크 기준 오프셋을 쓰는 표준 분할 ZIP이면 전체 조각 수를 돌려준다.
pub(crate) fn standard_disk_count(parts: &[PathBuf]) -> Option<usize> {
    let end = read_zip_end(parts)?;
    if end.disk_index == 0 && end.cd_disk == 0 {
        return None;
    }
    usize::try_from(end.disk_index).ok()?.checked_add(1)
}

fn corrupt() -> AppError {
    AppError::corrupt_archive()
}

fn read_u16(bytes: &[u8], offset: usize) -> Result<u16, AppError> {
    bytes
        .get(offset..offset + 2)
        .ok_or_else(corrupt)?
        .try_into()
        .map(u16::from_le_bytes)
        .map_err(|_| corrupt())
}

fn read_u32(bytes: &[u8], offset: usize) -> Result<u32, AppError> {
    bytes
        .get(offset..offset + 4)
        .ok_or_else(corrupt)?
        .try_into()
        .map(u32::from_le_bytes)
        .map_err(|_| corrupt())
}

fn take_zip64<'a>(data: &'a [u8], position: &mut usize, len: usize) -> Result<&'a [u8], AppError> {
    let end = position.checked_add(len).ok_or_else(corrupt)?;
    let bytes = data.get(*position..end).ok_or_else(corrupt)?;
    *position = end;
    Ok(bytes)
}

fn rewrite_central_entry(
    header: &[u8],
    name_len: usize,
    extra_len: usize,
    comment_len: usize,
    starts: &[u64],
) -> Result<Vec<u8>, AppError> {
    if header.len() < 46 || header[..4] != CENTRAL_HEADER_SIGNATURE {
        return Err(corrupt());
    }
    let compressed32 = read_u32(header, 20)?;
    let uncompressed32 = read_u32(header, 24)?;
    let disk32 = read_u16(header, 34)?;
    let offset32 = read_u32(header, 42)?;

    let extra_start = 46 + name_len;
    let comment_start = extra_start + extra_len;
    let extra = &header[extra_start..comment_start];

    let mut zip64_data: Option<&[u8]> = None;
    let mut other_extras: Vec<&[u8]> = Vec::new();
    let mut position = 0usize;
    while position < extra.len() {
        if position + 4 > extra.len() {
            return Err(corrupt());
        }
        let id = u16::from_le_bytes([extra[position], extra[position + 1]]);
        let size = u16::from_le_bytes([extra[position + 2], extra[position + 3]]) as usize;
        let end = position + 4 + size;
        if end > extra.len() {
            return Err(corrupt());
        }
        if id == ZIP64_EXTRA_ID {
            if zip64_data.is_some() {
                return Err(corrupt());
            }
            zip64_data = Some(&extra[position + 4..end]);
        } else {
            other_extras.push(&extra[position..end]);
        }
        position = end;
    }

    let data = zip64_data.unwrap_or(&[]);
    let mut zip64_position = 0usize;
    let uncompressed64 = if uncompressed32 == u32::MAX {
        Some(u64::from_le_bytes(
            take_zip64(data, &mut zip64_position, 8)?
                .try_into()
                .map_err(|_| corrupt())?,
        ))
    } else {
        None
    };
    let compressed64 = if compressed32 == u32::MAX {
        Some(u64::from_le_bytes(
            take_zip64(data, &mut zip64_position, 8)?
                .try_into()
                .map_err(|_| corrupt())?,
        ))
    } else {
        None
    };
    let offset_value = if offset32 == u32::MAX {
        u64::from_le_bytes(
            take_zip64(data, &mut zip64_position, 8)?
                .try_into()
                .map_err(|_| corrupt())?,
        )
    } else {
        u64::from(offset32)
    };
    let disk_value = if disk32 == u16::MAX {
        u32::from_le_bytes(
            take_zip64(data, &mut zip64_position, 4)?
                .try_into()
                .map_err(|_| corrupt())?,
        )
    } else {
        u32::from(disk32)
    };

    let disk_index = usize::try_from(disk_value).map_err(|_| corrupt())?;
    let disk_start = *starts.get(disk_index).ok_or_else(corrupt)?;
    let absolute_offset = disk_start.checked_add(offset_value).ok_or_else(corrupt)?;

    let mut fixed = header[..46].to_vec();
    let mut new_zip64 = Vec::new();
    if let Some(value) = uncompressed64 {
        new_zip64.extend_from_slice(&value.to_le_bytes());
    }
    if let Some(value) = compressed64 {
        new_zip64.extend_from_slice(&value.to_le_bytes());
    }
    if absolute_offset > u32::MAX as u64 {
        fixed[42..46].copy_from_slice(&u32::MAX.to_le_bytes());
        new_zip64.extend_from_slice(&absolute_offset.to_le_bytes());
    } else {
        fixed[42..46].copy_from_slice(&(absolute_offset as u32).to_le_bytes());
    }
    fixed[34..36].copy_from_slice(&0u16.to_le_bytes());

    let mut new_extra = Vec::new();
    if !new_zip64.is_empty() {
        let needed = read_u16(&fixed, 6)?;
        if needed < 45 {
            fixed[6..8].copy_from_slice(&45u16.to_le_bytes());
        }
        let zip64_len = u16::try_from(new_zip64.len()).map_err(|_| corrupt())?;
        new_extra.extend_from_slice(&ZIP64_EXTRA_ID.to_le_bytes());
        new_extra.extend_from_slice(&zip64_len.to_le_bytes());
        new_extra.extend_from_slice(&new_zip64);
    }
    for field in other_extras {
        new_extra.extend_from_slice(field);
    }
    let new_extra_len = u16::try_from(new_extra.len()).map_err(|_| corrupt())?;
    fixed[30..32].copy_from_slice(&new_extra_len.to_le_bytes());

    let mut rewritten = Vec::with_capacity(46 + name_len + new_extra.len() + comment_len);
    rewritten.extend_from_slice(&fixed);
    rewritten.extend_from_slice(&header[46..extra_start]);
    rewritten.extend_from_slice(&new_extra);
    rewritten.extend_from_slice(&header[comment_start..comment_start + comment_len]);
    Ok(rewritten)
}

/// 표준 분할 ZIP을 하나의 연속 ZIP처럼 읽을 수 있도록 중앙 디렉터리와 끝 레코드를 다시 만든다.
/// 실제 파일 데이터는 조각을 순서대로 이어 붙인 위치를 그대로 쓰므로 사본을 만들지 않는다.
pub(crate) fn normalize_split_zip(parts: &[PathBuf]) -> Result<Option<Arc<Vec<u8>>>, AppError> {
    let Some(end) = read_zip_end(parts) else {
        return Ok(None);
    };
    if end.disk_index == 0 && end.cd_disk == 0 {
        return Ok(None);
    }

    let starts = part_starts(parts).ok_or_else(AppError::io_error)?;
    let last_length = fs::metadata(parts.last().ok_or_else(corrupt)?)
        .map_err(|_| AppError::io_error())?
        .len();
    let physical_len = starts
        .last()
        .copied()
        .and_then(|start| start.checked_add(last_length))
        .ok_or_else(corrupt)?;

    let cd_disk = usize::try_from(end.cd_disk).map_err(|_| corrupt())?;
    let cd_disk_start = *starts.get(cd_disk).ok_or_else(corrupt)?;
    let cd_start = cd_disk_start
        .checked_add(end.cd_offset)
        .ok_or_else(corrupt)?;
    let cd_end = cd_start.checked_add(end.cd_size).ok_or_else(corrupt)?;
    if cd_end > physical_len {
        return Err(corrupt());
    }
    let cd_len = usize::try_from(end.cd_size).map_err(|_| corrupt())?;
    let mut reader = MultiPartReader::open(parts).map_err(|_| AppError::io_error())?;
    reader
        .seek(SeekFrom::Start(cd_start))
        .map_err(|_| AppError::io_error())?;
    let mut central = vec![0u8; cd_len];
    reader.read_exact(&mut central).map_err(|_| corrupt())?;

    let entry_count = usize::try_from(end.entries_total).map_err(|_| corrupt())?;
    if entry_count > central.len() / 46 {
        return Err(corrupt());
    }
    let mut rewritten_central = Vec::with_capacity(central.len() + 16);
    let mut cursor = 0usize;
    for _ in 0..entry_count {
        if cursor + 46 > central.len() {
            return Err(corrupt());
        }
        let header = &central[cursor..];
        let name_len = read_u16(header, 28)? as usize;
        let extra_len = read_u16(header, 30)? as usize;
        let comment_len = read_u16(header, 32)? as usize;
        let entry_len = 46usize
            .checked_add(name_len)
            .and_then(|len| len.checked_add(extra_len))
            .and_then(|len| len.checked_add(comment_len))
            .ok_or_else(corrupt)?;
        if cursor + entry_len > central.len() {
            return Err(corrupt());
        }
        let entry_header = &central[cursor..cursor + entry_len];
        let rewritten =
            rewrite_central_entry(entry_header, name_len, extra_len, comment_len, &starts)?;
        rewritten_central.extend_from_slice(&rewritten);
        cursor += entry_len;
    }
    if cursor != central.len() {
        return Err(corrupt());
    }

    let cd_offset_out = physical_len;
    let cd_size_out = rewritten_central.len() as u64;
    let total_entries = entry_count as u64;
    let comment = end.comment;
    let needs_zip64 = cd_size_out > u64::from(u32::MAX)
        || cd_offset_out > u64::from(u32::MAX)
        || total_entries >= u64::from(u16::MAX);

    let mut overlay = rewritten_central;
    if needs_zip64 {
        let zip64_offset = cd_offset_out.checked_add(cd_size_out).ok_or_else(corrupt)?;
        overlay.extend_from_slice(&ZIP64_EOCD_SIGNATURE);
        overlay.extend_from_slice(&44u64.to_le_bytes());
        overlay.extend_from_slice(&45u16.to_le_bytes());
        overlay.extend_from_slice(&45u16.to_le_bytes());
        overlay.extend_from_slice(&0u32.to_le_bytes());
        overlay.extend_from_slice(&0u32.to_le_bytes());
        overlay.extend_from_slice(&total_entries.to_le_bytes());
        overlay.extend_from_slice(&total_entries.to_le_bytes());
        overlay.extend_from_slice(&cd_size_out.to_le_bytes());
        overlay.extend_from_slice(&cd_offset_out.to_le_bytes());

        overlay.extend_from_slice(&ZIP64_LOCATOR_SIGNATURE);
        overlay.extend_from_slice(&0u32.to_le_bytes());
        overlay.extend_from_slice(&zip64_offset.to_le_bytes());
        overlay.extend_from_slice(&1u32.to_le_bytes());

        overlay.extend_from_slice(&EOCD_SIGNATURE);
        overlay.extend_from_slice(&0u16.to_le_bytes());
        overlay.extend_from_slice(&0u16.to_le_bytes());
        overlay.extend_from_slice(&u16::MAX.to_le_bytes());
        overlay.extend_from_slice(&u16::MAX.to_le_bytes());
        overlay.extend_from_slice(&u32::MAX.to_le_bytes());
        overlay.extend_from_slice(&u32::MAX.to_le_bytes());
        overlay.extend_from_slice(
            &u16::try_from(comment.len())
                .map_err(|_| corrupt())?
                .to_le_bytes(),
        );
        overlay.extend_from_slice(&comment);
    } else {
        overlay.extend_from_slice(&EOCD_SIGNATURE);
        overlay.extend_from_slice(&0u16.to_le_bytes());
        overlay.extend_from_slice(&0u16.to_le_bytes());
        overlay.extend_from_slice(&(total_entries as u16).to_le_bytes());
        overlay.extend_from_slice(&(total_entries as u16).to_le_bytes());
        overlay.extend_from_slice(&(cd_size_out as u32).to_le_bytes());
        overlay.extend_from_slice(&(cd_offset_out as u32).to_le_bytes());
        overlay.extend_from_slice(
            &u16::try_from(comment.len())
                .map_err(|_| corrupt())?
                .to_le_bytes(),
        );
        overlay.extend_from_slice(&comment);
    }

    Ok(Some(Arc::new(overlay)))
}

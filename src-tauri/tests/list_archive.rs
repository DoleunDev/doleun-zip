use std::fs;
use std::io::Write;
use std::path::PathBuf;

use doleun_zip_lib::commands::list_archive;
use doleun_zip_lib::error::ErrorCode;
use zip::write::SimpleFileOptions;
use zip::ZipWriter;

fn temp_dir(name: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!("doleun_zip_test_{}_{}", name, std::process::id()));
    let _ = fs::remove_dir_all(&dir);
    fs::create_dir_all(&dir).unwrap();
    dir
}

fn write_utf8_zip(path: &PathBuf) {
    let file = fs::File::create(path).unwrap();
    let mut zip = ZipWriter::new(file);
    let stored = SimpleFileOptions::default().compression_method(zip::CompressionMethod::Stored);

    zip.start_file("readme.md", stored).unwrap();
    zip.write_all(b"hello").unwrap();

    zip.add_directory("문서/", stored).unwrap();
    zip.start_file("문서/메모.txt", stored).unwrap();
    zip.write_all("안녕하세요".as_bytes()).unwrap();

    zip.start_file("문서/하위/깊이.txt", stored).unwrap();
    zip.write_all(b"deep").unwrap();

    zip.finish().unwrap();
}

fn crc32(bytes: &[u8]) -> u32 {
    let mut crc = 0xffff_ffffu32;
    for &b in bytes {
        crc ^= b as u32;
        for _ in 0..8 {
            if crc & 1 != 0 {
                crc = (crc >> 1) ^ 0xedb8_8320;
            } else {
                crc >>= 1;
            }
        }
    }
    !crc
}

/// Builds a minimal stored ZIP with a raw filename and chosen general-purpose flags.
fn write_raw_zip(path: &PathBuf, name: &[u8], flags: u16, data: &[u8]) {
    let crc = crc32(data);

    let mut out: Vec<u8> = Vec::new();
    let put16 = |out: &mut Vec<u8>, v: u16| out.extend_from_slice(&v.to_le_bytes());
    let put32 = |out: &mut Vec<u8>, v: u32| out.extend_from_slice(&v.to_le_bytes());

    // Local file header
    put32(&mut out, 0x0403_4b50);
    put16(&mut out, 20);
    put16(&mut out, flags);
    put16(&mut out, 0);
    put16(&mut out, 0);
    put16(&mut out, 0);
    put32(&mut out, crc);
    put32(&mut out, data.len() as u32);
    put32(&mut out, data.len() as u32);
    put16(&mut out, name.len() as u16);
    put16(&mut out, 0);
    out.extend_from_slice(name);
    out.extend_from_slice(data);

    let cd_offset = out.len() as u32;

    // Central directory header
    put32(&mut out, 0x0201_4b50);
    put16(&mut out, 20);
    put16(&mut out, 20);
    put16(&mut out, flags);
    put16(&mut out, 0);
    put16(&mut out, 0);
    put16(&mut out, 0);
    put32(&mut out, crc);
    put32(&mut out, data.len() as u32);
    put32(&mut out, data.len() as u32);
    put16(&mut out, name.len() as u16);
    put16(&mut out, 0);
    put16(&mut out, 0);
    put16(&mut out, 0);
    put16(&mut out, 0);
    put32(&mut out, 0);
    put32(&mut out, 0);
    out.extend_from_slice(name);

    let cd_size = out.len() as u32 - cd_offset;

    // End of central directory
    put32(&mut out, 0x0605_4b50);
    put16(&mut out, 0);
    put16(&mut out, 0);
    put16(&mut out, 1);
    put16(&mut out, 1);
    put32(&mut out, cd_size);
    put32(&mut out, cd_offset);
    put16(&mut out, 0);

    fs::write(path, out).unwrap();
}

fn write_cp949_zip(path: &PathBuf) {
    let name: &[u8] = &[0xC7, 0xD1, 0xB1, 0xDB, b'.', b't', b'x', b't']; // 한글.txt
    write_raw_zip(path, name, 0, b"ok");
}

fn write_utf8_flag_zip(path: &PathBuf) {
    write_raw_zip(path, "한글.txt".as_bytes(), 0x0800, b"ok");
}

#[test]
fn lists_utf8_zip_entries_with_dirs_sizes_and_normalized_paths() {
    let dir = temp_dir("utf8");
    let zip_path = dir.join("sample.zip");
    write_utf8_zip(&zip_path);

    let listing = list_archive(zip_path.to_string_lossy().to_string(), None).unwrap();
    let mut entries = listing.entries;
    entries.sort_by(|a, b| a.path.cmp(&b.path));

    let paths: Vec<&str> = entries.iter().map(|e| e.path.as_str()).collect();
    assert_eq!(
        paths,
        vec!["readme.md", "문서", "문서/메모.txt", "문서/하위/깊이.txt"]
    );

    let doc_dir = entries.iter().find(|e| e.path == "문서").unwrap();
    assert!(doc_dir.is_dir);

    let memo = entries.iter().find(|e| e.path == "문서/메모.txt").unwrap();
    assert!(!memo.is_dir);
    assert_eq!(memo.size, "안녕하세요".len() as u64);

    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn decodes_cp949_korean_file_names_without_utf8_flag() {
    let dir = temp_dir("cp949");
    let zip_path = dir.join("korean.zip");
    write_cp949_zip(&zip_path);

    let listing = list_archive(zip_path.to_string_lossy().to_string(), None).unwrap();
    assert_eq!(listing.entries.len(), 1);
    assert_eq!(listing.entries[0].path, "한글.txt");
    assert_eq!(listing.entries[0].size, 2);
    assert!(!listing.entries[0].is_dir);

    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn decodes_utf8_name_when_language_encoding_flag_is_set() {
    let dir = temp_dir("utf8flag");
    let zip_path = dir.join("utf8-flag.zip");
    write_utf8_flag_zip(&zip_path);

    let listing = list_archive(zip_path.to_string_lossy().to_string(), None).unwrap();
    assert_eq!(listing.entries.len(), 1);
    assert_eq!(listing.entries[0].path, "한글.txt");

    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn serializes_contract_payload_in_camel_case_json() {
    let dir = temp_dir("contract");
    let zip_path = dir.join("sample.zip");
    write_utf8_zip(&zip_path);

    let listing = list_archive(zip_path.to_string_lossy().to_string(), None).unwrap();
    let value = serde_json::to_value(&listing).unwrap();
    let readme = value["entries"]
        .as_array()
        .unwrap()
        .iter()
        .find(|entry| entry["path"] == "readme.md")
        .unwrap();
    assert_eq!(readme["isDir"], false);
    assert_eq!(readme["size"], 5);

    let unsupported_path = dir.join("book.alz");
    fs::write(&unsupported_path, b"ALZ").unwrap();
    let error = list_archive(unsupported_path.to_string_lossy().to_string(), None).unwrap_err();
    let error_value = serde_json::to_value(&error).unwrap();
    assert_eq!(error_value["code"], "unsupported_format");
    assert_eq!(
        error_value["message"],
        "지원하지 않는 압축 형식입니다. ZIP, 7Z, RAR, TAR, GZ 파일을 선택해 주세요."
    );

    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn rejects_unsupported_extension_with_typed_error() {
    let dir = temp_dir("unsupported");
    let path = dir.join("book.alz");
    fs::write(&path, b"ALZ not supported yet").unwrap();

    let err = list_archive(path.to_string_lossy().to_string(), None).unwrap_err();
    assert_eq!(err.code, ErrorCode::UnsupportedFormat);

    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn rejects_corrupt_zip_with_typed_error() {
    let dir = temp_dir("corrupt");
    let path = dir.join("broken.zip");
    fs::write(&path, b"not really a zip").unwrap();

    let err = list_archive(path.to_string_lossy().to_string(), None).unwrap_err();
    assert_eq!(err.code, ErrorCode::CorruptArchive);

    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn rejects_missing_file_with_io_error() {
    let dir = temp_dir("missing");
    let path = dir.join("nope.zip");

    let err = list_archive(path.to_string_lossy().to_string(), None).unwrap_err();
    assert_eq!(err.code, ErrorCode::IoError);

    let _ = fs::remove_dir_all(&dir);
}

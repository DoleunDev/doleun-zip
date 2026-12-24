use std::collections::BTreeSet;
use std::fs::{self, File};
use std::io::{Cursor, Write};
use std::path::{Path, PathBuf};

use doleun_zip_lib::archive::read_entry;
use doleun_zip_lib::error::ErrorCode;
use zip::write::SimpleFileOptions;
use zip::ZipWriter;

const PNG_ONE: &[u8] = &[
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
    0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
];
const PNG_TWO: &[u8] = &[
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0xff, 0xee, 0xdd, 0xcc, 0xbb, 0xaa,
];

fn temp_dir(name: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!(
        "doleun_zip_read_entry_{}_{}",
        name,
        std::process::id()
    ));
    let _ = fs::remove_dir_all(&dir);
    fs::create_dir_all(&dir).unwrap();
    dir
}

fn write_zip(path: &Path, files: &[(&str, &[u8])]) {
    let file = File::create(path).unwrap();
    let mut zip = ZipWriter::new(file);
    let stored = SimpleFileOptions::default().compression_method(zip::CompressionMethod::Stored);
    for (name, data) in files {
        zip.start_file(*name, stored).unwrap();
        zip.write_all(data).unwrap();
    }
    zip.finish().unwrap();
}

fn write_zip_encrypted(path: &Path, password: &str, files: &[(&str, &[u8])]) {
    let file = File::create(path).unwrap();
    let mut zip = ZipWriter::new(file);
    for (name, data) in files {
        let options = SimpleFileOptions::default()
            .compression_method(zip::CompressionMethod::Deflated)
            .with_aes_encryption(zip::AesMode::Aes256, password);
        zip.start_file(*name, options).unwrap();
        zip.write_all(data).unwrap();
    }
    zip.finish().unwrap();
}

fn write_7z(path: &Path, files: &[(&str, &[u8])]) {
    let mut writer = sevenz_rust2::ArchiveWriter::create(path).unwrap();
    for (name, data) in files {
        writer
            .push_archive_entry(
                sevenz_rust2::ArchiveEntry::new_file(name),
                Some(Cursor::new(*data)),
            )
            .unwrap();
    }
    writer.finish().unwrap();
}

fn write_rar(path: &Path, files: &[(&str, &[u8])]) {
    let mut writer = rar_rs::ArchiveWriter::create(path).unwrap();
    for (name, data) in files {
        writer.add_bytes(name, data).unwrap();
    }
    writer.finish().unwrap();
}

fn write_tar(path: &Path, files: &[(&str, &[u8])]) {
    let mut builder = tar::Builder::new(File::create(path).unwrap());
    for (name, data) in files {
        let mut header = tar::Header::new_gnu();
        header.set_size(data.len() as u64);
        header.set_mode(0o644);
        header.set_cksum();
        builder.append_data(&mut header, *name, *data).unwrap();
    }
    builder.into_inner().unwrap();
}

fn write_tar_gz(path: &Path, files: &[(&str, &[u8])]) {
    let encoder =
        flate2::write::GzEncoder::new(File::create(path).unwrap(), flate2::Compression::default());
    let mut builder = tar::Builder::new(encoder);
    for (name, data) in files {
        let mut header = tar::Header::new_gnu();
        header.set_size(data.len() as u64);
        header.set_mode(0o644);
        header.set_cksum();
        builder.append_data(&mut header, *name, *data).unwrap();
    }
    builder.into_inner().unwrap().finish().unwrap();
}

fn split_file(source: &Path, targets: &[PathBuf]) {
    let bytes = fs::read(source).unwrap();
    let chunk = bytes.len().div_ceil(targets.len()).max(1);
    for (index, target) in targets.iter().enumerate() {
        let start = index * chunk;
        let end = if index + 1 == targets.len() {
            bytes.len()
        } else {
            (start + chunk).min(bytes.len())
        };
        fs::write(target, &bytes[start..end]).unwrap();
    }
    fs::remove_file(source).unwrap();
}

fn dir_names(dir: &Path) -> BTreeSet<String> {
    fs::read_dir(dir)
        .unwrap()
        .filter_map(|entry| entry.ok())
        .map(|entry| entry.file_name().to_string_lossy().into_owned())
        .collect()
}

#[test]
fn reads_single_image_bytes_without_extracting_from_supported_formats() {
    let dir = temp_dir("formats");
    let files: &[(&str, &[u8])] = &[
        ("comics/001.png", PNG_ONE),
        ("comics/002.png", PNG_TWO),
        ("notes/readme.txt", b"plain"),
    ];

    let zip = dir.join("book.zip");
    let sevenz = dir.join("book.7z");
    let rar = dir.join("book.rar");
    let tar = dir.join("book.tar");
    let tar_gz = dir.join("book.tar.gz");
    write_zip(&zip, files);
    write_7z(&sevenz, files);
    write_rar(&rar, files);
    write_tar(&tar, files);
    write_tar_gz(&tar_gz, files);

    let before = dir_names(&dir);
    for (label, archive) in [
        ("zip", &zip),
        ("7z", &sevenz),
        ("rar", &rar),
        ("tar", &tar),
        ("tar.gz", &tar_gz),
    ] {
        let one = read_entry(archive, "comics/001.png", None)
            .unwrap_or_else(|error| panic!("{label}: {}", error.message));
        assert_eq!(one, PNG_ONE, "{label}");
        let two = read_entry(archive, "comics/002.png", None)
            .unwrap_or_else(|error| panic!("{label}: {}", error.message));
        assert_eq!(two, PNG_TWO, "{label}");
        let notes = read_entry(archive, "notes/readme.txt", None).unwrap();
        assert_eq!(notes, b"plain", "{label}");
    }
    assert_eq!(dir_names(&dir), before, "reading must not extract files");

    let missing = read_entry(&zip, "comics/999.png", None).unwrap_err();
    assert_eq!(missing.code, ErrorCode::CorruptArchive);

    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn reads_an_image_from_a_split_7z_archive() {
    let dir = temp_dir("split");
    let original = dir.join("split.orig.7z");
    write_7z(
        &original,
        &[("comics/001.png", PNG_ONE), ("comics/002.png", PNG_TWO)],
    );
    let part1 = dir.join("split.7z.001");
    let part2 = dir.join("split.7z.002");
    let part3 = dir.join("split.7z.003");
    split_file(&original, &[part1.clone(), part2, part3]);

    let bytes = read_entry(&part1, "comics/002.png", None).unwrap();
    assert_eq!(bytes, PNG_TWO);

    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn reads_an_image_from_a_password_protected_archive() {
    let dir = temp_dir("password");
    let zip = dir.join("secret.zip");
    write_zip_encrypted(&zip, "open-sesame", &[("comics/001.png", PNG_ONE)]);

    let missing = read_entry(&zip, "comics/001.png", None).unwrap_err();
    assert_eq!(missing.code, ErrorCode::PasswordRequired);

    let wrong = read_entry(&zip, "comics/001.png", Some("wrong")).unwrap_err();
    assert_eq!(wrong.code, ErrorCode::WrongPassword);

    let bytes = read_entry(&zip, "comics/001.png", Some("open-sesame")).unwrap();
    assert_eq!(bytes, PNG_ONE);

    let _ = fs::remove_dir_all(&dir);
}

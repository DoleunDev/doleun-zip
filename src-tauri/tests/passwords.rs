use std::fs::{self, File};
use std::io::{Cursor, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::AtomicBool;

use doleun_zip_lib::commands::list_archive;
use doleun_zip_lib::error::ErrorCode;
use doleun_zip_lib::extract::{extract_archive, ExtractRequest, ExtractStatus};

const PASSWORD: &str = "correct-horse";

fn temp_dir(name: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!(
        "doleun_zip_password_{}_{}",
        name,
        std::process::id()
    ));
    let _ = fs::remove_dir_all(&dir);
    fs::create_dir_all(&dir).unwrap();
    dir
}

fn write_encrypted_zip(path: &Path, password: &str, files: &[(&str, &[u8])]) {
    let file = File::create(path).unwrap();
    let mut writer = zip::ZipWriter::new(file);
    for (name, data) in files {
        let options = zip::write::SimpleFileOptions::default()
            .compression_method(zip::CompressionMethod::Deflated)
            .with_aes_encryption(zip::AesMode::Aes256, password);
        writer.start_file(*name, options).unwrap();
        writer.write_all(data).unwrap();
    }
    writer.finish().unwrap();
}

fn write_encrypted_7z(path: &Path, password: &str, encrypt_header: bool, files: &[(&str, &[u8])]) {
    let mut writer = sevenz_rust2::ArchiveWriter::create(path).unwrap();
    writer.set_content_methods(vec![
        sevenz_rust2::encoder_options::AesEncoderOptions::new(password.into()).into(),
        sevenz_rust2::EncoderMethod::LZMA2.into(),
    ]);
    writer.set_encrypt_header(encrypt_header);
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

fn write_encrypted_rar(
    path: &Path,
    password: &str,
    encrypt_headers: bool,
    files: &[(&str, &[u8])],
) {
    let options = rar_rs::WriterOptions::new()
        .password(password)
        .encrypt_headers(encrypt_headers);
    let mut writer = rar_rs::ArchiveWriter::create_with(path, options).unwrap();
    for (name, data) in files {
        writer.add_bytes(name, data).unwrap();
    }
    writer.finish().unwrap();
}

fn request(archive: &Path, destination: &Path, password: Option<&str>) -> ExtractRequest {
    ExtractRequest {
        job_id: "job-password".to_string(),
        archive_path: archive.to_string_lossy().to_string(),
        destination: destination.to_string_lossy().to_string(),
        entries: None,
        password: password.map(str::to_string),
    }
}

fn create_encrypted_archives(dir: &Path) -> Vec<(&'static str, PathBuf)> {
    let files: &[(&str, &[u8])] = &[("secret.txt", b"top secret")];
    let zip = dir.join("encrypted.zip");
    let sevenz_header = dir.join("encrypted-header.7z");
    let sevenz_content = dir.join("encrypted-content.7z");
    let rar_header = dir.join("encrypted-header.rar");
    let rar_content = dir.join("encrypted-content.rar");
    write_encrypted_zip(&zip, PASSWORD, files);
    write_encrypted_7z(&sevenz_header, PASSWORD, true, files);
    write_encrypted_7z(&sevenz_content, PASSWORD, false, files);
    write_encrypted_rar(&rar_header, PASSWORD, true, files);
    write_encrypted_rar(&rar_content, PASSWORD, false, files);
    vec![
        ("ZIP", zip),
        ("7Z header", sevenz_header),
        ("7Z content", sevenz_content),
        ("RAR header", rar_header),
        ("RAR content", rar_content),
    ]
}

#[test]
fn lists_password_protected_archives_and_rejects_missing_or_wrong_passwords() {
    let dir = temp_dir("list");
    let archives = create_encrypted_archives(&dir);

    for (label, archive) in &archives {
        let listing = list_archive(archive.to_string_lossy().to_string(), None).unwrap();
        assert!(listing.password_required, "archive: {label}");

        let wrong = list_archive(
            archive.to_string_lossy().to_string(),
            Some("wrong".to_string()),
        )
        .unwrap_err();
        assert_eq!(wrong.code, ErrorCode::WrongPassword, "archive: {label}");
        assert!(wrong.message.contains("비밀번호"), "archive: {label}");

        let correct = list_archive(
            archive.to_string_lossy().to_string(),
            Some(PASSWORD.to_string()),
        )
        .unwrap();
        assert!(!correct.password_required, "archive: {label}");
        let paths: Vec<&str> = correct.entries.iter().map(|e| e.path.as_str()).collect();
        assert_eq!(paths, vec!["secret.txt"], "archive: {label}");
    }

    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn extracts_password_protected_archives_with_the_correct_password() {
    let dir = temp_dir("extract");
    let archives = create_encrypted_archives(&dir);
    let cancel = AtomicBool::new(false);

    for (label, archive) in &archives {
        let missing_dest = dir.join(format!("missing-{}", label.replace(' ', "-")));
        let missing = extract_archive(&request(archive, &missing_dest, None), &cancel, |_| {});
        assert_eq!(
            missing.unwrap_err().code,
            ErrorCode::PasswordRequired,
            "archive: {label}"
        );

        let wrong_dest = dir.join(format!("wrong-{}", label.replace(' ', "-")));
        let wrong = extract_archive(
            &request(archive, &wrong_dest, Some("wrong")),
            &cancel,
            |_| {},
        );
        assert_eq!(
            wrong.unwrap_err().code,
            ErrorCode::WrongPassword,
            "archive: {label}"
        );
        assert!(!wrong_dest.join("secret.txt").exists());

        let dest = dir.join(format!("dest-{}", label.replace(' ', "-")));
        let result =
            extract_archive(&request(archive, &dest, Some(PASSWORD)), &cancel, |_| {}).unwrap();
        assert_eq!(result.status, ExtractStatus::Completed, "archive: {label}");
        assert_eq!(result.extracted_count, 1, "archive: {label}");
        assert_eq!(
            fs::read(dest.join("secret.txt")).unwrap(),
            b"top secret",
            "archive: {label}"
        );
    }

    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn extracts_multiple_encrypted_zip_entries_in_parallel() {
    let dir = temp_dir("extract-many-zip");
    let zip = dir.join("many-encrypted.zip");
    let expected: Vec<(String, Vec<u8>)> = (0..12u64)
        .map(|index| {
            let size = 16 * 1024 + (index as usize * 1777 % (48 * 1024));
            let data = (0..size)
                .map(|position| ((position as u64 * 31 + index) % 251) as u8)
                .collect();
            (format!("secret/file-{index:02}.bin"), data)
        })
        .collect();
    let files: Vec<(&str, &[u8])> = expected
        .iter()
        .map(|(name, data)| (name.as_str(), data.as_slice()))
        .collect();
    write_encrypted_zip(&zip, PASSWORD, &files);
    let dest = dir.join("dest");
    let cancel = AtomicBool::new(false);

    let result = extract_archive(&request(&zip, &dest, Some(PASSWORD)), &cancel, |_| {}).unwrap();

    assert_eq!(result.status, ExtractStatus::Completed);
    assert_eq!(result.extracted_count, expected.len() as u32);
    for (name, data) in &expected {
        assert_eq!(fs::read(dest.join(name)).unwrap(), *data, "entry: {name}");
    }

    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn distinguishes_wrong_password_from_corrupt_archive_errors() {
    let dir = temp_dir("errors");
    let encrypted = dir.join("encrypted.zip");
    write_encrypted_zip(&encrypted, PASSWORD, &[("secret.txt", b"data")]);
    let broken = dir.join("broken.zip");
    fs::write(&broken, b"not a zip").unwrap();

    let wrong = list_archive(
        encrypted.to_string_lossy().to_string(),
        Some("wrong".to_string()),
    )
    .unwrap_err();
    let corrupt = list_archive(broken.to_string_lossy().to_string(), None).unwrap_err();
    assert_eq!(wrong.code, ErrorCode::WrongPassword);
    assert_eq!(corrupt.code, ErrorCode::CorruptArchive);
    assert_ne!(wrong.message, corrupt.message);

    let _ = fs::remove_dir_all(&dir);
}

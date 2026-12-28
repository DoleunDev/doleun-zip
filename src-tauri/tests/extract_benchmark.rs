use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::AtomicBool;
use std::time::Instant;

use doleun_zip_lib::create::{create_zip_with_conflict, CreateStatus, CreateZipRequest};
use doleun_zip_lib::extract::{extract_archive, ExtractRequest, ExtractStatus};

fn pattern_bytes(size: usize, seed: u64) -> Vec<u8> {
    let mut state = seed | 1;
    let mut bytes = Vec::with_capacity(size);
    for index in 0..size {
        state ^= state << 13;
        state ^= state >> 7;
        state ^= state << 17;
        if index % 3 == 0 {
            bytes.push(b'a' + ((state >> 8) as u8 % 26));
        } else {
            bytes.push((state >> 16) as u8);
        }
    }
    bytes
}

fn fixture_dir() -> PathBuf {
    std::env::temp_dir().join("doleun_zip_extract_benchmark_fixture")
}

fn ensure_fixture(zip: &Path) {
    if zip.exists() {
        return;
    }
    let source_root = fixture_dir().join("source");
    let _ = fs::remove_dir_all(&source_root);
    let small_dir = source_root.join("small");
    let large_dir = source_root.join("large");
    fs::create_dir_all(&small_dir).unwrap();
    fs::create_dir_all(&large_dir).unwrap();
    for index in 0..300u64 {
        fs::write(
            small_dir.join(format!("file-{index:03}.bin")),
            pattern_bytes(64 * 1024, index + 1),
        )
        .unwrap();
    }
    for index in 0..3u64 {
        fs::write(
            large_dir.join(format!("large-{index}.bin")),
            pattern_bytes(48 * 1024 * 1024, 10_000 + index),
        )
        .unwrap();
    }
    let request = CreateZipRequest {
        job_id: "bench-create".to_string(),
        output_path: zip.to_string_lossy().to_string(),
        sources: vec![
            small_dir.to_string_lossy().to_string(),
            large_dir.to_string_lossy().to_string(),
        ],
        password: None,
    };
    let cancel = AtomicBool::new(false);
    let result =
        create_zip_with_conflict(&request, &cancel, |_| {}, |_| panic!("no conflict")).unwrap();
    assert_eq!(result.status, CreateStatus::Completed);
    let _ = fs::remove_dir_all(&source_root);
}

#[test]
#[ignore = "manual performance benchmark"]
fn benchmark_zip_extraction_standard_set() {
    let fixture = fixture_dir();
    fs::create_dir_all(&fixture).unwrap();
    let zip = fixture.join("standard.zip");
    ensure_fixture(&zip);
    let bytes = fs::metadata(&zip).unwrap().len();
    println!("fixture: {} ({} bytes)", zip.display(), bytes);

    let dest_root = fixture.join("dest");
    let cancel = AtomicBool::new(false);
    let runs = 5usize;
    let mut timings = Vec::new();
    for run in 0..=runs {
        let dest = dest_root.join(format!("run-{run}"));
        let _ = fs::remove_dir_all(&dest);
        let request = ExtractRequest {
            job_id: "bench-extract".to_string(),
            archive_path: zip.to_string_lossy().to_string(),
            destination: dest.to_string_lossy().to_string(),
            entries: None,
            password: None,
        };
        let started = Instant::now();
        let result = extract_archive(&request, &cancel, |_| {}).unwrap();
        let elapsed = started.elapsed();
        assert_eq!(result.status, ExtractStatus::Completed);
        assert_eq!(result.extracted_count, 303);
        if run == 0 {
            println!("warmup: {:.3}s", elapsed.as_secs_f64());
        } else {
            timings.push(elapsed);
            println!("run {run}: {:.4}s", elapsed.as_secs_f64());
        }
        let _ = fs::remove_dir_all(&dest);
    }
    timings.sort();
    let median = timings[timings.len() / 2];
    println!("median: {:.4}s", median.as_secs_f64());
}

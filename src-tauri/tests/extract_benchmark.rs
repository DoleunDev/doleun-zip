use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::AtomicBool;
use std::time::{Duration, Instant};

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

fn standard_fixture_dir() -> PathBuf {
    std::env::temp_dir().join("doleun_zip_performance_fixture")
}

fn ensure_standard_sources(root: &Path) -> (PathBuf, PathBuf) {
    let small_dir = root.join("source").join("small");
    let large_dir = root.join("source").join("large");
    if small_dir.is_dir() && large_dir.is_dir() {
        return (small_dir, large_dir);
    }
    let _ = fs::remove_dir_all(root.join("source"));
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
    (small_dir, large_dir)
}

fn create_request(job_id: &str, output: &Path, sources: &[&Path]) -> CreateZipRequest {
    CreateZipRequest {
        job_id: job_id.to_string(),
        output_path: output.to_string_lossy().to_string(),
        sources: sources
            .iter()
            .map(|path| path.to_string_lossy().to_string())
            .collect(),
        password: None,
    }
}

fn extract_request(archive: &Path, destination: &Path) -> ExtractRequest {
    ExtractRequest {
        job_id: "bench-extract".to_string(),
        archive_path: archive.to_string_lossy().to_string(),
        destination: destination.to_string_lossy().to_string(),
        entries: None,
        password: None,
    }
}

fn ensure_standard_zip(zip: &Path) {
    if zip.exists() {
        return;
    }
    let root = standard_fixture_dir();
    let (small_dir, large_dir) = ensure_standard_sources(&root);
    let request = create_request("bench-fixture", zip, &[&small_dir, &large_dir]);
    let cancel = AtomicBool::new(false);
    let result = create_zip_with_conflict(
        &request,
        &cancel,
        |_| {},
        |_| panic!("no conflict expected"),
    )
    .unwrap();
    assert_eq!(result.status, CreateStatus::Completed);
}

fn benchmark_runs() -> usize {
    std::env::var("DOLEUN_BENCH_RUNS")
        .ok()
        .and_then(|value| value.parse().ok())
        .filter(|value: &usize| *value > 0)
        .unwrap_or(5)
}

fn print_summary(label: &str, warmup: Option<Duration>, timings: &mut [Duration]) {
    if let Some(warmup) = warmup {
        println!("{label} warmup: {:.4}s", warmup.as_secs_f64());
    }
    timings.sort();
    for (index, timing) in timings.iter().enumerate() {
        println!("{label} run {}: {:.4}s", index + 1, timing.as_secs_f64());
    }
    let median = timings[timings.len() / 2];
    println!("{label} median: {:.4}s", median.as_secs_f64());
}

#[test]
#[ignore = "manual performance benchmark"]
fn benchmark_zip_creation_standard_set() {
    let root = standard_fixture_dir();
    fs::create_dir_all(&root).unwrap();
    let (small_dir, large_dir) = ensure_standard_sources(&root);
    let output = root.join("created.zip");
    let runs = benchmark_runs();
    let cancel = AtomicBool::new(false);
    let mut timings = Vec::new();
    let mut warmup = None;
    for run in 0..=runs {
        let _ = fs::remove_file(&output);
        let request = create_request("bench-create", &output, &[&small_dir, &large_dir]);
        let started = Instant::now();
        let result = create_zip_with_conflict(
            &request,
            &cancel,
            |_| {},
            |_| panic!("no conflict expected"),
        )
        .unwrap();
        let elapsed = started.elapsed();
        assert_eq!(result.status, CreateStatus::Completed);
        assert_eq!(result.added_count, 303);
        if run == 0 {
            warmup = Some(elapsed);
        } else {
            timings.push(elapsed);
        }
    }
    let bytes = fs::metadata(&output).unwrap().len();
    println!("standard zip output: {bytes} bytes");
    let _ = fs::remove_file(&output);
    print_summary("standard create", warmup, &mut timings);
}

#[test]
#[ignore = "manual performance benchmark"]
fn benchmark_zip_extraction_standard_set() {
    let root = standard_fixture_dir();
    fs::create_dir_all(&root).unwrap();
    let zip = root.join("standard.zip");
    ensure_standard_zip(&zip);
    println!(
        "standard fixture: {} ({} bytes)",
        zip.display(),
        fs::metadata(&zip).unwrap().len()
    );
    let dest_root = root.join("dest");
    let cancel = AtomicBool::new(false);
    let runs = benchmark_runs();
    let mut timings = Vec::new();
    let mut warmup = None;
    for run in 0..=runs {
        let dest = dest_root.join(format!("run-{run}"));
        let _ = fs::remove_dir_all(&dest);
        let request = extract_request(&zip, &dest);
        let started = Instant::now();
        let result = extract_archive(&request, &cancel, |_| {}).unwrap();
        let elapsed = started.elapsed();
        assert_eq!(result.status, ExtractStatus::Completed);
        assert_eq!(result.extracted_count, 303);
        if run == 0 {
            warmup = Some(elapsed);
        } else {
            timings.push(elapsed);
        }
        let _ = fs::remove_dir_all(&dest);
    }
    print_summary("standard extract", warmup, &mut timings);
}

#[test]
#[ignore = "manual performance benchmark"]
fn benchmark_create_folder() {
    let Ok(folder) = std::env::var("DOLEUN_BENCH_FOLDER") else {
        println!("DOLEUN_BENCH_FOLDER is not set; skipping folder creation benchmark");
        return;
    };
    let folder = PathBuf::from(folder);
    assert!(folder.exists(), "benchmark folder not found: {folder:?}");
    let output = std::env::var("DOLEUN_BENCH_OUTPUT")
        .map(PathBuf::from)
        .unwrap_or_else(|_| std::env::temp_dir().join("doleun_zip_performance_real.zip"));
    if let Some(parent) = output.parent() {
        fs::create_dir_all(parent).unwrap();
    }
    let runs = benchmark_runs();
    let cancel = AtomicBool::new(false);
    let mut timings = Vec::new();
    let mut warmup = None;
    for run in 0..=runs {
        let _ = fs::remove_file(&output);
        let request = create_request("bench-create-folder", &output, &[&folder]);
        let started = Instant::now();
        let result = create_zip_with_conflict(
            &request,
            &cancel,
            |_| {},
            |_| panic!("no conflict expected"),
        )
        .unwrap();
        let elapsed = started.elapsed();
        assert_eq!(result.status, CreateStatus::Completed);
        if run == 0 {
            warmup = Some(elapsed);
            println!("folder create warmup: {:.4}s", elapsed.as_secs_f64());
        } else {
            timings.push(elapsed);
        }
    }
    let bytes = fs::metadata(&output).unwrap().len();
    println!("folder zip output: {} ({} bytes)", output.display(), bytes);
    print_summary("folder create", warmup, &mut timings);
}

#[test]
#[ignore = "manual performance benchmark"]
fn benchmark_extract_folder() {
    let Ok(zip) = std::env::var("DOLEUN_BENCH_ZIP") else {
        println!("DOLEUN_BENCH_ZIP is not set; skipping folder extraction benchmark");
        return;
    };
    let zip = PathBuf::from(zip);
    assert!(zip.is_file(), "benchmark zip not found: {zip:?}");
    let dest_root = std::env::var("DOLEUN_BENCH_DEST")
        .map(PathBuf::from)
        .unwrap_or_else(|_| std::env::temp_dir().join("doleun_zip_performance_extract"));
    fs::create_dir_all(&dest_root).unwrap();
    let runs = benchmark_runs();
    let cancel = AtomicBool::new(false);
    let mut timings = Vec::new();
    let mut warmup = None;
    let mut expected_count = None;
    for run in 0..=runs {
        let dest = dest_root.join(format!("run-{run}"));
        let _ = fs::remove_dir_all(&dest);
        let request = extract_request(&zip, &dest);
        let started = Instant::now();
        let result = extract_archive(&request, &cancel, |_| {}).unwrap();
        let elapsed = started.elapsed();
        assert_eq!(result.status, ExtractStatus::Completed);
        match expected_count {
            Some(count) => assert_eq!(result.extracted_count, count),
            None => expected_count = Some(result.extracted_count),
        }
        if run == 0 {
            warmup = Some(elapsed);
            println!("folder extract warmup: {:.4}s", elapsed.as_secs_f64());
        } else {
            timings.push(elapsed);
        }
        let _ = fs::remove_dir_all(&dest);
    }
    println!("folder extract entries: {}", expected_count.unwrap_or(0));
    print_summary("folder extract", warmup, &mut timings);
}

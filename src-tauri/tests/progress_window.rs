use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc;
use std::sync::Arc;
use std::time::Duration;

use doleun_zip_lib::commands::JobRegistry;
use doleun_zip_lib::conflict::{ConflictAction, ConflictResolution};
use doleun_zip_lib::launch::{
    parse_launch_args, plan_launch, progress_window_spec, LaunchAction, LaunchPlan, LaunchRequest,
    ProgressRegistry,
};

fn args(items: &[&str]) -> Vec<String> {
    std::iter::once("Doleun_Zip.exe".to_string())
        .chain(items.iter().map(|item| item.to_string()))
        .collect()
}

fn request(action: LaunchAction, paths: &[&str]) -> LaunchRequest {
    LaunchRequest {
        action,
        paths: paths.iter().map(|path| path.to_string()).collect(),
    }
}

#[test]
fn extract_here_launch_opens_only_a_progress_window() {
    let parsed = parse_launch_args(&args(&[
        "--extract-here",
        r"C:\Users\tester\Downloads\만화.zip",
    ]));
    assert_eq!(
        plan_launch(parsed),
        LaunchPlan::Progress(vec![request(
            LaunchAction::ExtractHere,
            &[r"C:\Users\tester\Downloads\만화.zip"]
        )])
    );
}

#[test]
fn extract_each_launch_opens_only_a_progress_window() {
    let parsed = parse_launch_args(&args(&[
        "--extract-each",
        r"C:\Users\tester\Downloads\만화.zip",
    ]));
    assert_eq!(
        plan_launch(parsed),
        LaunchPlan::Progress(vec![request(
            LaunchAction::ExtractEach,
            &[r"C:\Users\tester\Downloads\만화.zip"]
        )])
    );
}

#[test]
fn extract_each_splits_multiple_archives_into_separate_progress_requests() {
    let parsed = parse_launch_args(&args(&[
        "--extract-each",
        r"C:\Users\tester\Downloads\첫.zip",
        r"C:\Users\tester\Downloads\둘.7z",
    ]));
    assert_eq!(
        plan_launch(parsed),
        LaunchPlan::Progress(vec![
            request(
                LaunchAction::ExtractEach,
                &[r"C:\Users\tester\Downloads\첫.zip"]
            ),
            request(
                LaunchAction::ExtractEach,
                &[r"C:\Users\tester\Downloads\둘.7z"]
            ),
        ])
    );
}

#[test]
fn regular_open_launch_stays_in_the_main_window() {
    let parsed = parse_launch_args(&args(&[r"C:\Users\tester\Downloads\만화.zip"]));
    assert_eq!(
        plan_launch(parsed),
        LaunchPlan::Main(Some(request(
            LaunchAction::Open,
            &[r"C:\Users\tester\Downloads\만화.zip"]
        )))
    );
    assert_eq!(plan_launch(None), LaunchPlan::Main(None));
}

#[test]
fn progress_window_is_titled_small_and_always_on_top() {
    let spec = progress_window_spec();
    assert_eq!(spec.title, "Doleun_Zip");
    assert_eq!(spec.width, 400.0);
    assert_eq!(spec.height, 180.0);
    assert!(spec.always_on_top);
    assert!(!spec.resizable);
}

#[test]
fn extract_each_splits_three_selected_archives_into_three_progress_requests() {
    let parsed = parse_launch_args(&args(&[
        "--extract-each",
        r"C:\Users\tester\Downloads\첫.zip",
        r"C:\Users\tester\Downloads\둘.7z",
        r"C:\Users\tester\Downloads\셋.rar",
    ]));
    assert_eq!(
        plan_launch(parsed),
        LaunchPlan::Progress(vec![
            request(
                LaunchAction::ExtractEach,
                &[r"C:\Users\tester\Downloads\첫.zip"]
            ),
            request(
                LaunchAction::ExtractEach,
                &[r"C:\Users\tester\Downloads\둘.7z"]
            ),
            request(
                LaunchAction::ExtractEach,
                &[r"C:\Users\tester\Downloads\셋.rar"]
            ),
        ])
    );
}

#[test]
fn progress_registry_keeps_requests_separate_per_window_label() {
    let registry = ProgressRegistry::default();
    let first_label = registry.next_label();
    let second_label = registry.next_label();
    assert_ne!(first_label, second_label);
    assert!(first_label.starts_with("progress-"));

    let first = request(LaunchAction::ExtractHere, &[r"C:\Downloads\첫.zip"]);
    let second = request(LaunchAction::ExtractEach, &[r"C:\Downloads\둘.zip"]);
    registry.register(&first_label, first.clone());
    registry.register(&second_label, second.clone());

    assert_eq!(registry.get(&first_label), Some(first));
    assert_eq!(registry.get(&second_label), Some(second.clone()));

    registry.remove(&first_label);
    assert_eq!(registry.get(&first_label), None);
    assert_eq!(registry.get(&second_label), Some(second));
}

#[test]
fn parallel_jobs_in_the_same_registry_cancel_independently() {
    let jobs = JobRegistry::default();
    let cancel_a = Arc::new(AtomicBool::new(false));
    let cancel_b = Arc::new(AtomicBool::new(false));
    let (tx_a, rx_a) = mpsc::channel();
    let (tx_b, rx_b) = mpsc::channel();
    jobs.register("job-a", cancel_a.clone(), tx_a);
    jobs.register("job-b", cancel_b.clone(), tx_b);

    jobs.cancel("job-a");

    assert!(cancel_a.load(Ordering::SeqCst));
    assert!(!cancel_b.load(Ordering::SeqCst));

    let overwrite = ConflictResolution {
        action: ConflictAction::Overwrite,
        apply_all: true,
    };
    jobs.resolve_conflict("job-b", overwrite).unwrap();
    assert_eq!(
        rx_b.recv_timeout(Duration::from_secs(1)).unwrap(),
        overwrite
    );
    assert!(rx_a.try_recv().is_err());

    jobs.unregister("job-a");
    assert!(jobs
        .resolve_conflict(
            "job-a",
            ConflictResolution {
                action: ConflictAction::Skip,
                apply_all: false,
            }
        )
        .is_err());
    let skip = ConflictResolution {
        action: ConflictAction::Skip,
        apply_all: false,
    };
    jobs.resolve_conflict("job-b", skip).unwrap();
    assert_eq!(rx_b.recv_timeout(Duration::from_secs(1)).unwrap(), skip);
}

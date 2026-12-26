use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc;
use std::sync::Arc;
use std::time::Duration;

use doleun_zip_lib::commands::JobRegistry;
use doleun_zip_lib::conflict::{ConflictAction, ConflictResolution};
use doleun_zip_lib::launch::{
    parse_launch_args, plan_launch, progress_window_positions, progress_window_spec,
    CreateZipBatch, LaunchAction, LaunchPlan, LaunchRequest, ProgressRegistry, WorkArea,
    PROGRESS_WINDOW_OUTER_HEIGHT, PROGRESS_WINDOW_OUTER_WIDTH,
};
use doleun_zip_lib::settings::{window_background_color, ThemePreference};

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
fn create_zip_launch_opens_one_progress_window_with_all_selected_paths() {
    let parsed = parse_launch_args(&args(&[
        "--create-zip",
        r"C:\Users\tester\Downloads\만화",
        r"C:\Users\tester\Downloads\메모.txt",
    ]));
    assert_eq!(
        plan_launch(parsed),
        LaunchPlan::Progress(vec![request(
            LaunchAction::CreateZip,
            &[
                r"C:\Users\tester\Downloads\만화",
                r"C:\Users\tester\Downloads\메모.txt"
            ]
        )])
    );
}

#[test]
fn create_zip_launch_opens_a_progress_window_for_a_single_path() {
    let parsed = parse_launch_args(&args(&["--create-zip", r"C:\Users\tester\Downloads\만화"]));
    assert_eq!(
        plan_launch(parsed),
        LaunchPlan::Progress(vec![request(
            LaunchAction::CreateZip,
            &[r"C:\Users\tester\Downloads\만화"]
        )])
    );
}

#[test]
fn create_zip_requests_from_separate_launches_are_batched_into_one_request() {
    let batch = CreateZipBatch::default();
    assert!(batch.push(vec![r"C:\Users\tester\Downloads\첫".to_string()]));
    assert!(!batch.push(vec![
        r"C:\Users\tester\Downloads\둘".to_string(),
        r"C:\users\tester\downloads\첫".to_string(),
    ]));
    assert_eq!(
        batch.take(),
        vec![
            r"C:\Users\tester\Downloads\첫".to_string(),
            r"C:\Users\tester\Downloads\둘".to_string()
        ]
    );
    assert!(batch.push(vec![r"C:\Users\tester\Downloads\셋".to_string()]));
    assert_eq!(
        batch.take(),
        vec![r"C:\Users\tester\Downloads\셋".to_string()]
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
fn window_background_matches_the_resolved_theme() {
    assert_eq!(
        window_background_color(ThemePreference::Light, true),
        tauri::window::Color(246, 246, 247, 255)
    );
    assert_eq!(
        window_background_color(ThemePreference::Dark, false),
        tauri::window::Color(8, 9, 10, 255)
    );
    assert_eq!(
        window_background_color(ThemePreference::System, true),
        tauri::window::Color(8, 9, 10, 255)
    );
    assert_eq!(
        window_background_color(ThemePreference::System, false),
        tauri::window::Color(246, 246, 247, 255)
    );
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

fn rects_overlap(first: (f64, f64), second: (f64, f64)) -> bool {
    let first_x = first.0;
    let first_y = first.1;
    let second_x = second.0;
    let second_y = second.1;
    first_x < second_x + PROGRESS_WINDOW_OUTER_WIDTH
        && second_x < first_x + PROGRESS_WINDOW_OUTER_WIDTH
        && first_y < second_y + PROGRESS_WINDOW_OUTER_HEIGHT
        && second_y < first_y + PROGRESS_WINDOW_OUTER_HEIGHT
}

#[test]
fn progress_windows_tile_without_overlap_within_the_work_area() {
    let area = WorkArea {
        x: 0.0,
        y: 0.0,
        width: 1920.0,
        height: 1040.0,
    };
    let single = progress_window_positions(area, 1);
    assert_eq!(
        single,
        vec![(
            (area.width - PROGRESS_WINDOW_OUTER_WIDTH) / 2.0,
            (area.height - PROGRESS_WINDOW_OUTER_HEIGHT) / 2.0
        )]
    );

    let positions = progress_window_positions(area, 10);
    assert_eq!(positions.len(), 10);
    for (index, &position) in positions.iter().enumerate() {
        assert!(position.0 >= area.x);
        assert!(position.1 >= area.y);
        assert!(position.0 + PROGRESS_WINDOW_OUTER_WIDTH <= area.x + area.width + 0.01);
        assert!(position.1 + PROGRESS_WINDOW_OUTER_HEIGHT <= area.y + area.height + 0.01);
        for &other in positions.iter().skip(index + 1) {
            assert!(
                !rects_overlap(position, other),
                "progress windows overlap: {position:?} and {other:?}"
            );
        }
    }
}

#[test]
fn extra_progress_windows_stay_inside_a_small_work_area() {
    let area = WorkArea {
        x: 0.0,
        y: 0.0,
        width: 1366.0,
        height: 728.0,
    };
    let positions = progress_window_positions(area, 10);
    assert_eq!(positions.len(), 10);
    for &position in &positions {
        assert!(position.0 >= area.x);
        assert!(position.1 >= area.y);
        assert!(position.0 + PROGRESS_WINDOW_OUTER_WIDTH <= area.x + area.width + 0.01);
        assert!(position.1 + PROGRESS_WINDOW_OUTER_HEIGHT <= area.y + area.height + 0.01);
    }
    for (index, &position) in positions.iter().take(9).enumerate() {
        for &other in positions.iter().take(9).skip(index + 1) {
            assert!(!rects_overlap(position, other));
        }
    }
    assert_ne!(positions[9], positions[0]);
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

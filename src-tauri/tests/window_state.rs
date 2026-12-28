use std::fs;
use std::path::PathBuf;

use doleun_zip_lib::launch::WorkArea;
use doleun_zip_lib::window_state::{
    default_window_profile, fit_window_profile, load_window_profiles_from, save_window_profiles_to,
    startup_window_profile, switch_profile, window_profiles_file, WindowProfile, WindowProfileKind,
    WindowProfiles, DEFAULT_WINDOW_HEIGHT, DEFAULT_WINDOW_WIDTH, MIN_WINDOW_HEIGHT,
    MIN_WINDOW_WIDTH,
};

fn temp_dir(name: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!(
        "doleun_zip_window_state_{}_{}",
        name,
        std::process::id()
    ));
    let _ = fs::remove_dir_all(&dir);
    fs::create_dir_all(&dir).unwrap();
    dir
}

fn profile(x: f64, y: f64, width: f64, height: f64, maximized: bool) -> WindowProfile {
    WindowProfile {
        x,
        y,
        width,
        height,
        maximized,
    }
}

fn area(x: f64, y: f64, width: f64, height: f64) -> WorkArea {
    WorkArea {
        x,
        y,
        width,
        height,
    }
}

#[test]
fn saves_and_loads_app_and_viewer_profiles_separately() {
    let dir = temp_dir("roundtrip");
    let path = window_profiles_file(&dir);
    let profiles = WindowProfiles {
        app: Some(profile(120.0, 80.0, 1000.0, 720.0, false)),
        viewer: Some(profile(300.0, 120.0, 1400.0, 900.0, true)),
    };

    save_window_profiles_to(&path, &profiles).unwrap();
    assert!(path.exists());
    assert_eq!(load_window_profiles_from(&path), profiles);

    let only_app = WindowProfiles {
        app: Some(profile(10.0, 20.0, 800.0, 600.0, true)),
        viewer: None,
    };
    save_window_profiles_to(&path, &only_app).unwrap();
    assert_eq!(load_window_profiles_from(&path), only_app);

    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn missing_or_corrupt_window_state_falls_back_to_defaults() {
    let dir = temp_dir("corrupt");
    let path = window_profiles_file(&dir);

    assert_eq!(load_window_profiles_from(&path), WindowProfiles::default());

    fs::write(&path, b"not json").unwrap();
    assert_eq!(load_window_profiles_from(&path), WindowProfiles::default());

    fs::write(
        &path,
        br#"{"app":{"x":10,"y":20,"width":0,"height":600,"maximized":false},"viewer":"oops"}"#,
    )
    .unwrap();
    assert_eq!(load_window_profiles_from(&path), WindowProfiles::default());

    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn startup_without_a_saved_profile_centers_the_default_window() {
    let profiles = WindowProfiles::default();
    let work_area = area(0.0, 0.0, 1920.0, 1040.0);
    let initial = startup_window_profile(&profiles, &[work_area], Some(work_area));
    assert_eq!(initial.width, DEFAULT_WINDOW_WIDTH);
    assert_eq!(initial.height, DEFAULT_WINDOW_HEIGHT);
    assert_eq!(initial.x, (1920.0 - DEFAULT_WINDOW_WIDTH) / 2.0);
    assert_eq!(initial.y, (1040.0 - DEFAULT_WINDOW_HEIGHT) / 2.0);
    assert!(!initial.maximized);
}

#[test]
fn startup_restores_saved_app_profile_even_when_viewer_was_active_before_exit() {
    let profiles = WindowProfiles {
        app: Some(profile(40.0, 30.0, 900.0, 650.0, true)),
        viewer: Some(profile(500.0, 200.0, 1500.0, 950.0, false)),
    };
    let work_area = area(0.0, 0.0, 1920.0, 1040.0);
    let initial = startup_window_profile(&profiles, &[work_area], Some(work_area));
    assert_eq!(initial, profile(40.0, 30.0, 900.0, 650.0, true));
}

#[test]
fn first_viewer_entry_copies_the_current_app_profile() {
    let mut profiles = WindowProfiles {
        app: Some(profile(10.0, 10.0, 800.0, 600.0, false)),
        viewer: None,
    };
    let current = profile(150.0, 90.0, 1100.0, 760.0, false);
    let target = switch_profile(
        &mut profiles,
        WindowProfileKind::App,
        WindowProfileKind::Viewer,
        Some(current),
        default_window_profile(None),
    );
    assert_eq!(profiles.app, Some(current));
    assert_eq!(profiles.viewer, Some(current));
    assert_eq!(target, current);
}

#[test]
fn staying_minimized_does_not_overwrite_the_last_saved_profile() {
    let saved = profile(100.0, 80.0, 980.0, 700.0, true);
    let mut profiles = WindowProfiles {
        app: Some(saved),
        viewer: None,
    };
    let target = switch_profile(
        &mut profiles,
        WindowProfileKind::App,
        WindowProfileKind::Viewer,
        None,
        default_window_profile(None),
    );
    assert_eq!(profiles.app, Some(saved));
    assert_eq!(profiles.viewer, Some(saved));
    assert_eq!(target, saved);
}

#[test]
fn switching_away_from_viewer_saves_viewer_and_restores_the_app_profile() {
    let app = profile(50.0, 50.0, 1000.0, 720.0, false);
    let saved_viewer = profile(200.0, 100.0, 1400.0, 900.0, false);
    let current_viewer = profile(240.0, 140.0, 1500.0, 950.0, false);
    let mut profiles = WindowProfiles {
        app: Some(app),
        viewer: Some(saved_viewer),
    };
    let target = switch_profile(
        &mut profiles,
        WindowProfileKind::Viewer,
        WindowProfileKind::App,
        Some(current_viewer),
        default_window_profile(None),
    );
    assert_eq!(profiles.viewer, Some(current_viewer));
    assert_eq!(profiles.app, Some(app));
    assert_eq!(target, app);
}

#[test]
fn existing_viewer_profile_is_not_overwritten_by_first_entry_again() {
    let app = profile(50.0, 50.0, 1000.0, 720.0, false);
    let viewer = profile(300.0, 200.0, 1400.0, 900.0, true);
    let mut profiles = WindowProfiles {
        app: Some(app),
        viewer: Some(viewer),
    };
    let target = switch_profile(
        &mut profiles,
        WindowProfileKind::App,
        WindowProfileKind::Viewer,
        Some(profile(60.0, 60.0, 1050.0, 730.0, false)),
        default_window_profile(None),
    );
    assert_eq!(profiles.viewer, Some(viewer));
    assert_eq!(target, viewer);
    assert!(target.maximized);
}

#[test]
fn offscreen_saved_window_moves_into_a_visible_work_area() {
    let primary = area(0.0, 0.0, 1920.0, 1040.0);
    let fitted = fit_window_profile(profile(6000.0, 4000.0, 800.0, 600.0, false), &[primary]);
    assert_eq!(fitted.width, 800.0);
    assert_eq!(fitted.height, 600.0);
    assert!(fitted.x >= primary.x);
    assert!(fitted.y >= primary.y);
    assert!(fitted.x + fitted.width <= primary.x + primary.width + 0.01);
    assert!(fitted.y + fitted.height <= primary.y + primary.height + 0.01);
}

#[test]
fn disconnected_monitor_position_is_pulled_onto_the_remaining_monitor() {
    let primary = area(0.0, 0.0, 1920.0, 1040.0);
    let fitted = fit_window_profile(profile(-2500.0, 200.0, 1000.0, 720.0, false), &[primary]);
    assert!(fitted.x >= primary.x);
    assert!(fitted.y >= primary.y);
    assert!(fitted.x + fitted.width <= primary.x + primary.width + 0.01);
    assert!(fitted.y + fitted.height <= primary.y + primary.height + 0.01);
}

#[test]
fn saving_on_a_secondary_monitor_keeps_the_window_on_that_monitor() {
    let left = area(0.0, 0.0, 1920.0, 1040.0);
    let right = area(1920.0, 0.0, 2560.0, 1400.0);
    let saved = profile(2100.0, 120.0, 1200.0, 800.0, false);
    let fitted = fit_window_profile(saved, &[left, right]);
    assert_eq!(fitted, saved);
}

#[test]
fn saved_window_larger_than_the_work_area_is_shrunk_inside_it() {
    let small = area(0.0, 0.0, 1366.0, 728.0);
    let fitted = fit_window_profile(profile(100.0, 100.0, 3000.0, 2000.0, false), &[small]);
    assert_eq!(fitted.width, 1366.0);
    assert_eq!(fitted.height, 728.0);
    assert_eq!(fitted.x, 0.0);
    assert_eq!(fitted.y, 0.0);
}

#[test]
fn saved_window_smaller_than_the_minimum_keeps_the_minimum_size() {
    let area = area(0.0, 0.0, 1920.0, 1040.0);
    let fitted = fit_window_profile(profile(100.0, 100.0, 120.0, 100.0, false), &[area]);
    assert_eq!(fitted.width, MIN_WINDOW_WIDTH);
    assert_eq!(fitted.height, MIN_WINDOW_HEIGHT);
    assert!(fitted.x >= area.x);
    assert!(fitted.y >= area.y);
    assert!(fitted.x + fitted.width <= area.x + area.width + 0.01);
    assert!(fitted.y + fitted.height <= area.y + area.height + 0.01);
}

#[test]
fn maximized_state_is_preserved_while_fitting_bounds() {
    let area = area(0.0, 0.0, 1920.0, 1040.0);
    let fitted = fit_window_profile(profile(9000.0, 9000.0, 1000.0, 720.0, true), &[area]);
    assert!(fitted.maximized);
    assert!(fitted.x >= area.x);
    assert!(fitted.y >= area.y);
}

#[test]
fn negative_coordinate_secondary_monitor_is_supported() {
    let primary = area(0.0, 0.0, 1920.0, 1040.0);
    let left = area(-1600.0, 0.0, 1600.0, 860.0);
    let saved = profile(-1400.0, 100.0, 1000.0, 720.0, false);
    let fitted = fit_window_profile(saved, &[primary, left]);
    assert!(fitted.x < 0.0);
    assert!(fitted.x >= left.x);
    assert!(fitted.x + fitted.width <= left.x + left.width + 0.01);
}

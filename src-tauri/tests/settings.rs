use std::fs;
use std::path::PathBuf;

use doleun_zip_lib::settings::{
    load_settings_from, save_settings_to, settings_file, CompletionAction, DoublePageDirection,
    Settings, ThemePreference, ViewerFitMode, ViewerMode,
};

fn temp_dir(name: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!(
        "doleun_zip_settings_{}_{}",
        name,
        std::process::id()
    ));
    let _ = fs::remove_dir_all(&dir);
    fs::create_dir_all(&dir).unwrap();
    dir
}

#[test]
fn defaults_to_system_theme_and_completion_screen_when_no_settings_exist() {
    let dir = temp_dir("defaults");
    let path = settings_file(&dir);
    let settings = load_settings_from(&path);
    assert_eq!(settings.theme, ThemePreference::System);
    assert_eq!(settings.completion_action, CompletionAction::ShowCompletion);
    assert_eq!(
        settings.double_page_direction,
        DoublePageDirection::LeftToRight
    );
    assert_eq!(settings.default_view_mode, ViewerMode::Single);
    assert_eq!(settings.default_fit_mode, ViewerFitMode::Height);
    assert!(!settings.open_viewer_fullscreen);
    assert!(settings.keep_zoom_rotation_on_page_turn);
    assert!(settings.file_association);
    assert!(settings.auto_update);
    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn saves_and_loads_settings_in_the_app_data_file() {
    let dir = temp_dir("roundtrip");
    let path = settings_file(&dir);
    let settings = Settings {
        theme: ThemePreference::Dark,
        completion_action: CompletionAction::OpenFolder,
        double_page_direction: DoublePageDirection::RightToLeft,
        default_view_mode: ViewerMode::Double,
        default_fit_mode: ViewerFitMode::Width,
        open_viewer_fullscreen: true,
        keep_zoom_rotation_on_page_turn: false,
        file_association: false,
        auto_update: false,
    };

    save_settings_to(&path, &settings).unwrap();
    assert!(path.exists());
    assert_eq!(load_settings_from(&path), settings);

    let second = Settings {
        theme: ThemePreference::Light,
        completion_action: CompletionAction::CloseSilently,
        double_page_direction: DoublePageDirection::LeftToRight,
        default_view_mode: ViewerMode::Vertical,
        default_fit_mode: ViewerFitMode::Height,
        open_viewer_fullscreen: false,
        keep_zoom_rotation_on_page_turn: true,
        file_association: true,
        auto_update: true,
    };
    save_settings_to(&path, &second).unwrap();
    assert_eq!(load_settings_from(&path), second);

    let raw = fs::read_to_string(&path).unwrap();
    assert!(raw.contains("\"theme\": \"light\""));
    assert!(raw.contains("\"completionAction\": \"close_silently\""));
    assert!(raw.contains("\"doublePageDirection\": \"left_to_right\""));
    assert!(raw.contains("\"defaultViewMode\": \"vertical\""));
    assert!(raw.contains("\"defaultFitMode\": \"height\""));
    assert!(raw.contains("\"openViewerFullscreen\": false"));
    assert!(raw.contains("\"keepZoomRotationOnPageTurn\": true"));
    assert!(raw.contains("\"fileAssociation\": true"));
    assert!(raw.contains("\"autoUpdate\": true"));

    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn fills_missing_fields_with_defaults_and_keeps_future_keys() {
    let dir = temp_dir("future");
    let path = settings_file(&dir);
    fs::write(
        &path,
        r#"{
          "theme": "dark",
          "futureFlag": false,
          "completionAction": "open_folder"
        }"#,
    )
    .unwrap();

    let loaded = load_settings_from(&path);
    assert_eq!(loaded.theme, ThemePreference::Dark);
    assert_eq!(loaded.completion_action, CompletionAction::OpenFolder);
    assert_eq!(
        loaded.double_page_direction,
        DoublePageDirection::LeftToRight
    );
    assert_eq!(loaded.default_view_mode, ViewerMode::Single);
    assert_eq!(loaded.default_fit_mode, ViewerFitMode::Height);
    assert!(!loaded.open_viewer_fullscreen);
    assert!(loaded.keep_zoom_rotation_on_page_turn);
    assert!(loaded.file_association);
    assert!(loaded.auto_update);

    save_settings_to(
        &path,
        &Settings {
            theme: ThemePreference::System,
            completion_action: CompletionAction::ShowCompletion,
            double_page_direction: DoublePageDirection::RightToLeft,
            default_view_mode: ViewerMode::Double,
            default_fit_mode: ViewerFitMode::Width,
            open_viewer_fullscreen: true,
            keep_zoom_rotation_on_page_turn: false,
            file_association: false,
            auto_update: false,
        },
    )
    .unwrap();
    let saved: serde_json::Value =
        serde_json::from_str(&fs::read_to_string(&path).unwrap()).unwrap();
    assert_eq!(saved["theme"], "system");
    assert_eq!(saved["completionAction"], "show_completion");
    assert_eq!(saved["doublePageDirection"], "right_to_left");
    assert_eq!(saved["defaultViewMode"], "double");
    assert_eq!(saved["defaultFitMode"], "width");
    assert_eq!(saved["openViewerFullscreen"], true);
    assert_eq!(saved["keepZoomRotationOnPageTurn"], false);
    assert_eq!(saved["fileAssociation"], false);
    assert_eq!(saved["autoUpdate"], false);
    assert_eq!(saved["futureFlag"], false);

    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn falls_back_to_defaults_when_the_settings_file_is_corrupt() {
    let dir = temp_dir("corrupt");
    let path = settings_file(&dir);
    fs::write(&path, b"not json").unwrap();
    let settings = load_settings_from(&path);
    assert_eq!(settings, Settings::default());

    fs::write(
        &path,
        br#"{"theme": "purple","doublePageDirection":"diagonal","defaultViewMode":"grid","defaultFitMode":"stretch","openViewerFullscreen":"yes","keepZoomRotationOnPageTurn":"yes"}"#,
    )
    .unwrap();
    let settings = load_settings_from(&path);
    assert_eq!(settings.theme, ThemePreference::System);
    assert_eq!(
        settings.double_page_direction,
        DoublePageDirection::LeftToRight
    );
    assert_eq!(settings.default_view_mode, ViewerMode::Single);
    assert_eq!(settings.default_fit_mode, ViewerFitMode::Height);
    assert!(!settings.open_viewer_fullscreen);
    assert!(settings.keep_zoom_rotation_on_page_turn);
    assert!(settings.file_association);
    assert!(settings.auto_update);

    let _ = fs::remove_dir_all(&dir);
}

use std::fs;
use std::path::PathBuf;

use doleun_zip_lib::settings::{
    load_settings_from, save_settings_to, settings_file, CompletionAction, Settings,
    ThemePreference,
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
    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn saves_and_loads_settings_in_the_app_data_file() {
    let dir = temp_dir("roundtrip");
    let path = settings_file(&dir);
    let settings = Settings {
        theme: ThemePreference::Dark,
        completion_action: CompletionAction::OpenFolder,
    };

    save_settings_to(&path, &settings).unwrap();
    assert!(path.exists());
    assert_eq!(load_settings_from(&path), settings);

    let second = Settings {
        theme: ThemePreference::Light,
        completion_action: CompletionAction::CloseSilently,
    };
    save_settings_to(&path, &second).unwrap();
    assert_eq!(load_settings_from(&path), second);

    let raw = fs::read_to_string(&path).unwrap();
    assert!(raw.contains("\"theme\": \"light\""));
    assert!(raw.contains("\"completionAction\": \"close_silently\""));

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
          "autoUpdate": false,
          "completionAction": "open_folder"
        }"#,
    )
    .unwrap();

    let loaded = load_settings_from(&path);
    assert_eq!(loaded.theme, ThemePreference::Dark);
    assert_eq!(loaded.completion_action, CompletionAction::OpenFolder);

    save_settings_to(
        &path,
        &Settings {
            theme: ThemePreference::System,
            completion_action: CompletionAction::ShowCompletion,
        },
    )
    .unwrap();
    let saved: serde_json::Value =
        serde_json::from_str(&fs::read_to_string(&path).unwrap()).unwrap();
    assert_eq!(saved["theme"], "system");
    assert_eq!(saved["completionAction"], "show_completion");
    assert_eq!(saved["autoUpdate"], false);

    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn falls_back_to_defaults_when_the_settings_file_is_corrupt() {
    let dir = temp_dir("corrupt");
    let path = settings_file(&dir);
    fs::write(&path, b"not json").unwrap();
    let settings = load_settings_from(&path);
    assert_eq!(settings, Settings::default());

    fs::write(&path, br#"{"theme": "purple"}"#).unwrap();
    let settings = load_settings_from(&path);
    assert_eq!(settings.theme, ThemePreference::System);

    let _ = fs::remove_dir_all(&dir);
}

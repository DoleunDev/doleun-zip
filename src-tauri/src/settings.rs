use std::fs;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use tauri::window::Color;

use crate::error::AppError;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum ThemePreference {
    #[default]
    System,
    Light,
    Dark,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum CompletionAction {
    #[default]
    ShowCompletion,
    OpenFolder,
    CloseSilently,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum DoublePageDirection {
    #[default]
    LeftToRight,
    RightToLeft,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum ViewerMode {
    #[default]
    Single,
    Double,
    Vertical,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum ViewerFitMode {
    Width,
    #[default]
    Height,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Settings {
    pub theme: ThemePreference,
    pub completion_action: CompletionAction,
    pub double_page_direction: DoublePageDirection,
    pub default_view_mode: ViewerMode,
    pub default_fit_mode: ViewerFitMode,
    pub open_viewer_fullscreen: bool,
    pub keep_zoom_rotation_on_page_turn: bool,
    pub file_association: bool,
    pub auto_update: bool,
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            theme: ThemePreference::System,
            completion_action: CompletionAction::ShowCompletion,
            double_page_direction: DoublePageDirection::LeftToRight,
            default_view_mode: ViewerMode::Single,
            default_fit_mode: ViewerFitMode::Height,
            open_viewer_fullscreen: false,
            keep_zoom_rotation_on_page_turn: true,
            file_association: true,
            auto_update: true,
        }
    }
}

pub fn settings_file(app_data_dir: &Path) -> PathBuf {
    app_data_dir.join("settings.json")
}

const LIGHT_BACKGROUND: Color = Color(246, 246, 247, 255);
const DARK_BACKGROUND: Color = Color(8, 9, 10, 255);

pub fn window_background_color(theme: ThemePreference, system_dark: bool) -> Color {
    let dark = match theme {
        ThemePreference::Dark => true,
        ThemePreference::Light => false,
        ThemePreference::System => system_dark,
    };
    if dark {
        DARK_BACKGROUND
    } else {
        LIGHT_BACKGROUND
    }
}

fn system_uses_dark_theme() -> bool {
    use winreg::enums::HKEY_CURRENT_USER;
    use winreg::RegKey;

    RegKey::predef(HKEY_CURRENT_USER)
        .open_subkey("Software\\Microsoft\\Windows\\CurrentVersion\\Themes\\Personalize")
        .and_then(|key| key.get_value::<u32, _>("AppsUseLightTheme"))
        .map(|value| value == 0)
        .unwrap_or(false)
}

pub fn app_window_background_color(app: &tauri::AppHandle) -> Color {
    use tauri::Manager;

    let preference = app
        .path()
        .app_data_dir()
        .ok()
        .map(|dir| load_settings_from(&settings_file(&dir)).theme)
        .unwrap_or_default();
    window_background_color(preference, system_uses_dark_theme())
}

const THEME_KEY: &str = "theme";
const COMPLETION_ACTION_KEY: &str = "completionAction";
const DOUBLE_PAGE_DIRECTION_KEY: &str = "doublePageDirection";
const DEFAULT_VIEW_MODE_KEY: &str = "defaultViewMode";
const DEFAULT_FIT_MODE_KEY: &str = "defaultFitMode";
const OPEN_VIEWER_FULLSCREEN_KEY: &str = "openViewerFullscreen";
const KEEP_ZOOM_ROTATION_ON_PAGE_TURN_KEY: &str = "keepZoomRotationOnPageTurn";
const FILE_ASSOCIATION_KEY: &str = "fileAssociation";
const AUTO_UPDATE_KEY: &str = "autoUpdate";

/// 저장 파일이 없거나 일부 설정 값이 없거나 손상되어도 기본값으로 안전하게 읽는다.
/// 이후 추가되는 설정 키는 같은 JSON 객체에 늘려 간다.
pub fn load_settings_from(path: &Path) -> Settings {
    let Ok(bytes) = fs::read(path) else {
        return Settings::default();
    };
    let Ok(value) = serde_json::from_slice::<serde_json::Value>(&bytes) else {
        return Settings::default();
    };
    let Some(object) = value.as_object() else {
        return Settings::default();
    };
    let mut settings = Settings::default();
    if let Some(theme) = object.get(THEME_KEY) {
        if let Ok(parsed) = serde_json::from_value::<ThemePreference>(theme.clone()) {
            settings.theme = parsed;
        }
    }
    if let Some(action) = object.get(COMPLETION_ACTION_KEY) {
        if let Ok(parsed) = serde_json::from_value::<CompletionAction>(action.clone()) {
            settings.completion_action = parsed;
        }
    }
    if let Some(direction) = object.get(DOUBLE_PAGE_DIRECTION_KEY) {
        if let Ok(parsed) = serde_json::from_value::<DoublePageDirection>(direction.clone()) {
            settings.double_page_direction = parsed;
        }
    }
    if let Some(mode) = object.get(DEFAULT_VIEW_MODE_KEY) {
        if let Ok(parsed) = serde_json::from_value::<ViewerMode>(mode.clone()) {
            settings.default_view_mode = parsed;
        }
    }
    if let Some(mode) = object.get(DEFAULT_FIT_MODE_KEY) {
        if let Ok(parsed) = serde_json::from_value::<ViewerFitMode>(mode.clone()) {
            settings.default_fit_mode = parsed;
        }
    }
    if let Some(enabled) = object.get(OPEN_VIEWER_FULLSCREEN_KEY) {
        if let Some(parsed) = enabled.as_bool() {
            settings.open_viewer_fullscreen = parsed;
        }
    }
    if let Some(enabled) = object.get(KEEP_ZOOM_ROTATION_ON_PAGE_TURN_KEY) {
        if let Some(parsed) = enabled.as_bool() {
            settings.keep_zoom_rotation_on_page_turn = parsed;
        }
    }
    if let Some(enabled) = object.get(FILE_ASSOCIATION_KEY) {
        if let Some(parsed) = enabled.as_bool() {
            settings.file_association = parsed;
        }
    }
    if let Some(enabled) = object.get(AUTO_UPDATE_KEY) {
        if let Some(parsed) = enabled.as_bool() {
            settings.auto_update = parsed;
        }
    }
    settings
}

/// 알 수 없는 기존 키는 남겨 두어 이후 버전이 추가한 설정을 지우지 않는다.
pub fn save_settings_to(path: &Path, settings: &Settings) -> Result<(), AppError> {
    let mut object = fs::read(path)
        .ok()
        .and_then(|bytes| serde_json::from_slice::<serde_json::Value>(&bytes).ok())
        .and_then(|value| value.as_object().cloned())
        .unwrap_or_default();
    object.insert(
        THEME_KEY.to_string(),
        serde_json::to_value(settings.theme).map_err(|_| AppError::io_error())?,
    );
    object.insert(
        COMPLETION_ACTION_KEY.to_string(),
        serde_json::to_value(settings.completion_action).map_err(|_| AppError::io_error())?,
    );
    object.insert(
        DOUBLE_PAGE_DIRECTION_KEY.to_string(),
        serde_json::to_value(settings.double_page_direction).map_err(|_| AppError::io_error())?,
    );
    object.insert(
        DEFAULT_VIEW_MODE_KEY.to_string(),
        serde_json::to_value(settings.default_view_mode).map_err(|_| AppError::io_error())?,
    );
    object.insert(
        DEFAULT_FIT_MODE_KEY.to_string(),
        serde_json::to_value(settings.default_fit_mode).map_err(|_| AppError::io_error())?,
    );
    object.insert(
        OPEN_VIEWER_FULLSCREEN_KEY.to_string(),
        serde_json::Value::Bool(settings.open_viewer_fullscreen),
    );
    object.insert(
        KEEP_ZOOM_ROTATION_ON_PAGE_TURN_KEY.to_string(),
        serde_json::Value::Bool(settings.keep_zoom_rotation_on_page_turn),
    );
    object.insert(
        FILE_ASSOCIATION_KEY.to_string(),
        serde_json::Value::Bool(settings.file_association),
    );
    object.insert(
        AUTO_UPDATE_KEY.to_string(),
        serde_json::Value::Bool(settings.auto_update),
    );
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|_| AppError::io_error())?;
    }
    let bytes = serde_json::to_vec_pretty(&serde_json::Value::Object(object))
        .map_err(|_| AppError::io_error())?;
    fs::write(path, bytes).map_err(|_| AppError::io_error())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn defaults_are_system_theme_and_completion_screen() {
        let settings = Settings::default();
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
    }
}

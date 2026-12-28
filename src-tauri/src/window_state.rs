use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, LogicalPosition, LogicalSize, Manager, WebviewWindow};

use crate::error::AppError;
use crate::launch::{WorkArea, MAIN_WINDOW_LABEL};

pub const DEFAULT_WINDOW_WIDTH: f64 = 1000.0;
pub const DEFAULT_WINDOW_HEIGHT: f64 = 720.0;
pub const MIN_WINDOW_WIDTH: f64 = 390.0;
pub const MIN_WINDOW_HEIGHT: f64 = 480.0;
const TITLEBAR_HEIGHT: f64 = 40.0;
const MIN_VISIBLE_WIDTH: f64 = 120.0;

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WindowProfile {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
    pub maximized: bool,
}

impl WindowProfile {
    pub fn is_valid(&self) -> bool {
        self.x.is_finite()
            && self.y.is_finite()
            && self.width.is_finite()
            && self.height.is_finite()
            && self.width > 0.0
            && self.height > 0.0
    }

    fn normal(&self) -> Self {
        Self {
            maximized: false,
            ..*self
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum WindowProfileKind {
    #[default]
    App,
    Viewer,
}

#[derive(Debug, Clone, PartialEq, Default)]
pub struct WindowProfiles {
    pub app: Option<WindowProfile>,
    pub viewer: Option<WindowProfile>,
}

impl WindowProfiles {
    pub fn get(&self, kind: WindowProfileKind) -> Option<WindowProfile> {
        match kind {
            WindowProfileKind::App => self.app,
            WindowProfileKind::Viewer => self.viewer,
        }
    }

    pub fn set(&mut self, kind: WindowProfileKind, profile: Option<WindowProfile>) {
        match kind {
            WindowProfileKind::App => self.app = profile,
            WindowProfileKind::Viewer => self.viewer = profile,
        }
    }
}

pub fn window_profiles_file(app_data_dir: &Path) -> PathBuf {
    app_data_dir.join("window-state.json")
}

fn parse_profile(value: &serde_json::Value) -> Option<WindowProfile> {
    let profile: WindowProfile = serde_json::from_value(value.clone()).ok()?;
    profile.is_valid().then_some(profile)
}

/// 저장 파일이 없거나 손상되어도 두 프로필을 비워 두고 기본값으로 시작한다.
pub fn load_window_profiles_from(path: &Path) -> WindowProfiles {
    let Ok(bytes) = fs::read(path) else {
        return WindowProfiles::default();
    };
    let Ok(value) = serde_json::from_slice::<serde_json::Value>(&bytes) else {
        return WindowProfiles::default();
    };
    let Some(object) = value.as_object() else {
        return WindowProfiles::default();
    };
    WindowProfiles {
        app: object.get("app").and_then(parse_profile),
        viewer: object.get("viewer").and_then(parse_profile),
    }
}

fn profiles_value(profiles: &WindowProfiles) -> serde_json::Value {
    let mut object = serde_json::Map::new();
    if let Some(app) = profiles.app {
        if let Ok(value) = serde_json::to_value(app) {
            object.insert("app".to_string(), value);
        }
    }
    if let Some(viewer) = profiles.viewer {
        if let Ok(value) = serde_json::to_value(viewer) {
            object.insert("viewer".to_string(), value);
        }
    }
    serde_json::Value::Object(object)
}

pub fn save_window_profiles_to(path: &Path, profiles: &WindowProfiles) -> Result<(), AppError> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|_| AppError::io_error())?;
    }
    let bytes =
        serde_json::to_vec_pretty(&profiles_value(profiles)).map_err(|_| AppError::io_error())?;
    fs::write(path, bytes).map_err(|_| AppError::io_error())
}

fn sanitize_profile(profile: WindowProfile, fallback_area: Option<WorkArea>) -> WindowProfile {
    if !profile.is_valid() {
        return default_window_profile(fallback_area);
    }
    profile
}

pub fn default_window_profile(work_area: Option<WorkArea>) -> WindowProfile {
    let area = work_area.unwrap_or(WorkArea {
        x: 0.0,
        y: 0.0,
        width: DEFAULT_WINDOW_WIDTH,
        height: DEFAULT_WINDOW_HEIGHT,
    });
    let width = DEFAULT_WINDOW_WIDTH.min(area.width).max(MIN_WINDOW_WIDTH);
    let height = DEFAULT_WINDOW_HEIGHT
        .min(area.height)
        .max(MIN_WINDOW_HEIGHT);
    WindowProfile {
        x: centered_axis(area.x, area.width, width),
        y: centered_axis(area.y, area.height, height),
        width,
        height,
        maximized: false,
    }
}

fn centered_axis(start: f64, extent: f64, size: f64) -> f64 {
    start + ((extent - size) / 2.0).max(0.0)
}

fn overlap_width(profile: WindowProfile, area: WorkArea) -> f64 {
    let left = profile.x.max(area.x);
    let right = (profile.x + profile.width).min(area.x + area.width);
    (right - left).max(0.0)
}

fn overlap_height(profile: WindowProfile, area: WorkArea) -> f64 {
    let top = profile.y.max(area.y);
    let bottom = (profile.y + profile.height).min(area.y + area.height);
    (bottom - top).max(0.0)
}

fn overlap_area(profile: WindowProfile, area: WorkArea) -> f64 {
    overlap_width(profile, area) * overlap_height(profile, area)
}

fn distance_squared_to_area(profile: WindowProfile, area: WorkArea) -> f64 {
    let center_x = profile.x + profile.width / 2.0;
    let center_y = profile.y + profile.height / 2.0;
    let nearest_x = center_x.clamp(area.x, area.x + area.width);
    let nearest_y = center_y.clamp(area.y, area.y + area.height);
    (center_x - nearest_x).powi(2) + (center_y - nearest_y).powi(2)
}

fn select_work_area(profile: WindowProfile, work_areas: &[WorkArea]) -> WorkArea {
    let best_overlap = work_areas
        .iter()
        .copied()
        .max_by(|a, b| overlap_area(profile, *a).total_cmp(&overlap_area(profile, *b)))
        .unwrap_or(work_areas[0]);
    if overlap_area(profile, best_overlap) > 0.0 {
        return best_overlap;
    }
    work_areas
        .iter()
        .copied()
        .min_by(|a, b| {
            distance_squared_to_area(profile, *a).total_cmp(&distance_squared_to_area(profile, *b))
        })
        .unwrap_or(best_overlap)
}

fn clamp_axis(value: f64, size: f64, start: f64, extent: f64) -> f64 {
    if size >= extent {
        return start;
    }
    value.clamp(start, start + extent - size)
}

/// 저장된 사각형이 모니터 작업 영역 밖이거나 너무 작거나 크면 보이는 화면 안에 맞춘다.
pub fn fit_window_profile(profile: WindowProfile, work_areas: &[WorkArea]) -> WindowProfile {
    let sanitized = sanitize_profile(profile, work_areas.first().copied());
    if work_areas.is_empty() {
        return WindowProfile {
            width: sanitized.width.max(MIN_WINDOW_WIDTH),
            height: sanitized.height.max(MIN_WINDOW_HEIGHT),
            ..sanitized
        };
    }
    let area = select_work_area(sanitized, work_areas);
    let width = sanitized
        .width
        .max(MIN_WINDOW_WIDTH)
        .min(area.width.max(MIN_WINDOW_WIDTH));
    let height = sanitized
        .height
        .max(MIN_WINDOW_HEIGHT)
        .min(area.height.max(MIN_WINDOW_HEIGHT));
    let visible_width = overlap_width(sanitized, area);
    let visible_height = overlap_height(sanitized, area);
    let titlebar_visible = sanitized.y >= area.y
        && sanitized.y + TITLEBAR_HEIGHT <= area.y + area.height
        && visible_width >= MIN_VISIBLE_WIDTH
        && visible_height >= TITLEBAR_HEIGHT;
    let (x, y) = if titlebar_visible {
        (
            clamp_axis(sanitized.x, width, area.x, area.width),
            clamp_axis(sanitized.y, height, area.y, area.height),
        )
    } else {
        (
            centered_axis(area.x, area.width, width),
            centered_axis(area.y, area.height, height),
        )
    };
    WindowProfile {
        x,
        y,
        width,
        height,
        maximized: sanitized.maximized,
    }
}

pub fn save_profile(
    profiles: &mut WindowProfiles,
    kind: WindowProfileKind,
    snapshot: Option<WindowProfile>,
) {
    if let Some(snapshot) = snapshot {
        profiles.set(kind, Some(snapshot));
    }
}

/// 현재 프로필을 저장(최소화 중이면 건너뜀)하고 대상 프로필을 돌려준다.
/// 뷰어 프로필이 처음이면 방금 저장한 앱 프로필을 그대로 복사해 화면이 튀지 않게 한다.
pub fn switch_profile(
    profiles: &mut WindowProfiles,
    from: WindowProfileKind,
    to: WindowProfileKind,
    current_snapshot: Option<WindowProfile>,
    default_profile: WindowProfile,
) -> WindowProfile {
    save_profile(profiles, from, current_snapshot);
    if to == WindowProfileKind::Viewer && profiles.viewer.is_none() {
        profiles.viewer = profiles.app;
    }
    profiles.get(to).unwrap_or(default_profile)
}

pub fn startup_window_profile(
    profiles: &WindowProfiles,
    work_areas: &[WorkArea],
    primary_work_area: Option<WorkArea>,
) -> WindowProfile {
    match profiles.app {
        Some(profile) => fit_window_profile(profile, work_areas),
        None => default_window_profile(primary_work_area),
    }
}

pub fn monitor_work_area(monitor: &tauri::Monitor) -> Option<WorkArea> {
    let scale = monitor.scale_factor();
    if scale <= 0.0 {
        return None;
    }
    let work = monitor.work_area();
    Some(WorkArea {
        x: work.position.x as f64 / scale,
        y: work.position.y as f64 / scale,
        width: work.size.width as f64 / scale,
        height: work.size.height as f64 / scale,
    })
}

pub fn available_work_areas(app: &AppHandle) -> Vec<WorkArea> {
    app.available_monitors()
        .map(|monitors| monitors.iter().filter_map(monitor_work_area).collect())
        .unwrap_or_default()
}

pub fn primary_work_area(app: &AppHandle) -> Option<WorkArea> {
    app.primary_monitor()
        .ok()
        .flatten()
        .as_ref()
        .and_then(monitor_work_area)
}

#[derive(Debug, Default)]
pub struct WindowStateTracker {
    inner: Mutex<WindowStateTrackerInner>,
}

#[derive(Debug)]
struct WindowStateTrackerInner {
    active: WindowProfileKind,
    last_normal: Option<WindowProfile>,
    last_maximized: bool,
}

impl Default for WindowStateTrackerInner {
    fn default() -> Self {
        Self {
            active: WindowProfileKind::App,
            last_normal: None,
            last_maximized: false,
        }
    }
}

fn capture_window_profile(window: &WebviewWindow) -> Option<WindowProfile> {
    let position = window.outer_position().ok()?;
    let size = window.inner_size().ok()?;
    let scale = window.scale_factor().ok()?;
    if scale <= 0.0 || size.width == 0 || size.height == 0 {
        return None;
    }
    Some(WindowProfile {
        x: position.x as f64 / scale,
        y: position.y as f64 / scale,
        width: size.width as f64 / scale,
        height: size.height as f64 / scale,
        maximized: false,
    })
}

fn last_known_snapshot(
    state: &WindowStateTrackerInner,
    profiles: &WindowProfiles,
) -> Option<WindowProfile> {
    let normal = state
        .last_normal
        .or_else(|| profiles.get(state.active))
        .map(|profile| profile.normal())?;
    Some(WindowProfile {
        maximized: state.last_maximized,
        ..normal
    })
}

fn current_window_snapshot(
    window: &WebviewWindow,
    state: &WindowStateTrackerInner,
    profiles: &WindowProfiles,
) -> Option<WindowProfile> {
    if window.is_minimized().unwrap_or(false) || window.is_fullscreen().unwrap_or(false) {
        return last_known_snapshot(state, profiles);
    }
    if window.is_maximized().unwrap_or(false) {
        let normal = state
            .last_normal
            .or_else(|| profiles.get(state.active))
            .map(|profile| profile.normal())?;
        return Some(WindowProfile {
            maximized: true,
            ..normal
        });
    }
    capture_window_profile(window).map(|profile| profile.normal())
}

pub fn initialize_main_window_state(
    app: &AppHandle,
    window: &WebviewWindow,
    profile: WindowProfile,
) {
    let Some(tracker) = app.try_state::<WindowStateTracker>() else {
        return;
    };
    if let Ok(mut inner) = tracker.inner.lock() {
        inner.active = WindowProfileKind::App;
        inner.last_normal = Some(profile.normal());
        inner.last_maximized = profile.maximized;
    }
    if !profile.maximized && !window.is_maximized().unwrap_or(false) {
        record_normal_window_state(app, window);
    }
}

pub fn record_normal_window_state(app: &AppHandle, window: &WebviewWindow) {
    let Some(tracker) = app.try_state::<WindowStateTracker>() else {
        return;
    };
    if window.is_minimized().unwrap_or(false) || window.is_fullscreen().unwrap_or(false) {
        return;
    }
    let maximized = window.is_maximized().unwrap_or(false);
    let profile = if maximized {
        None
    } else {
        match capture_window_profile(window) {
            Some(profile) => Some(profile.normal()),
            None => return,
        }
    };
    if let Ok(mut inner) = tracker.inner.lock() {
        inner.last_maximized = maximized;
        if let Some(profile) = profile {
            inner.last_normal = Some(profile);
        }
    };
}

fn apply_window_profile(window: &WebviewWindow, profile: WindowProfile) {
    if window.is_maximized().unwrap_or(false) {
        let _ = window.unmaximize();
    }
    let _ = window.set_size(LogicalSize::new(profile.width, profile.height));
    let _ = window.set_position(LogicalPosition::new(profile.x, profile.y));
    if profile.maximized {
        let _ = window.maximize();
    }
}

fn profiles_path(app: &AppHandle) -> Option<PathBuf> {
    app.path()
        .app_data_dir()
        .ok()
        .map(|dir| window_profiles_file(&dir))
}

pub fn load_window_profiles(app: &AppHandle) -> WindowProfiles {
    profiles_path(app)
        .map(|path| load_window_profiles_from(&path))
        .unwrap_or_default()
}

fn same_profile_bounds(first: WindowProfile, second: WindowProfile) -> bool {
    first.maximized == second.maximized
        && (first.x - second.x).abs() < 0.01
        && (first.y - second.y).abs() < 0.01
        && (first.width - second.width).abs() < 0.01
        && (first.height - second.height).abs() < 0.01
}

pub fn switch_main_window_profile(
    app: &AppHandle,
    window: &WebviewWindow,
    target: WindowProfileKind,
) -> Result<(), AppError> {
    let path = profiles_path(app).ok_or_else(AppError::io_error)?;
    let work_areas = available_work_areas(app);
    let default_profile = default_window_profile(primary_work_area(app));
    let mut profiles = load_window_profiles_from(&path);
    let tracker = app.state::<WindowStateTracker>();
    let (active, snapshot) = {
        let inner = tracker.inner.lock().map_err(|_| AppError::io_error())?;
        (
            inner.active,
            current_window_snapshot(window, &inner, &profiles),
        )
    };
    let target_profile = switch_profile(&mut profiles, active, target, snapshot, default_profile);
    let fitted = fit_window_profile(target_profile, &work_areas);
    let save_result = save_window_profiles_to(&path, &profiles);
    // 이미 같은 위치·크기·최대화 상태면 다시 적용하지 않아 최대화 창이 깜빡이지 않게 한다.
    if !snapshot
        .map(|profile| same_profile_bounds(profile, fitted))
        .unwrap_or(false)
    {
        apply_window_profile(window, fitted);
    }
    {
        let mut inner = tracker.inner.lock().map_err(|_| AppError::io_error())?;
        inner.active = target;
        inner.last_normal = Some(fitted.normal());
        inner.last_maximized = fitted.maximized;
    }
    save_result
}

pub fn save_active_window_profile(app: &AppHandle) {
    let Some(path) = profiles_path(app) else {
        return;
    };
    let Some(window) = app.get_webview_window(MAIN_WINDOW_LABEL) else {
        return;
    };
    let Some(tracker) = app.try_state::<WindowStateTracker>() else {
        return;
    };
    let mut profiles = load_window_profiles_from(&path);
    let Ok(inner) = tracker.inner.lock() else {
        return;
    };
    let Some(snapshot) = current_window_snapshot(&window, &inner, &profiles) else {
        return;
    };
    save_profile(&mut profiles, inner.active, Some(snapshot));
    let _ = save_window_profiles_to(&path, &profiles);
}

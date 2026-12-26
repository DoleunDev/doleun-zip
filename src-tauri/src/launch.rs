use std::collections::{HashMap, HashSet, VecDeque};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::Mutex;
use std::time::Duration;

use serde::Serialize;
use tauri::{
    window::Color, Emitter, LogicalPosition, Manager, WebviewUrl, WebviewWindow,
    WebviewWindowBuilder,
};

use crate::settings::{load_settings_from, settings_file, ThemePreference};

pub const MAIN_WINDOW_LABEL: &str = "main";
pub const MAIN_WINDOW_TITLE: &str = "Doleun_Zip";
pub const PROGRESS_WINDOW_TITLE: &str = MAIN_WINDOW_TITLE;
pub const PROGRESS_WINDOW_LABEL_PREFIX: &str = "progress-";
pub const PROGRESS_WINDOW_WIDTH: f64 = 400.0;
pub const PROGRESS_WINDOW_HEIGHT: f64 = 180.0;
pub const PROGRESS_WINDOW_GAP: f64 = 8.0;
pub const PROGRESS_WINDOW_OUTER_WIDTH: f64 = PROGRESS_WINDOW_WIDTH + 16.0;
pub const PROGRESS_WINDOW_OUTER_HEIGHT: f64 = PROGRESS_WINDOW_HEIGHT + 48.0;
const PROGRESS_WINDOW_OVERFLOW_OFFSET: f64 = 24.0;
const CREATE_ZIP_BATCH_WAIT_MS: u64 = 400;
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

fn app_background_color(app: &tauri::AppHandle) -> Color {
    let preference = app
        .path()
        .app_data_dir()
        .ok()
        .map(|dir| load_settings_from(&settings_file(&dir)).theme)
        .unwrap_or_default();
    window_background_color(preference, system_uses_dark_theme())
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct WorkArea {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

/// 진행 창을 작업 영역 안에 겹치지 않게 타일식으로 배치하고, 한 창이면 가운데에 둔다.
/// 화면에 다 들어가지 않는 창은 겹치지 않는 칸 위에 계단식으로 조금씩 어긋나게 둔다.
pub fn progress_window_positions(work_area: WorkArea, count: usize) -> Vec<(f64, f64)> {
    if count == 0 {
        return Vec::new();
    }
    let cell_width = PROGRESS_WINDOW_OUTER_WIDTH + PROGRESS_WINDOW_GAP;
    let cell_height = PROGRESS_WINDOW_OUTER_HEIGHT + PROGRESS_WINDOW_GAP;
    let max_cols = (((work_area.width + PROGRESS_WINDOW_GAP) / cell_width).floor() as usize).max(1);
    let max_rows =
        (((work_area.height + PROGRESS_WINDOW_GAP) / cell_height).floor() as usize).max(1);
    let capacity = max_cols * max_rows;

    if count <= capacity {
        let cols = count.min(max_cols);
        let rows = count.div_ceil(cols);
        let grid_width = cols as f64 * cell_width - PROGRESS_WINDOW_GAP;
        let grid_height = rows as f64 * cell_height - PROGRESS_WINDOW_GAP;
        let origin_x = work_area.x + ((work_area.width - grid_width) / 2.0).max(0.0);
        let origin_y = work_area.y + ((work_area.height - grid_height) / 2.0).max(0.0);
        return (0..count)
            .map(|index| {
                let col = index % cols;
                let row = index / cols;
                (
                    origin_x + col as f64 * cell_width,
                    origin_y + row as f64 * cell_height,
                )
            })
            .collect();
    }

    let grid_width = max_cols as f64 * cell_width - PROGRESS_WINDOW_GAP;
    let grid_height = max_rows as f64 * cell_height - PROGRESS_WINDOW_GAP;
    let origin_x = work_area.x + ((work_area.width - grid_width) / 2.0).max(0.0);
    let origin_y = work_area.y + ((work_area.height - grid_height) / 2.0).max(0.0);
    let max_x = work_area.x + (work_area.width - PROGRESS_WINDOW_OUTER_WIDTH).max(0.0);
    let max_y = work_area.y + (work_area.height - PROGRESS_WINDOW_OUTER_HEIGHT).max(0.0);
    (0..count)
        .map(|index| {
            if index < capacity {
                let col = index % max_cols;
                let row = index / max_cols;
                (
                    origin_x + col as f64 * cell_width,
                    origin_y + row as f64 * cell_height,
                )
            } else {
                let extra = index - capacity;
                let slot = extra % capacity;
                let layer = 1 + extra / capacity;
                let col = slot % max_cols;
                let row = slot / max_cols;
                let offset = PROGRESS_WINDOW_OVERFLOW_OFFSET * layer as f64;
                (
                    (origin_x + col as f64 * cell_width + offset)
                        .min(max_x)
                        .max(work_area.x),
                    (origin_y + row as f64 * cell_height + offset)
                        .min(max_y)
                        .max(work_area.y),
                )
            }
        })
        .collect()
}

fn primary_work_area(app: &tauri::AppHandle) -> Option<WorkArea> {
    let monitor = app.primary_monitor().ok().flatten()?;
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

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct ProgressWindowSpec {
    pub title: &'static str,
    pub width: f64,
    pub height: f64,
    pub always_on_top: bool,
    pub resizable: bool,
}

pub fn progress_window_spec() -> ProgressWindowSpec {
    ProgressWindowSpec {
        title: PROGRESS_WINDOW_TITLE,
        width: PROGRESS_WINDOW_WIDTH,
        height: PROGRESS_WINDOW_HEIGHT,
        always_on_top: true,
        resizable: false,
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum LaunchAction {
    Open,
    ExtractHere,
    ExtractEach,
    CreateZip,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LaunchRequest {
    pub action: LaunchAction,
    pub paths: Vec<String>,
}

/// 실행 인자(첫 번째 실행 파일 경로 포함)를 앱이 처리할 요청으로 바꾼다.
pub fn parse_launch_args(args: &[String]) -> Option<LaunchRequest> {
    let mut action: Option<LaunchAction> = None;
    let mut paths = Vec::new();

    for arg in args.iter().skip(1) {
        match arg.as_str() {
            "--extract-here" => action = Some(LaunchAction::ExtractHere),
            "--extract-to-name-folder" | "--extract-each" => {
                action = Some(LaunchAction::ExtractEach)
            }
            "--create-zip" => action = Some(LaunchAction::CreateZip),
            value if value.starts_with('-') => continue,
            value => paths.push(value.to_string()),
        }
    }

    if paths.is_empty() {
        return None;
    }
    Some(LaunchRequest {
        action: action.unwrap_or(LaunchAction::Open),
        paths,
    })
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum LaunchPlan {
    Main(Option<LaunchRequest>),
    Progress(Vec<LaunchRequest>),
}

/// 탐색기에서 여러 항목을 골라 압축하기를 실행하면 항목마다 따로 실행 인자가 올 수 있다.
/// 짧은 시간 안에 들어온 압축하기 경로를 모아 한 진행 창에서 하나의 ZIP으로 묶는다.
#[derive(Default)]
pub struct CreateZipBatch {
    state: Mutex<CreateZipBatchState>,
}

#[derive(Default)]
struct CreateZipBatchState {
    pending: Vec<String>,
    scheduled: bool,
}

impl CreateZipBatch {
    /// 경로를 모으고, 이번 요청으로 모으기 작업을 새로 예약해야 하면 `true`를 돌려준다.
    pub fn push(&self, paths: Vec<String>) -> bool {
        if paths.is_empty() {
            return false;
        }
        let Ok(mut state) = self.state.lock() else {
            return false;
        };
        state.pending.extend(paths);
        if state.scheduled {
            return false;
        }
        state.scheduled = true;
        true
    }

    pub fn take(&self) -> Vec<String> {
        let Ok(mut state) = self.state.lock() else {
            return Vec::new();
        };
        state.scheduled = false;
        let pending = std::mem::take(&mut state.pending);
        let mut seen = HashSet::new();
        pending
            .into_iter()
            .filter(|path| seen.insert(path.to_lowercase()))
            .collect()
    }
}

/// 우클릭 풀기·압축하기 요청은 메인 창을 거치지 않고 진행 창 요청으로 나눈다.
/// 풀기는 압축 파일마다 창을 나누고, 압축하기는 선택한 항목을 한 창에서 묶는다.
pub fn plan_launch(request: Option<LaunchRequest>) -> LaunchPlan {
    match request {
        Some(request) if is_progress_extract(request.action) => {
            let requests = request
                .paths
                .into_iter()
                .map(|path| LaunchRequest {
                    action: request.action,
                    paths: vec![path],
                })
                .collect();
            LaunchPlan::Progress(requests)
        }
        Some(request) if request.action == LaunchAction::CreateZip => {
            LaunchPlan::Progress(vec![request])
        }
        other => LaunchPlan::Main(other),
    }
}

fn is_progress_extract(action: LaunchAction) -> bool {
    matches!(
        action,
        LaunchAction::ExtractHere | LaunchAction::ExtractEach
    )
}

#[derive(Default)]
pub struct LaunchQueue {
    pending: Mutex<VecDeque<LaunchRequest>>,
    frontend_ready: AtomicBool,
}

impl LaunchQueue {
    pub fn push(&self, request: LaunchRequest) {
        if let Ok(mut pending) = self.pending.lock() {
            pending.push_back(request);
        }
    }

    pub fn take_all(&self) -> Vec<LaunchRequest> {
        self.pending
            .lock()
            .map(|mut pending| pending.drain(..).collect())
            .unwrap_or_default()
    }

    pub fn mark_frontend_ready(&self) {
        self.frontend_ready.store(true, Ordering::SeqCst);
    }

    pub fn reset_frontend_ready(&self) {
        self.frontend_ready.store(false, Ordering::SeqCst);
    }

    pub fn is_frontend_ready(&self) -> bool {
        self.frontend_ready.load(Ordering::SeqCst)
    }
}

struct ProgressEntry {
    request: LaunchRequest,
    slot: usize,
}

#[derive(Default)]
pub struct ProgressRegistry {
    next_id: AtomicUsize,
    requests: Mutex<HashMap<String, ProgressEntry>>,
}

impl ProgressRegistry {
    pub fn next_label(&self) -> String {
        let id = self.next_id.fetch_add(1, Ordering::SeqCst) + 1;
        format!("{PROGRESS_WINDOW_LABEL_PREFIX}{id}")
    }

    pub fn register(&self, label: &str, request: LaunchRequest) {
        if let Ok(mut requests) = self.requests.lock() {
            let mut slot = 0;
            while requests.values().any(|entry| entry.slot == slot) {
                slot += 1;
            }
            requests.insert(label.to_string(), ProgressEntry { request, slot });
        }
    }

    pub fn get(&self, label: &str) -> Option<LaunchRequest> {
        self.requests
            .lock()
            .ok()
            .and_then(|requests| requests.get(label).map(|entry| entry.request.clone()))
    }

    pub fn active_labels(&self) -> Vec<String> {
        self.requests
            .lock()
            .map(|requests| {
                let mut active: Vec<(usize, String)> = requests
                    .iter()
                    .map(|(label, entry)| (entry.slot, label.clone()))
                    .collect();
                active.sort();
                active.into_iter().map(|(_, label)| label).collect()
            })
            .unwrap_or_default()
    }

    pub fn remove(&self, label: &str) {
        if let Ok(mut requests) = self.requests.lock() {
            requests.remove(label);
        }
    }
}

pub fn queue_request(app: &tauri::AppHandle, request: LaunchRequest) {
    if let Some(queue) = app.try_state::<LaunchQueue>() {
        queue.push(request);
    }
}

pub fn is_frontend_ready(app: &tauri::AppHandle) -> bool {
    app.try_state::<LaunchQueue>()
        .map(|queue| queue.is_frontend_ready())
        .unwrap_or(false)
}

fn focus_window(window: &WebviewWindow) {
    if window.is_minimized().unwrap_or(false) {
        let _ = window.unminimize();
    }
    if !window.is_visible().unwrap_or(true) {
        let _ = window.show();
    }
    let _ = window.set_focus();
}

pub fn focus_main_window(app: &tauri::AppHandle) {
    if let Some(window) = app.get_webview_window(MAIN_WINDOW_LABEL) {
        focus_window(&window);
    }
}

pub fn open_main_window(app: &tauri::AppHandle) -> tauri::Result<WebviewWindow> {
    if let Some(queue) = app.try_state::<LaunchQueue>() {
        queue.reset_frontend_ready();
    }
    WebviewWindowBuilder::new(app, MAIN_WINDOW_LABEL, WebviewUrl::App("index.html".into()))
        .title(MAIN_WINDOW_TITLE)
        .inner_size(1000.0, 720.0)
        .min_inner_size(390.0, 480.0)
        .decorations(false)
        .background_color(app_background_color(app))
        .visible(true)
        .build()
}

pub fn open_progress_window(
    app: &tauri::AppHandle,
    request: LaunchRequest,
) -> tauri::Result<WebviewWindow> {
    let registry = app.state::<ProgressRegistry>();
    let label = registry.next_label();
    registry.register(&label, request);
    let active_labels = registry.active_labels();
    let positions = primary_work_area(app)
        .map(|work_area| progress_window_positions(work_area, active_labels.len()));
    if let Some(positions) = &positions {
        for (index, active_label) in active_labels.iter().enumerate() {
            if active_label == &label {
                continue;
            }
            if let (Some(window), Some(&(x, y))) =
                (app.get_webview_window(active_label), positions.get(index))
            {
                let _ = window.set_position(LogicalPosition::new(x, y));
            }
        }
    }
    let new_index = active_labels
        .iter()
        .position(|active_label| active_label == &label)
        .unwrap_or(0);
    let spec = progress_window_spec();
    let mut builder =
        WebviewWindowBuilder::new(app, label.clone(), WebviewUrl::App("index.html".into()))
            .title(spec.title)
            .inner_size(spec.width, spec.height)
            .resizable(spec.resizable)
            .minimizable(false)
            .maximizable(false)
            .always_on_top(spec.always_on_top)
            .background_color(app_background_color(app));
    builder = match positions.as_ref().and_then(|list| list.get(new_index)) {
        Some(&(x, y)) => builder.position(x, y),
        None => builder.center(),
    };
    let built = builder.build();
    let window = match built {
        Ok(window) => window,
        Err(error) => {
            registry.remove(&label);
            return Err(error);
        }
    };
    let handle = app.clone();
    let cleanup_label = label;
    window.on_window_event(move |event| {
        if let tauri::WindowEvent::Destroyed = event {
            if let Some(registry) = handle.try_state::<ProgressRegistry>() {
                registry.remove(&cleanup_label);
            }
        }
    });
    Ok(window)
}

fn show_main_window(app: &tauri::AppHandle, request: Option<LaunchRequest>) {
    if let Some(request) = request {
        queue_request(app, request);
    }
    let existing = app.get_webview_window(MAIN_WINDOW_LABEL);
    let existed = existing.is_some();
    let window = existing.or_else(|| open_main_window(app).ok());
    if let Some(window) = window {
        focus_window(&window);
        if existed && is_frontend_ready(app) {
            let _ = app.emit("launch-request", ());
        }
    }
}

fn open_progress_requests(
    app: &tauri::AppHandle,
    requests: Vec<LaunchRequest>,
    fallback: Option<LaunchRequest>,
) {
    let mut opened = false;
    for request in requests {
        if open_progress_window(app, request).is_ok() {
            opened = true;
        }
    }
    if !opened {
        show_main_window(app, fallback);
    }
}

fn queue_create_zip(app: &tauri::AppHandle, paths: Vec<String>) {
    let Some(batch) = app.try_state::<CreateZipBatch>() else {
        let request = LaunchRequest {
            action: LaunchAction::CreateZip,
            paths,
        };
        open_progress_requests(app, vec![request.clone()], Some(request));
        return;
    };
    if !batch.push(paths) {
        return;
    }
    let app_handle = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(CREATE_ZIP_BATCH_WAIT_MS));
        let handle = app_handle.clone();
        let _ = app_handle.run_on_main_thread(move || {
            let Some(batch) = handle.try_state::<CreateZipBatch>() else {
                return;
            };
            let paths = batch.take();
            if paths.is_empty() {
                return;
            }
            let request = LaunchRequest {
                action: LaunchAction::CreateZip,
                paths,
            };
            open_progress_requests(&handle, vec![request.clone()], Some(request));
        });
    });
}

/// 우클릭 풀기·압축하기 요청은 진행 창만 열고, 그 외 요청은 메인 창을 열거나 기존 메인 창에 전달한다.
pub fn handle_launch(app: &tauri::AppHandle, request: Option<LaunchRequest>) {
    if let Some(current) = &request {
        if current.action == LaunchAction::CreateZip {
            queue_create_zip(app, current.paths.clone());
            return;
        }
    }
    match plan_launch(request.clone()) {
        LaunchPlan::Main(request) => show_main_window(app, request),
        LaunchPlan::Progress(requests) => open_progress_requests(app, requests, request),
    }
}

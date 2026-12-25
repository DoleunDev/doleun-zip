use std::collections::{HashMap, VecDeque};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::Mutex;

use serde::Serialize;
use tauri::{Emitter, Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder};

pub const MAIN_WINDOW_LABEL: &str = "main";
pub const MAIN_WINDOW_TITLE: &str = "Doleun_Zip";
pub const PROGRESS_WINDOW_TITLE: &str = MAIN_WINDOW_TITLE;
pub const PROGRESS_WINDOW_LABEL_PREFIX: &str = "progress-";
pub const PROGRESS_WINDOW_WIDTH: f64 = 400.0;
pub const PROGRESS_WINDOW_HEIGHT: f64 = 180.0;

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

/// 우클릭 풀기 요청은 메인 창을 거치지 않고 압축 파일마다 진행 창 요청으로 나눈다.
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

#[derive(Default)]
pub struct ProgressRegistry {
    next_id: AtomicUsize,
    requests: Mutex<HashMap<String, LaunchRequest>>,
}

impl ProgressRegistry {
    pub fn next_label(&self) -> String {
        let id = self.next_id.fetch_add(1, Ordering::SeqCst) + 1;
        format!("{PROGRESS_WINDOW_LABEL_PREFIX}{id}")
    }

    pub fn register(&self, label: &str, request: LaunchRequest) {
        if let Ok(mut requests) = self.requests.lock() {
            requests.insert(label.to_string(), request);
        }
    }

    pub fn get(&self, label: &str) -> Option<LaunchRequest> {
        self.requests
            .lock()
            .ok()
            .and_then(|requests| requests.get(label).cloned())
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
    let spec = progress_window_spec();
    let built = WebviewWindowBuilder::new(app, label.clone(), WebviewUrl::App("index.html".into()))
        .title(spec.title)
        .inner_size(spec.width, spec.height)
        .resizable(spec.resizable)
        .minimizable(false)
        .maximizable(false)
        .always_on_top(spec.always_on_top)
        .center()
        .build();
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

/// 우클릭 풀기 요청은 진행 창만 열고, 그 외 요청은 메인 창을 열거나 기존 메인 창에 전달한다.
pub fn handle_launch(app: &tauri::AppHandle, request: Option<LaunchRequest>) {
    match plan_launch(request.clone()) {
        LaunchPlan::Main(request) => show_main_window(app, request),
        LaunchPlan::Progress(requests) => {
            let mut opened = false;
            for request in requests {
                if open_progress_window(app, request).is_ok() {
                    opened = true;
                }
            }
            if !opened {
                show_main_window(app, request);
            }
        }
    }
}

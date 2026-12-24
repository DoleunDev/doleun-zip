use std::collections::VecDeque;
use std::sync::Mutex;

use serde::Serialize;
use tauri::Manager;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum LaunchAction {
    Open,
    ExtractHere,
    ExtractToNameFolder,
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
            "--extract-to-name-folder" => action = Some(LaunchAction::ExtractToNameFolder),
            "--extract-each" => action = Some(LaunchAction::ExtractEach),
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

#[derive(Default)]
pub struct LaunchQueue {
    pending: Mutex<VecDeque<LaunchRequest>>,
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
}

pub fn queue_request(app: &tauri::AppHandle, request: LaunchRequest) {
    if let Some(queue) = app.try_state::<LaunchQueue>() {
        queue.push(request);
    }
}

pub fn focus_main_window(app: &tauri::AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
    }
}

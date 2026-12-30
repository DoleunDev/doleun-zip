use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{self, Receiver, RecvTimeoutError, Sender};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use tauri::{Emitter, Manager};

use crate::archive::{list_archive_entries, read_entry, ArchiveListing};
use crate::conflict::{ConflictAction, ConflictResolution};
use crate::create::{
    create_zip_with_conflict_and_journal, inspect_paths as inspect_path_infos, CreateResult,
    CreateZipRequest, PathInfo,
};
use crate::error::AppError;
use crate::extract::{extract_archive_with_conflict, ExtractRequest, ExtractResult};
use crate::reading::{
    load_reading_position, reading_positions_file, save_reading_position as store_reading_position,
    ReadingPosition,
};
use crate::settings::{load_settings_from, save_settings_to, settings_file, Settings};
use crate::update::{check_for_update_with, install_update_with, TauriUpdateGateway, UpdateInfo};

struct Job {
    cancel: Arc<AtomicBool>,
    conflict_tx: Sender<ConflictResolution>,
}

#[derive(Clone, Default)]
pub struct JobRegistry {
    jobs: Arc<Mutex<HashMap<String, Job>>>,
}

impl JobRegistry {
    pub fn register(
        &self,
        job_id: &str,
        cancel: Arc<AtomicBool>,
        conflict_tx: Sender<ConflictResolution>,
    ) {
        if let Ok(mut jobs) = self.jobs.lock() {
            jobs.insert(
                job_id.to_string(),
                Job {
                    cancel,
                    conflict_tx,
                },
            );
        }
    }

    pub fn unregister(&self, job_id: &str) {
        if let Ok(mut jobs) = self.jobs.lock() {
            jobs.remove(job_id);
        }
    }

    pub fn cancel(&self, job_id: &str) {
        if let Ok(jobs) = self.jobs.lock() {
            if let Some(job) = jobs.get(job_id) {
                job.cancel.store(true, Ordering::SeqCst);
            }
        }
    }

    pub fn resolve_conflict(
        &self,
        job_id: &str,
        resolution: ConflictResolution,
    ) -> Result<(), AppError> {
        let sender = self
            .jobs
            .lock()
            .ok()
            .and_then(|jobs| jobs.get(job_id).map(|job| job.conflict_tx.clone()));
        match sender {
            Some(tx) => tx
                .send(resolution)
                .map_err(|_| AppError::conflict_not_pending()),
            None => Err(AppError::conflict_not_pending()),
        }
    }
}

fn wait_for_conflict(rx: &Receiver<ConflictResolution>, cancel: &AtomicBool) -> ConflictResolution {
    loop {
        if cancel.load(Ordering::SeqCst) {
            return ConflictResolution {
                action: ConflictAction::Skip,
                apply_all: false,
            };
        }
        match rx.recv_timeout(Duration::from_millis(20)) {
            Ok(resolution) => return resolution,
            Err(RecvTimeoutError::Timeout) => continue,
            Err(RecvTimeoutError::Disconnected) => {
                return ConflictResolution {
                    action: ConflictAction::Skip,
                    apply_all: false,
                };
            }
        }
    }
}

#[tauri::command]
pub fn list_archive(path: String, password: Option<String>) -> Result<ArchiveListing, AppError> {
    list_archive_entries(Path::new(&path), password.as_deref())
}

#[tauri::command]
pub fn read_archive_entry(
    path: String,
    entry_path: String,
    password: Option<String>,
) -> Result<tauri::ipc::Response, AppError> {
    let bytes = read_entry(Path::new(&path), &entry_path, password.as_deref())?;
    Ok(tauri::ipc::Response::new(bytes))
}

fn settings_path(app: &tauri::AppHandle) -> Result<PathBuf, AppError> {
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|_| AppError::io_error())?;
    Ok(settings_file(&dir))
}

#[tauri::command]
pub fn get_settings(app: tauri::AppHandle) -> Result<Settings, AppError> {
    let path = settings_path(&app)?;
    let mut settings = load_settings_from(&path);
    settings.file_association = crate::windows_integration::file_associations_enabled();
    Ok(settings)
}

#[tauri::command]
pub fn save_settings(app: tauri::AppHandle, settings: Settings) -> Result<Settings, AppError> {
    let path = settings_path(&app)?;
    if crate::windows_integration::file_associations_enabled() != settings.file_association {
        crate::windows_integration::apply_file_association_setting(settings.file_association)?;
    }
    save_settings_to(&path, &settings)?;
    let mut saved = load_settings_from(&path);
    saved.file_association = crate::windows_integration::file_associations_enabled();
    Ok(saved)
}

#[tauri::command]
pub async fn check_for_update(app: tauri::AppHandle) -> Result<Option<UpdateInfo>, AppError> {
    let path = settings_path(&app)?;
    let settings = load_settings_from(&path);
    let gateway = TauriUpdateGateway::new(app);
    check_for_update_with(&gateway, &settings).await
}

#[tauri::command]
pub async fn install_update(app: tauri::AppHandle) -> Result<(), AppError> {
    let gateway = TauriUpdateGateway::new(app);
    install_update_with(&gateway).await
}

#[tauri::command]
pub fn take_launch_requests(
    app: tauri::AppHandle,
    queue: tauri::State<'_, crate::launch::LaunchQueue>,
) -> Vec<crate::launch::LaunchRequest> {
    queue.mark_frontend_ready();
    let requests = queue.take_all();
    crate::launch::focus_main_window(&app);
    requests
}

#[tauri::command]
pub fn is_progress_window(window: tauri::WebviewWindow) -> bool {
    window
        .label()
        .starts_with(crate::launch::PROGRESS_WINDOW_LABEL_PREFIX)
}

#[tauri::command]
pub fn get_progress_request(
    window: tauri::WebviewWindow,
    registry: tauri::State<'_, crate::launch::ProgressRegistry>,
) -> Option<crate::launch::LaunchRequest> {
    registry.get(window.label())
}

#[tauri::command]
pub fn close_progress_window(window: tauri::WebviewWindow) -> Result<(), AppError> {
    if !window
        .label()
        .starts_with(crate::launch::PROGRESS_WINDOW_LABEL_PREFIX)
    {
        return Err(AppError::io_error());
    }
    window.destroy().map_err(|_| AppError::io_error())
}

#[tauri::command]
pub fn switch_window_profile(
    app: tauri::AppHandle,
    profile: crate::window_state::WindowProfileKind,
) -> Result<(), AppError> {
    let window = app
        .get_webview_window(crate::launch::MAIN_WINDOW_LABEL)
        .ok_or_else(AppError::io_error)?;
    crate::window_state::switch_main_window_profile(&app, &window, profile)
}

#[tauri::command]
pub fn open_default_apps_settings() -> Result<(), AppError> {
    crate::windows_integration::open_default_apps_settings()
}

#[tauri::command]
pub fn get_file_association_issue() -> Option<String> {
    crate::windows_integration::first_missing_association_extension()
}

#[tauri::command]
pub fn open_with_for_extension(extension: String) -> Result<(), AppError> {
    crate::windows_integration::open_with_for_extension(&extension)
}

fn reading_positions_path(app: &tauri::AppHandle) -> Result<PathBuf, AppError> {
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|_| AppError::io_error())?;
    Ok(reading_positions_file(&dir))
}

#[tauri::command]
pub fn get_reading_position(
    app: tauri::AppHandle,
    path: String,
) -> Result<Option<ReadingPosition>, AppError> {
    let file = reading_positions_path(&app)?;
    Ok(load_reading_position(&file, Path::new(&path)))
}

#[tauri::command]
pub fn save_reading_position(
    app: tauri::AppHandle,
    path: String,
    position: ReadingPosition,
) -> Result<(), AppError> {
    let file = reading_positions_path(&app)?;
    store_reading_position(&file, Path::new(&path), &position)
}

#[tauri::command]
pub fn inspect_paths(paths: Vec<String>) -> Result<Vec<PathInfo>, AppError> {
    inspect_path_infos(&paths)
}

#[tauri::command]
pub async fn create_zip(
    app: tauri::AppHandle,
    jobs: tauri::State<'_, JobRegistry>,
    request: CreateZipRequest,
) -> Result<CreateResult, AppError> {
    let registry = jobs.inner().clone();
    let cancel = Arc::new(AtomicBool::new(false));
    let (conflict_tx, conflict_rx) = mpsc::channel();
    let job_id = request.job_id.clone();
    registry.register(&job_id, cancel.clone(), conflict_tx);
    let app_handle = app.clone();
    let journal_file = app
        .path()
        .app_data_dir()
        .ok()
        .map(|dir| crate::create_journal::create_journal_file(&dir));

    let outcome = tauri::async_runtime::spawn_blocking(move || {
        let cancel_for_conflict = cancel.clone();
        create_zip_with_conflict_and_journal(
            &request,
            cancel.as_ref(),
            |progress| {
                let _ = app_handle.emit("create-progress", progress);
            },
            |prompt| {
                let _ = app_handle.emit("create-conflict", prompt);
                Ok(wait_for_conflict(
                    &conflict_rx,
                    cancel_for_conflict.as_ref(),
                ))
            },
            journal_file.as_deref(),
        )
    })
    .await
    .unwrap_or_else(|_| Err(AppError::creation_failed()));

    registry.unregister(&job_id);
    outcome
}

#[tauri::command]
pub fn cancel_create(jobs: tauri::State<'_, JobRegistry>, job_id: String) -> Result<(), AppError> {
    jobs.cancel(&job_id);
    Ok(())
}

#[tauri::command]
pub async fn extract_archive(
    app: tauri::AppHandle,
    jobs: tauri::State<'_, JobRegistry>,
    request: ExtractRequest,
) -> Result<ExtractResult, AppError> {
    let registry = jobs.inner().clone();
    let cancel = Arc::new(AtomicBool::new(false));
    let (conflict_tx, conflict_rx) = mpsc::channel();
    let job_id = request.job_id.clone();
    registry.register(&job_id, cancel.clone(), conflict_tx);
    let app_handle = app.clone();

    let outcome = tauri::async_runtime::spawn_blocking(move || {
        let cancel_for_conflict = cancel.clone();
        extract_archive_with_conflict(
            &request,
            cancel.as_ref(),
            |progress| {
                let _ = app_handle.emit("extract-progress", progress);
            },
            |prompt| {
                let _ = app_handle.emit("extract-conflict", prompt);
                Ok(wait_for_conflict(
                    &conflict_rx,
                    cancel_for_conflict.as_ref(),
                ))
            },
        )
    })
    .await
    .unwrap_or_else(|_| Err(AppError::extraction_failed()));

    registry.unregister(&job_id);
    outcome
}

#[tauri::command]
pub fn cancel_extract(jobs: tauri::State<'_, JobRegistry>, job_id: String) -> Result<(), AppError> {
    jobs.cancel(&job_id);
    Ok(())
}

#[tauri::command]
pub fn resolve_conflict(
    jobs: tauri::State<'_, JobRegistry>,
    job_id: String,
    resolution: ConflictResolution,
) -> Result<(), AppError> {
    jobs.resolve_conflict(&job_id, resolution)
}

#[tauri::command]
pub fn reveal_folder(path: String) -> Result<(), AppError> {
    #[cfg(target_os = "windows")]
    {
        std::process::Command::new("explorer")
            .arg(&path)
            .spawn()
            .map_err(|_| AppError::io_error())?;
        Ok(())
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = path;
        Err(AppError::io_error())
    }
}

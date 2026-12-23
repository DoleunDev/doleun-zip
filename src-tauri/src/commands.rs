use std::collections::HashMap;
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{self, Receiver, RecvTimeoutError, Sender};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use tauri::Emitter;

use crate::archive::{list_archive_entries, ArchiveListing};
use crate::conflict::{ConflictAction, ConflictPolicy};
use crate::error::AppError;
use crate::extract::{extract_zip_with_conflict, ExtractRequest, ExtractResult};

struct Job {
    cancel: Arc<AtomicBool>,
    conflict_tx: Sender<ConflictPolicy>,
}

#[derive(Clone, Default)]
pub struct JobRegistry {
    jobs: Arc<Mutex<HashMap<String, Job>>>,
}

impl JobRegistry {
    fn register(&self, job_id: &str, cancel: Arc<AtomicBool>, conflict_tx: Sender<ConflictPolicy>) {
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

    fn unregister(&self, job_id: &str) {
        if let Ok(mut jobs) = self.jobs.lock() {
            jobs.remove(job_id);
        }
    }

    fn cancel(&self, job_id: &str) {
        if let Ok(jobs) = self.jobs.lock() {
            if let Some(job) = jobs.get(job_id) {
                job.cancel.store(true, Ordering::SeqCst);
            }
        }
    }

    fn resolve_conflict(&self, job_id: &str, policy: ConflictPolicy) -> Result<(), AppError> {
        let sender = self
            .jobs
            .lock()
            .ok()
            .and_then(|jobs| jobs.get(job_id).map(|job| job.conflict_tx.clone()));
        match sender {
            Some(tx) => tx.send(policy).map_err(|_| AppError::extraction_failed()),
            None => Err(AppError::extraction_failed()),
        }
    }
}

fn wait_for_conflict(rx: &Receiver<ConflictPolicy>, cancel: &AtomicBool) -> ConflictPolicy {
    loop {
        if cancel.load(Ordering::SeqCst) {
            return ConflictPolicy {
                action: ConflictAction::Skip,
                apply_all: false,
            };
        }
        match rx.recv_timeout(Duration::from_millis(20)) {
            Ok(policy) => return policy,
            Err(RecvTimeoutError::Timeout) => continue,
            Err(RecvTimeoutError::Disconnected) => {
                return ConflictPolicy {
                    action: ConflictAction::Skip,
                    apply_all: false,
                };
            }
        }
    }
}

#[tauri::command]
pub fn list_archive(path: String) -> Result<ArchiveListing, AppError> {
    list_archive_entries(Path::new(&path))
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
        extract_zip_with_conflict(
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
    policy: ConflictPolicy,
) -> Result<(), AppError> {
    jobs.resolve_conflict(&job_id, policy)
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

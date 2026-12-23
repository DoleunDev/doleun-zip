use std::collections::HashMap;
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

use tauri::Emitter;

use crate::archive::{list_archive_entries, ArchiveListing};
use crate::error::AppError;
use crate::extract::{extract_zip, ExtractProgress, ExtractRequest, ExtractResult};

#[derive(Clone, Default)]
pub struct JobRegistry {
    jobs: Arc<Mutex<HashMap<String, Arc<AtomicBool>>>>,
}

impl JobRegistry {
    fn register(&self, job_id: &str, cancel: Arc<AtomicBool>) {
        if let Ok(mut jobs) = self.jobs.lock() {
            jobs.insert(job_id.to_string(), cancel);
        }
    }

    fn unregister(&self, job_id: &str) {
        if let Ok(mut jobs) = self.jobs.lock() {
            jobs.remove(job_id);
        }
    }

    fn cancel(&self, job_id: &str) {
        if let Ok(jobs) = self.jobs.lock() {
            if let Some(flag) = jobs.get(job_id) {
                flag.store(true, Ordering::SeqCst);
            }
        }
    }
}

#[tauri::command]
pub fn list_archive(path: String) -> Result<ArchiveListing, AppError> {
    list_archive_entries(Path::new(&path))
}

pub fn run_extract<F>(
    request: &ExtractRequest,
    cancel: &AtomicBool,
    on_progress: F,
) -> Result<ExtractResult, AppError>
where
    F: FnMut(ExtractProgress),
{
    extract_zip(request, cancel, on_progress)
}

#[tauri::command]
pub async fn extract_archive(
    app: tauri::AppHandle,
    jobs: tauri::State<'_, JobRegistry>,
    request: ExtractRequest,
) -> Result<ExtractResult, AppError> {
    let registry = jobs.inner().clone();
    let cancel = Arc::new(AtomicBool::new(false));
    registry.register(&request.job_id, cancel.clone());
    let job_id = request.job_id.clone();
    let app_handle = app.clone();

    let outcome = tauri::async_runtime::spawn_blocking(move || {
        run_extract(&request, cancel.as_ref(), |progress| {
            let _ = app_handle.emit("extract-progress", progress);
        })
    })
    .await
    .unwrap_or_else(|_| Err(AppError::extraction_failed()));

    registry.unregister(&job_id);
    outcome
}

#[tauri::command]
pub fn cancel_extract(
    jobs: tauri::State<'_, JobRegistry>,
    job_id: String,
) -> Result<(), AppError> {
    jobs.cancel(&job_id);
    Ok(())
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

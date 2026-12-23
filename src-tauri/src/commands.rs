use std::path::Path;

use crate::archive::{list_archive_entries, ArchiveListing};
use crate::error::AppError;

#[tauri::command]
pub fn list_archive(path: String) -> Result<ArchiveListing, AppError> {
    list_archive_entries(Path::new(&path))
}

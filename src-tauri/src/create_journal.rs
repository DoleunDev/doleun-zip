use std::collections::BTreeMap;
use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use serde::{Deserialize, Serialize};

static JOURNAL_LOCK: Mutex<()> = Mutex::new(());

pub fn create_journal_file(app_data_dir: &Path) -> PathBuf {
    app_data_dir.join("create-journal.json")
}

#[derive(Debug, Default, Serialize, Deserialize)]
struct JournalData {
    #[serde(default)]
    jobs: BTreeMap<String, JournalJob>,
}

#[derive(Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct JournalJob {
    #[serde(default)]
    temp_paths: Vec<String>,
    #[serde(default)]
    spool_paths: Vec<String>,
    #[serde(default)]
    backups: Vec<JournalBackup>,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct JournalBackup {
    backup_path: String,
    final_path: String,
}

#[derive(Clone)]
pub struct CreateJournal {
    journal_file: PathBuf,
    job_id: String,
}

impl CreateJournal {
    pub fn start(
        journal_file: &Path,
        job_id: &str,
        temp_paths: &[PathBuf],
        spool_paths: &[PathBuf],
    ) -> Self {
        let journal = Self {
            journal_file: journal_file.to_path_buf(),
            job_id: job_id.to_string(),
        };
        journal.update(|data| {
            data.jobs.insert(
                job_id.to_string(),
                JournalJob {
                    temp_paths: temp_paths
                        .iter()
                        .map(|path| path.to_string_lossy().into_owned())
                        .collect(),
                    spool_paths: spool_paths
                        .iter()
                        .map(|path| path.to_string_lossy().into_owned())
                        .collect(),
                    backups: Vec::new(),
                },
            );
        });
        journal
    }

    pub fn add_temp_path(&self, path: &Path) {
        let path = path.to_string_lossy().into_owned();
        self.update(|data| {
            if let Some(job) = data.jobs.get_mut(&self.job_id) {
                if !job.temp_paths.contains(&path) {
                    job.temp_paths.push(path);
                }
            }
        });
    }

    pub fn add_backup(&self, backup_path: &Path, final_path: &Path) {
        let backup = JournalBackup {
            backup_path: backup_path.to_string_lossy().into_owned(),
            final_path: final_path.to_string_lossy().into_owned(),
        };
        self.update(|data| {
            if let Some(job) = data.jobs.get_mut(&self.job_id) {
                if !job
                    .backups
                    .iter()
                    .any(|existing| existing.backup_path == backup.backup_path)
                {
                    job.backups.push(JournalBackup {
                        backup_path: backup.backup_path.clone(),
                        final_path: backup.final_path.clone(),
                    });
                }
            }
        });
    }

    pub fn finish(&self) {
        self.update(|data| {
            data.jobs.remove(&self.job_id);
        });
    }

    fn update<F: FnOnce(&mut JournalData)>(&self, change: F) {
        let _guard = lock_journal();
        let mut data = load_journal(&self.journal_file);
        change(&mut data);
        let _ = save_journal(&self.journal_file, &data);
    }
}

fn lock_journal() -> std::sync::MutexGuard<'static, ()> {
    JOURNAL_LOCK
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

fn load_journal(journal_file: &Path) -> JournalData {
    fs::read(journal_file)
        .ok()
        .and_then(|bytes| serde_json::from_slice::<JournalData>(&bytes).ok())
        .unwrap_or_default()
}

fn journal_temp_file(journal_file: &Path) -> PathBuf {
    journal_file.with_extension("json.tmp")
}

fn save_journal(journal_file: &Path, data: &JournalData) -> io::Result<()> {
    if let Some(parent) = journal_file.parent() {
        fs::create_dir_all(parent)?;
    }
    let bytes = serde_json::to_vec_pretty(data).map_err(io::Error::other)?;
    let temp = journal_temp_file(journal_file);
    if let Err(error) = fs::write(&temp, bytes) {
        let _ = fs::remove_file(&temp);
        return Err(error);
    }
    if fs::rename(&temp, journal_file).is_err() {
        let _ = fs::remove_file(&temp);
        return Err(io::Error::last_os_error());
    }
    Ok(())
}

pub fn cleanup_interrupted_creates(app_data_dir: &Path) {
    let journal_file = create_journal_file(app_data_dir);
    let _guard = lock_journal();
    let _ = fs::remove_file(journal_temp_file(&journal_file));
    let Ok(bytes) = fs::read(&journal_file) else {
        return;
    };
    let Ok(data) = serde_json::from_slice::<JournalData>(&bytes) else {
        return;
    };
    for job in data.jobs.values() {
        for path in job.temp_paths.iter().chain(job.spool_paths.iter()) {
            let _ = fs::remove_file(path);
        }
        for backup in &job.backups {
            let backup_path = Path::new(&backup.backup_path);
            let final_path = Path::new(&backup.final_path);
            if final_path.exists() {
                let _ = fs::remove_file(backup_path);
                let _ = crate::create::mark_visible(final_path);
            } else if backup_path.exists() && fs::rename(backup_path, final_path).is_ok() {
                let _ = crate::create::mark_visible(final_path);
            }
        }
    }
    let _ = fs::remove_file(&journal_file);
}

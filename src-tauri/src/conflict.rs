use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ConflictAction {
    Overwrite,
    Skip,
    Rename,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConflictPolicy {
    pub action: ConflictAction,
    #[serde(default)]
    pub apply_all: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConflictPrompt {
    pub job_id: String,
    pub conflicts: Vec<String>,
}

/// Applies a conflict policy to a colliding path.
///
/// Shared by extraction and ZIP creation so both follow the same naming rule.
/// Returns `None` when the item should be skipped.
pub fn apply_conflict_action<F>(path: &Path, action: ConflictAction, is_taken: F) -> Option<PathBuf>
where
    F: Fn(&Path) -> bool,
{
    match action {
        ConflictAction::Overwrite => Some(path.to_path_buf()),
        ConflictAction::Skip => None,
        ConflictAction::Rename => Some(unique_path_with(path, is_taken)),
    }
}

pub fn unique_path(path: &Path) -> PathBuf {
    unique_path_with(path, |candidate| candidate.exists())
}

/// Builds `name (1).ext`, `name (2).ext`, ... in the same folder until a free name is found.
pub fn unique_path_with<F>(path: &Path, is_taken: F) -> PathBuf
where
    F: Fn(&Path) -> bool,
{
    if !is_taken(path) {
        return path.to_path_buf();
    }

    let parent = path.parent().unwrap_or_else(|| Path::new(""));
    let stem = path
        .file_stem()
        .map(|value| value.to_string_lossy().into_owned())
        .unwrap_or_else(|| path.to_string_lossy().into_owned());
    let extension = path
        .extension()
        .map(|value| value.to_string_lossy().into_owned())
        .filter(|value| !value.is_empty());

    for number in 1u32.. {
        let file_name = match &extension {
            Some(ext) => format!("{stem} ({number}).{ext}"),
            None => format!("{stem} ({number})"),
        };
        let candidate = parent.join(file_name);
        if !is_taken(&candidate) {
            return candidate;
        }
    }

    unreachable!("an available numbered name always exists")
}

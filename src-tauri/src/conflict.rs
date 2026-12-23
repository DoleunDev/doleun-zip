use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ConflictAction {
    Overwrite,
    Skip,
    Rename,
}

/// 사용자가 고를 수 있는 이름 충돌 정책. `Ask`는 충돌할 때 물어본다는 뜻이다.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum ConflictPolicy {
    #[default]
    Ask,
    Overwrite,
    Skip,
    Rename,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConflictResolution {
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

/// 충돌한 경로에 정책을 적용한다. 건너뛰기면 `None`을 돌려준다.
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

/// 같은 폴더 안에서 겹치지 않는 `이름 (1).확장자` 형태의 경로를 만든다.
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

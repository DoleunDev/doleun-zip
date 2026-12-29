use serde::Serialize;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum ErrorCode {
    UnsupportedFormat,
    CorruptArchive,
    IoError,
    NameConflict,
    UnsafePath,
    ExtractionFailed,
    PasswordRequired,
    WrongPassword,
    MissingPart,
    UpdateFailed,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct AppError {
    pub code: ErrorCode,
    pub message: String,
}

impl AppError {
    pub fn unsupported_format() -> Self {
        Self {
            code: ErrorCode::UnsupportedFormat,
            message: "지원하지 않는 압축 형식입니다. ZIP, 7Z, RAR, TAR, GZ 파일을 선택해 주세요."
                .to_string(),
        }
    }

    pub fn corrupt_archive() -> Self {
        Self {
            code: ErrorCode::CorruptArchive,
            message: "손상되었거나 지원하는 압축 형식이 아닙니다.".to_string(),
        }
    }

    pub fn io_error() -> Self {
        Self {
            code: ErrorCode::IoError,
            message: "파일을 읽을 수 없습니다.".to_string(),
        }
    }

    pub fn name_conflict() -> Self {
        Self {
            code: ErrorCode::NameConflict,
            message: "같은 이름의 파일이 이미 있어 풀기를 중단했습니다.".to_string(),
        }
    }

    pub fn unsafe_path() -> Self {
        Self {
            code: ErrorCode::UnsafePath,
            message: "압축 파일 안에 안전하지 않은 경로가 있어 풀기를 중단했습니다.".to_string(),
        }
    }

    pub fn extraction_failed() -> Self {
        Self {
            code: ErrorCode::ExtractionFailed,
            message: "압축을 푸는 중 오류가 발생했습니다.".to_string(),
        }
    }

    pub fn creation_failed() -> Self {
        Self {
            code: ErrorCode::ExtractionFailed,
            message: "압축하는 중 오류가 발생했습니다.".to_string(),
        }
    }

    pub fn save_failed() -> Self {
        Self {
            code: ErrorCode::IoError,
            message: "압축 파일을 저장할 수 없습니다.".to_string(),
        }
    }

    pub fn output_conflict() -> Self {
        Self {
            code: ErrorCode::NameConflict,
            message: "같은 이름의 항목이 이미 있어 압축하기를 중단했습니다.".to_string(),
        }
    }

    pub fn invalid_split_size() -> Self {
        Self {
            code: ErrorCode::ExtractionFailed,
            message: "분할 크기는 1~4096 사이의 정수(MB)로 입력해 주세요.".to_string(),
        }
    }

    pub fn conflict_not_pending() -> Self {
        Self {
            code: ErrorCode::ExtractionFailed,
            message: "처리 중인 이름 충돌이 없습니다.".to_string(),
        }
    }

    pub fn password_required() -> Self {
        Self {
            code: ErrorCode::PasswordRequired,
            message: "비밀번호가 필요한 압축 파일입니다. 비밀번호를 입력해 주세요.".to_string(),
        }
    }

    pub fn wrong_password() -> Self {
        Self {
            code: ErrorCode::WrongPassword,
            message: "비밀번호가 올바르지 않습니다. 다시 입력해 주세요.".to_string(),
        }
    }

    pub fn missing_part(part_name: &str) -> Self {
        Self {
            code: ErrorCode::MissingPart,
            message: format!(
                "분할 압축 조각을 찾을 수 없습니다: {part_name}. 모든 조각을 같은 폴더에 모아 주세요."
            ),
        }
    }

    pub fn missing_part_unnamed() -> Self {
        Self {
            code: ErrorCode::MissingPart,
            message: "분할 압축 조각이 일부 빠져 있습니다. 모든 조각을 같은 폴더에 모아 주세요."
                .to_string(),
        }
    }

    pub fn update_failed(message: impl Into<String>) -> Self {
        Self {
            code: ErrorCode::UpdateFailed,
            message: message.into(),
        }
    }
}

impl std::fmt::Display for AppError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{}", self.message)
    }
}

impl std::error::Error for AppError {}

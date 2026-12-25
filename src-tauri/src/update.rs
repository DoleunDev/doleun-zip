use std::future::Future;
use std::pin::Pin;

use serde::{Deserialize, Serialize};
use tauri::AppHandle;
use tauri_plugin_updater::{Error as UpdaterError, UpdaterExt};

use crate::error::{AppError, ErrorCode};
use crate::settings::Settings;

pub type UpdateFuture<'a, T> = Pin<Box<dyn Future<Output = T> + Send + 'a>>;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct UpdateInfo {
    pub version: String,
    pub notes: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum UpdateStage {
    Check,
    Install,
}

pub trait UpdateGateway: Send + Sync {
    fn check<'a>(&'a self) -> UpdateFuture<'a, Result<Option<UpdateInfo>, AppError>>;
    fn install<'a>(&'a self) -> UpdateFuture<'a, Result<(), AppError>>;
}

pub fn map_update_error(stage: UpdateStage, error: &UpdaterError) -> AppError {
    let message = match error {
        UpdaterError::Minisign(_)
        | UpdaterError::Base64(_)
        | UpdaterError::SignatureUtf8(_)
        | UpdaterError::SignedVersionMismatch { .. }
        | UpdaterError::MissingSignedVersion => {
            "업데이트 파일의 서명을 확인하지 못했습니다. 설치를 중단했습니다."
        }
        UpdaterError::InsecureTransportProtocol => {
            "업데이트 주소가 안전하지 않아 설치를 중단했습니다."
        }
        _ => match stage {
            UpdateStage::Check => {
                "새 버전을 확인하지 못했습니다. 인터넷 연결을 확인한 뒤 다시 시도해 주세요."
            }
            UpdateStage::Install => "새 버전을 설치하지 못했습니다. 잠시 후 다시 시도해 주세요.",
        },
    };
    AppError {
        code: ErrorCode::UpdateFailed,
        message: message.to_string(),
    }
}

pub async fn check_for_update<G: UpdateGateway>(
    gateway: &G,
) -> Result<Option<UpdateInfo>, AppError> {
    gateway.check().await
}

pub async fn check_for_update_with<G: UpdateGateway>(
    gateway: &G,
    settings: &Settings,
) -> Result<Option<UpdateInfo>, AppError> {
    if !settings.auto_update {
        return Ok(None);
    }
    check_for_update(gateway).await
}

pub async fn install_update_with<G: UpdateGateway>(gateway: &G) -> Result<(), AppError> {
    gateway.install().await
}

pub struct TauriUpdateGateway {
    app: AppHandle,
}

impl TauriUpdateGateway {
    pub fn new(app: AppHandle) -> Self {
        Self { app }
    }
}

impl UpdateGateway for TauriUpdateGateway {
    fn check<'a>(&'a self) -> UpdateFuture<'a, Result<Option<UpdateInfo>, AppError>> {
        Box::pin(async move {
            let updater = self
                .app
                .updater()
                .map_err(|error| map_update_error(UpdateStage::Check, &error))?;
            let update = updater
                .check()
                .await
                .map_err(|error| map_update_error(UpdateStage::Check, &error))?;
            Ok(update.map(|update| UpdateInfo {
                version: update.version,
                notes: update.body,
            }))
        })
    }

    fn install<'a>(&'a self) -> UpdateFuture<'a, Result<(), AppError>> {
        Box::pin(async move {
            let updater = self
                .app
                .updater()
                .map_err(|error| map_update_error(UpdateStage::Install, &error))?;
            let Some(update) = updater
                .check()
                .await
                .map_err(|error| map_update_error(UpdateStage::Install, &error))?
            else {
                return Err(AppError {
                    code: ErrorCode::UpdateFailed,
                    message: "설치할 새 버전이 없습니다.".to_string(),
                });
            };
            update
                .download_and_install(|_, _| {}, || {})
                .await
                .map_err(|error| map_update_error(UpdateStage::Install, &error))?;
            // Windows는 설치 관리자를 실행한 뒤 앱을 종료하고 새 버전을 자동으로 다시 시작한다.
            self.app.restart();
        })
    }
}

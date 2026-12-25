use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;

use doleun_zip_lib::error::{AppError, ErrorCode};
use doleun_zip_lib::settings::Settings;
use doleun_zip_lib::update::{
    check_for_update_with, install_update_with, map_update_error, UpdateFuture, UpdateGateway,
    UpdateInfo, UpdateStage,
};
use tauri::async_runtime::block_on;
use tauri_plugin_updater::Error as UpdaterError;

struct FakeUpdateGateway {
    check_result: Result<Option<UpdateInfo>, AppError>,
    install_result: Result<(), AppError>,
    check_calls: Arc<AtomicUsize>,
    install_calls: Arc<AtomicUsize>,
}

impl FakeUpdateGateway {
    fn new(
        check_result: Result<Option<UpdateInfo>, AppError>,
        install_result: Result<(), AppError>,
    ) -> Self {
        Self {
            check_result,
            install_result,
            check_calls: Arc::new(AtomicUsize::new(0)),
            install_calls: Arc::new(AtomicUsize::new(0)),
        }
    }
}

impl UpdateGateway for FakeUpdateGateway {
    fn check<'a>(&'a self) -> UpdateFuture<'a, Result<Option<UpdateInfo>, AppError>> {
        self.check_calls.fetch_add(1, Ordering::SeqCst);
        let result = self.check_result.clone();
        Box::pin(async move { result })
    }

    fn install<'a>(&'a self) -> UpdateFuture<'a, Result<(), AppError>> {
        self.install_calls.fetch_add(1, Ordering::SeqCst);
        let result = self.install_result.clone();
        Box::pin(async move { result })
    }
}

fn sample_update() -> UpdateInfo {
    UpdateInfo {
        version: "0.2.0".to_string(),
        notes: Some("새 버전 기능".to_string()),
    }
}

#[test]
fn checks_and_reports_a_new_version_when_auto_update_is_enabled() {
    let gateway = FakeUpdateGateway::new(Ok(Some(sample_update())), Ok(()));

    let result = block_on(check_for_update_with(&gateway, &Settings::default())).unwrap();

    assert_eq!(result, Some(sample_update()));
    assert_eq!(gateway.check_calls.load(Ordering::SeqCst), 1);
    assert_eq!(gateway.install_calls.load(Ordering::SeqCst), 0);
}

#[test]
fn returns_no_update_when_the_endpoint_has_no_newer_version() {
    let gateway = FakeUpdateGateway::new(Ok(None), Ok(()));

    let result = block_on(check_for_update_with(&gateway, &Settings::default())).unwrap();

    assert_eq!(result, None);
    assert_eq!(gateway.check_calls.load(Ordering::SeqCst), 1);
}

#[test]
fn does_not_request_when_auto_update_is_disabled() {
    let gateway = FakeUpdateGateway::new(Ok(Some(sample_update())), Ok(()));
    let settings = Settings {
        auto_update: false,
        ..Settings::default()
    };

    let result = block_on(check_for_update_with(&gateway, &settings)).unwrap();

    assert_eq!(result, None);
    assert_eq!(gateway.check_calls.load(Ordering::SeqCst), 0);
}

#[test]
fn installs_the_update_through_the_gateway() {
    let gateway = FakeUpdateGateway::new(Ok(Some(sample_update())), Ok(()));

    block_on(install_update_with(&gateway)).unwrap();

    assert_eq!(gateway.install_calls.load(Ordering::SeqCst), 1);
}

#[test]
fn returns_the_korean_check_error_to_keep_the_app_usable() {
    let message = "새 버전을 확인하지 못했습니다. 인터넷 연결을 확인한 뒤 다시 시도해 주세요.";
    let gateway = FakeUpdateGateway::new(
        Err(AppError {
            code: ErrorCode::UpdateFailed,
            message: message.to_string(),
        }),
        Ok(()),
    );

    let error = block_on(check_for_update_with(&gateway, &Settings::default())).unwrap_err();

    assert_eq!(error.code, ErrorCode::UpdateFailed);
    assert_eq!(error.message, message);
}

#[test]
fn returns_the_korean_install_error_to_keep_the_app_usable() {
    let message = "새 버전을 설치하지 못했습니다. 잠시 후 다시 시도해 주세요.";
    let gateway = FakeUpdateGateway::new(
        Ok(Some(sample_update())),
        Err(AppError {
            code: ErrorCode::UpdateFailed,
            message: message.to_string(),
        }),
    );

    let error = block_on(install_update_with(&gateway)).unwrap_err();

    assert_eq!(error.code, ErrorCode::UpdateFailed);
    assert_eq!(error.message, message);
    assert_eq!(gateway.install_calls.load(Ordering::SeqCst), 1);
}

#[test]
fn maps_check_and_install_failures_to_korean_guidance() {
    let network_error = UpdaterError::Network("offline".to_string());

    let check = map_update_error(UpdateStage::Check, &network_error);
    assert_eq!(check.code, ErrorCode::UpdateFailed);
    assert!(check.message.contains("확인하지 못했습니다"));

    let install = map_update_error(UpdateStage::Install, &network_error);
    assert_eq!(install.code, ErrorCode::UpdateFailed);
    assert!(install.message.contains("설치하지 못했습니다"));

    let signature = map_update_error(
        UpdateStage::Install,
        &UpdaterError::SignedVersionMismatch {
            signed: "0.1.0".to_string(),
            announced: "0.2.0".to_string(),
        },
    );
    assert_eq!(signature.code, ErrorCode::UpdateFailed);
    assert!(signature.message.contains("서명을 확인하지 못했습니다"));

    let insecure = map_update_error(UpdateStage::Check, &UpdaterError::InsecureTransportProtocol);
    assert_eq!(insecure.code, ErrorCode::UpdateFailed);
    assert!(insecure.message.contains("안전하지 않아"));
}

#[test]
fn updater_config_points_to_github_releases_latest_json() {
    let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR"));
    let config: serde_json::Value =
        serde_json::from_str(&std::fs::read_to_string(root.join("tauri.conf.json")).unwrap())
            .unwrap();
    let updater = &config["plugins"]["updater"];
    let endpoints = updater["endpoints"].as_array().unwrap();
    assert!(endpoints.iter().any(|endpoint| {
        endpoint.as_str()
            == Some("https://github.com/DoleunDev/doleun-zip/releases/latest/download/latest.json")
    }));
    let pubkey = updater["pubkey"].as_str().unwrap();
    assert!(!pubkey.is_empty());
    assert_ne!(pubkey, "REPLACE_WITH_TAURI_SIGNER_PUBLIC_KEY");
    assert_eq!(updater["windows"]["installMode"], "passive");
}

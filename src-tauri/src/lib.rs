pub mod archive;
pub mod commands;
pub mod conflict;
pub mod create;
pub mod create_journal;
pub mod error;
pub mod extract;
pub mod launch;
pub mod progress;
pub mod reading;
pub mod settings;
pub mod split;
mod split_zip;
pub mod update;
pub mod window_state;
pub mod windows_integration;
pub mod workers;

use tauri::Manager;

use crate::launch::{
    handle_launch, parse_launch_args, CreateZipBatch, LaunchQueue, ProgressRegistry,
};

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, argv, _cwd| {
            let request = parse_launch_args(&argv);
            let app_handle = app.clone();
            // 단일 인스턴스 콜백은 동기 핸들러라 Windows에서 창 생성이 막히지 않게 비동기로 연다.
            tauri::async_runtime::spawn(async move {
                handle_launch(&app_handle, request);
            });
        }))
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .manage(LaunchQueue::default())
        .manage(CreateZipBatch::default())
        .manage(commands::JobRegistry::default())
        .manage(ProgressRegistry::default())
        .manage(window_state::WindowStateTracker::default())
        .setup(|app| {
            if let Ok(dir) = app.path().app_data_dir() {
                create_journal::cleanup_interrupted_creates(&dir);
            }
            let args: Vec<String> = std::env::args_os()
                .map(|arg| arg.to_string_lossy().into_owned())
                .collect();
            handle_launch(app.handle(), parse_launch_args(&args));
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::list_archive,
            commands::read_archive_entry,
            commands::extract_archive,
            commands::cancel_extract,
            commands::resolve_conflict,
            commands::reveal_folder,
            commands::get_settings,
            commands::save_settings,
            commands::take_launch_requests,
            commands::open_default_apps_settings,
            commands::get_file_association_issue,
            commands::open_with_for_extension,
            commands::get_reading_position,
            commands::save_reading_position,
            commands::inspect_paths,
            commands::create_zip,
            commands::cancel_create,
            commands::check_for_update,
            commands::install_update,
            commands::is_progress_window,
            commands::get_progress_request,
            commands::close_progress_window,
            commands::switch_window_profile
        ])
        .run(tauri::generate_context!())
        .expect("error while running Doleun_Zip");
}

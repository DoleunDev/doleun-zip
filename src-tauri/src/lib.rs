pub mod archive;
pub mod commands;
pub mod conflict;
pub mod create;
pub mod error;
pub mod extract;
pub mod launch;
pub mod reading;
pub mod settings;
pub mod split;
pub mod update;
pub mod windows_integration;

use tauri::Emitter;

use crate::launch::{is_frontend_ready, parse_launch_args, queue_request, LaunchQueue};

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, argv, _cwd| {
            if let Some(request) = parse_launch_args(&argv) {
                queue_request(app, request);
            }
            // WebView가 준비되기 전에 이벤트를 보내면 화면 표면이 비어 버릴 수 있어서
            // 프론트엔드가 준비를 알린 뒤에만 알린다.
            if is_frontend_ready(app) {
                let _ = app.emit("launch-request", ());
            }
        }))
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .manage(LaunchQueue::default())
        .manage(commands::JobRegistry::default())
        .setup(|app| {
            let args: Vec<String> = std::env::args_os()
                .map(|arg| arg.to_string_lossy().into_owned())
                .collect();
            if let Some(request) = parse_launch_args(&args) {
                queue_request(app.handle(), request);
            }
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
            commands::install_update
        ])
        .run(tauri::generate_context!())
        .expect("error while running Doleun_Zip");
}

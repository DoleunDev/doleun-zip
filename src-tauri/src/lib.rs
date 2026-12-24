pub mod archive;
pub mod commands;
pub mod conflict;
pub mod create;
pub mod error;
pub mod extract;
pub mod reading;
pub mod settings;
pub mod split;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .manage(commands::JobRegistry::default())
        .invoke_handler(tauri::generate_handler![
            commands::list_archive,
            commands::read_archive_entry,
            commands::extract_archive,
            commands::cancel_extract,
            commands::resolve_conflict,
            commands::reveal_folder,
            commands::get_settings,
            commands::save_settings,
            commands::get_reading_position,
            commands::save_reading_position,
            commands::inspect_paths,
            commands::create_zip,
            commands::cancel_create
        ])
        .run(tauri::generate_context!())
        .expect("error while running Doleun_Zip");
}

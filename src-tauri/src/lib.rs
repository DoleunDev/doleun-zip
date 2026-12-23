pub mod archive;
pub mod commands;
pub mod error;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .invoke_handler(tauri::generate_handler![commands::list_archive])
        .run(tauri::generate_context!())
        .expect("error while running Doleun_Zip");
}

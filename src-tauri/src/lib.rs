// mprofile - Browser Profile Manager
// Tauri 2.0 backend

use tauri::Manager;

mod bookmarks;
mod browser;
mod commands;
mod launcher;
mod process;
mod tray;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            // When a second instance is launched, show and focus the existing window
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.show();
                let _ = window.set_focus();
            }
        }))
        .plugin(tauri_plugin_shell::init())
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        .invoke_handler(tauri::generate_handler![
            commands::get_profiles,
            commands::copy_profile_bookmarks,
            commands::export_bookmarks_for_import,
            commands::open_bookmark_manager,
            commands::get_profiles_with_status,
            commands::launch_profile,
            commands::launch_profile_incognito,
            commands::create_profile_shortcut,
            commands::export_profile,
            commands::import_profile,
            commands::export_all_profiles,
            commands::create_profile,
            commands::create_multiple_profiles,
            commands::import_all_profiles,
            commands::delete_profile,
            commands::rename_profile,
        ])
        .setup(|app| {
            // Debug logging in development
            if cfg!(debug_assertions) {
                app.handle().plugin(
                    tauri_plugin_log::Builder::default()
                        .level(log::LevelFilter::Info)
                        .build(),
                )?;
            }

            // Setup system tray
            tray::setup_tray(app)?;

            Ok(())
        })
        .on_window_event(|window, event| {
            // Minimize to tray on close
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                let _ = window.hide();
                api.prevent_close();
            }
        })
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}

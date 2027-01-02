// mprofile - Browser Profile Manager
// Tauri 2.0 backend

use tauri::Manager;

mod browser;
mod buyer;
mod commands;
mod dianxiaomi;
mod dock;
mod launcher;
mod label;
mod process;
mod tray;
mod startup;
mod update;
mod vika;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    #[cfg(windows)]
    if std::env::var_os("MPROFILE_TEST_LABEL").is_some() {
        std::process::exit(if label::verify() { 0 } else { 1 });
    }
    tauri::Builder::default()
        .manage(dock::Dock::default())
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
            vika::vika_credentials,
            vika::vika_request,
            startup::get_launch_at_login,
            startup::set_launch_at_login,
            dock::set_order_workspace,
            dock::set_edge_dock,
            dock::hold_edge_dock,
            dock::get_saved_dock_position,
            dock::restore_saved_dock_position,
            update::check_update,
            update::install_update,
            commands::get_profiles,
            commands::get_profiles_with_status,
            commands::launch_profile,
            commands::open_or_focus_profile,
            commands::focus_profile_window,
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
            label::list_label_printers,
            label::label_printer_paper,
            label::print_dianxiaomi_label,
            buyer::buyer_session,
            buyer::buyer_offer,
            dianxiaomi::product_source,
            dianxiaomi::search_dianxiaomi_orders,
            dianxiaomi::dianxiaomi_package_detail,
            dianxiaomi::save_dianxiaomi_picking,
            dianxiaomi::batch_dianxiaomi_picking,
            dianxiaomi::batch_dianxiaomi_contacts,
            dianxiaomi::edit_dianxiaomi_order_data,
            dianxiaomi::list_dianxiaomi_providers,
            dianxiaomi::transition_dianxiaomi_packages,
            dianxiaomi::ship_dianxiaomi_package,
            dianxiaomi::open_dianxiaomi,
            dianxiaomi::close_dianxiaomi,
            dianxiaomi::start_dianxiaomi_auto_check,
            dianxiaomi::finish_dianxiaomi_auto_check,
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

            #[cfg(windows)]
            if std::env::var_os("MPROFILE_TEST_BUYER").is_some() {
                let handle=app.handle().clone();
                std::thread::spawn(move || {
                    let result=buyer::verify(&handle);
                    if let Err(e)=&result {eprintln!("Procurement storage test failed: {e}");}
                    handle.exit(if result.is_ok(){0}else{1});
                });
                return Ok(());
            }
            // Setup system tray
            tray::setup_tray(app)?;
            dock::start(app.handle().clone());
            #[cfg(windows)]
            if std::env::var_os("MPROFILE_TEST_DXM_AUTO").is_some() {
                let handle = app.handle().clone();
                std::thread::spawn(move || {
                    let code = match dianxiaomi::verify_auto_lifecycle(&handle) {
                        Ok(()) => 0,
                        Err(error) => { eprintln!("店小秘自动检测测试失败: {error}"); 1 }
                    };
                    handle.exit(code);
                });
            }
            #[cfg(windows)]
            if std::env::var_os("MPROFILE_TEST_DXM_WINDOW").is_some() {
                let handle = app.handle().clone();
                std::thread::spawn(move || {
                    let code = match dianxiaomi::verify_window_lifecycle(&handle) {
                        Ok(()) => 0,
                        Err(error) => { eprintln!("店小秘窗口测试失败: {error}"); 1 }
                    };
                    handle.exit(code);
                });
            }

            Ok(())
        })
        .on_window_event(|window, event| {
            // Minimize to tray on close
            if matches!(window.label(), "main" | "edge-handle") {
                if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                    let _ = window.hide();
                    api.prevent_close();
                }
            }
        })
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}


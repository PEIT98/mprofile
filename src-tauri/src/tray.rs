// System tray module
// Sets up tray icon with menu for quick profile access

use tauri::{
    image::Image,
    menu::{Menu, MenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    Manager, Runtime,
};

use crate::browser::{detect_all_profiles, BrowserType};
use crate::launcher;

pub fn setup_tray<R: Runtime>(app: &tauri::App<R>) -> Result<(), Box<dyn std::error::Error>> {
    // Create menu items
    let show = MenuItem::with_id(app, "show", "Show Window", true, None::<&str>)?;
    let quit = MenuItem::with_id(app, "quit", "Quit", true, None::<&str>)?;

    // Build tray menu
    let menu = Menu::with_items(app, &[&show, &quit])?;

    // Load tray icon from embedded bytes
    let icon = Image::from_bytes(include_bytes!("../icons/32x32.png"))?;

    // Build tray icon
    let _tray = TrayIconBuilder::new()
        .icon(icon)
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                let app = tray.app_handle();
                if let Some(window) = app.get_webview_window("main") {
                    let _ = window.show();
                    let _ = window.set_focus();
                }
            }
        })
        .on_menu_event(|app, event| match event.id.as_ref() {
            "show" => {
                if let Some(window) = app.get_webview_window("main") {
                    let _ = window.show();
                    let _ = window.set_focus();
                }
            }
            "quit" => {
                app.exit(0);
            }
            id => {
                // Handle profile launch (id format: "launch:browser:profile_id")
                if id.starts_with("launch:") {
                    let parts: Vec<&str> = id.splitn(3, ':').collect();
                    if parts.len() == 3 {
                        let browser = parts[1];
                        let profile_id = parts[2];

                        let browser_type = match browser {
                            "chrome" => Some(BrowserType::Chrome),
                            "edge" => Some(BrowserType::Edge),
                            _ => None,
                        };

                        if let Some(browser_type) = browser_type {
                            let profiles = detect_all_profiles();
                            if let Some(profile) = profiles
                                .iter()
                                .find(|p| p.browser == browser_type && p.id == profile_id)
                            {
                                let _ = launcher::launch_profile(profile);
                            }
                        }
                    }
                }
            }
        })
        .build(app)?;

    Ok(())
}

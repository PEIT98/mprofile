use std::{
    sync::{atomic::{AtomicBool, Ordering}, Mutex},
    time::{Duration, Instant},
};
use tauri::{AppHandle, Manager, PhysicalPosition, PhysicalSize, WebviewWindow};

const HIDE_DELAY: Duration = Duration::from_millis(500);
const HANDLE_LABEL: &str = "edge-handle";

#[derive(Default)]
pub struct Dock {
    active: AtomicBool,
    mode: Mutex<Mode>,
}

#[derive(Default)]
struct Mode {
    pinned: bool,
    held: bool,
    collapsed: bool,
    outside_since: Option<Instant>,
    previous_position: Option<PhysicalPosition<i32>>,
    was_maximized: bool,
}

#[derive(Clone, Copy, Debug, PartialEq)]
struct Bounds {
    x: i32,
    y: i32,
    width: u32,
    height: u32,
}

impl Bounds {
    fn contains(self, x: f64, y: f64) -> bool {
        x >= f64::from(self.x) && y >= f64::from(self.y)
            && x < f64::from(self.x) + f64::from(self.width)
            && y < f64::from(self.y) + f64::from(self.height)
    }
}

fn dock_bounds(area: Bounds, size: PhysicalSize<u32>, scale: f64) -> (Bounds, Bounds) {
    let right = area.x + area.width as i32;
    let panel = Bounds {
        x: (right - size.width as i32).max(area.x),
        y: area.y + area.height.saturating_sub(size.height) as i32 / 2,
        width: size.width,
        height: size.height,
    };
    let height = ((112.0 * scale).round() as u32).clamp(1, area.height.max(1));
    let width = ((8.0 * scale).round() as u32).clamp(1, area.width.max(1));
    let handle = Bounds {
        x: right - width as i32,
        y: area.y + (area.height.saturating_sub(height) / 2) as i32,
        width,
        height,
    };
    (panel, handle)
}

fn layout(main: &WebviewWindow) -> tauri::Result<Option<(Bounds, Bounds)>> {
    let Some(monitor) = main.current_monitor()?.or(main.primary_monitor()?) else {
        return Ok(None);
    };
    let area = monitor.work_area();
    Ok(Some(dock_bounds(
        Bounds { x: area.position.x, y: area.position.y, width: area.size.width, height: area.size.height },
        main.outer_size()?,
        monitor.scale_factor(),
    )))
}

fn place_handle(handle: &WebviewWindow, bounds: Bounds) -> tauri::Result<()> {
    let size = PhysicalSize::new(bounds.width, bounds.height);
    let position = PhysicalPosition::new(bounds.x, bounds.y);
    if handle.outer_size()? != size {
        handle.set_size(size)?;
    }
    if handle.outer_position()? != position {
        handle.set_position(position)?;
    }
    if !handle.is_visible()? {
        handle.show()?;
    }
    Ok(())
}

fn owned_dialog_visible(main: &WebviewWindow) -> bool {
    #[cfg(windows)]
    {
        use windows::Win32::UI::WindowsAndMessaging::{GetLastActivePopup, IsWindowVisible};
        if let Ok(window) = main.hwnd() {
            let popup = unsafe { GetLastActivePopup(window) };
            return popup != window && unsafe { IsWindowVisible(popup).as_bool() };
        }
    }
    #[cfg(not(windows))]
    let _ = main;
    false
}

fn show_without_focus(main: &WebviewWindow) -> tauri::Result<()> {
    #[cfg(windows)]
    {
        use windows::Win32::UI::WindowsAndMessaging::{ShowWindow, SW_SHOWNOACTIVATE};
        unsafe { let _ = ShowWindow(main.hwnd()?, SW_SHOWNOACTIVATE); }
        Ok(())
    }
    #[cfg(not(windows))]
    main.show()
}

fn update(app: &AppHandle) -> tauri::Result<()> {
    let dock = app.state::<Dock>();
    if !dock.active.load(Ordering::Relaxed) { return Ok(()); }
    let Some(main) = app.get_webview_window("main") else { return Ok(()); };
    let Some(handle) = app.get_webview_window(HANDLE_LABEL) else { return Ok(()); };
    let Ok(mut mode) = dock.mode.lock() else { return Ok(()); };

    if main.is_minimized()? || (!mode.collapsed && !main.is_visible()?) {
        if handle.is_visible()? { handle.hide()?; }
        mode.outside_since = None;
        return Ok(());
    }

    let pointer = main.cursor_position()?;
    let visible = main.is_visible()?;
    if mode.collapsed && !visible {
        let Some((panel, edge)) = layout(&main)? else { return Ok(()); };
        place_handle(&handle, edge)?;
        if edge.contains(pointer.x, pointer.y) {
            main.set_position(PhysicalPosition::new(panel.x, panel.y))?;
            show_without_focus(&main)?;
            handle.hide()?;
            mode.collapsed = false;
            mode.outside_since = None;
        }
        return Ok(());
    }
    if mode.collapsed {
        // The tray or a second instance brought the window back.
        mode.collapsed = false;
        if handle.is_visible()? { handle.hide()?; }
    }
    let position = main.outer_position()?;
    let size = main.outer_size()?;
    let panel = Bounds { x: position.x, y: position.y, width: size.width, height: size.height };
    if mode.pinned || mode.held || panel.contains(pointer.x, pointer.y) || owned_dialog_visible(&main) {
        mode.outside_since = None;
        return Ok(());
    }
    if mode.outside_since.get_or_insert_with(Instant::now).elapsed() >= HIDE_DELAY {
        if let Some((_, edge)) = layout(&main)? {
            // Show the handle first so a failure cannot leave both windows hidden.
            place_handle(&handle, edge)?;
            main.hide()?;
            mode.collapsed = true;
            mode.outside_since = None;
        }
    }
    Ok(())
}

pub fn start(app: AppHandle) {
    std::thread::spawn(move || loop {
        std::thread::sleep(Duration::from_millis(100));
        if !app.state::<Dock>().active.load(Ordering::Relaxed) { continue; }
        let (done, finished) = std::sync::mpsc::channel();
        let on_main = app.clone();
        if app.run_on_main_thread(move || {
            if let Err(error) = update(&on_main) {
                log::debug!("Dock update failed: {error}");
            }
            let _ = done.send(());
        }).is_err() || finished.recv().is_err() { break; }
    });
}

#[tauri::command]
pub fn set_edge_dock(app: AppHandle, enabled: bool, pinned: bool) -> Result<(), String> {
    let result = || -> tauri::Result<()> {
        let dock = app.state::<Dock>();
        let Some(main) = app.get_webview_window("main") else { return Ok(()); };
        let Some(handle) = app.get_webview_window(HANDLE_LABEL) else { return Ok(()); };
        let Ok(mut mode) = dock.mode.lock() else { return Ok(()); };
        let was_enabled = dock.active.load(Ordering::Relaxed);
        if enabled && !was_enabled {
            // Restoring first prevents the dock from inheriting a maximized window.
            mode.was_maximized = main.is_maximized()?;
            if mode.was_maximized { main.unmaximize()?; }
            mode.previous_position = Some(main.outer_position()?);
            if let Some((panel, _)) = layout(&main)? {
                main.set_position(PhysicalPosition::new(panel.x, panel.y))?;
            }
            main.set_always_on_top(true)?;
        } else if !enabled && was_enabled {
            if mode.collapsed { main.show()?; }
            handle.hide()?;
            main.set_always_on_top(false)?;
            if let Some(position) = mode.previous_position.take() {
                main.set_position(position)?;
            }
            if mode.was_maximized { main.maximize()?; }
            mode.collapsed = false;
        }
        mode.pinned = pinned;
        mode.outside_since = None;
        dock.active.store(enabled, Ordering::Relaxed);
        Ok(())
    };
    result().map_err(|error| error.to_string())
}

#[tauri::command]
pub fn hold_edge_dock(app: AppHandle, hold: bool) {
    if let Ok(mut mode) = app.state::<Dock>().mode.lock() {
        mode.held = hold;
        mode.outside_since = None;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn dock_uses_monitor_work_area_and_dpi() {
        let area = Bounds { x: -1920, y: 30, width: 1920, height: 1040 };
        let (panel, handle) = dock_bounds(area, PhysicalSize::new(760, 720), 1.5);
        assert_eq!(panel.x, -760);
        assert_eq!(handle.width, 12);
        assert_eq!(handle.height, 168);
        assert!(handle.contains(-1.0, 550.0));
        assert!(!handle.contains(0.0, 550.0));
        assert!(!handle.contains(-1.0, 30.0));
    }
}

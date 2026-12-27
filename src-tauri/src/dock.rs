use std::{
    fs,
    path::PathBuf,
    sync::{atomic::{AtomicBool, Ordering}, Mutex},
    time::{Duration, Instant},
};
use tauri::{AppHandle, Emitter, Manager, PhysicalPosition, PhysicalSize, WebviewWindow};

const SNAP_DISTANCE: u32 = 28;
const HIDE_DELAY: Duration = Duration::from_millis(500);
const HANDLE_LABEL: &str = "edge-handle";

#[derive(Default)]
pub struct Dock {
    active: AtomicBool,
    initialized: AtomicBool,
    mode: Mutex<Mode>,
}

#[derive(Default)]
struct Mode {
    pinned: bool,
    held: bool,
    collapsed: bool,
    outside_since: Option<Instant>,
    attached: bool,
    always_on_top: bool,
    enabled: bool,
    // Original logical width, original X and expanded X. Never persisted as a user drag.
    order_layout: Option<(f64, i32, i32)>,
    observed_size: Option<PhysicalSize<u32>>,
    observed_position: Option<PhysicalPosition<i32>>,
    saved_position: Option<DockPosition>,
}

#[derive(Clone, Copy, PartialEq, serde::Serialize, serde::Deserialize)]
pub struct DockPosition {
    edge_x: i32,
    y: i32,
    left: bool,
    #[serde(default = "legacy_attached")]
    attached: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    enabled: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    x: Option<i32>,
}

fn legacy_attached() -> bool { true }

fn position_file(app: &AppHandle) -> tauri::Result<PathBuf> {
    Ok(app.path().app_config_dir()?.join("dock-position.json"))
}

fn read_position(app: &AppHandle) -> Option<DockPosition> {
    let bytes = fs::read(position_file(app).ok()?).ok()?;
    serde_json::from_slice(&bytes).ok()
}

fn save_position(app: &AppHandle, mode: &mut Mode, panel: Bounds, edge: Option<Bounds>) {
    let position = DockPosition {
        x: Some(panel.x), y: panel.y, attached: edge.is_some(), enabled: Some(mode.enabled),
        edge_x: edge.map_or(panel.x, |handle| handle.x),
        left: edge.is_some_and(|handle| panel.x == handle.x),
    };
    if mode.saved_position == Some(position) { return; }
    let save = || -> Result<(), Box<dyn std::error::Error>> {
        let path = position_file(app)?;
        fs::create_dir_all(path.parent().expect("dock position has a directory"))?;
        let temp = path.with_extension("tmp");
        fs::write(&temp, serde_json::to_vec(&position)?)?;
        fs::rename(temp, path)?;
        Ok(())
    };
    match save() {
        Ok(()) => mode.saved_position = Some(position),
        Err(error) => log::warn!("Could not save dock position: {error}"),
    }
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

fn dock_bounds(
    area: Bounds, size: PhysicalSize<u32>, scale: f64, position: Option<PhysicalPosition<i32>>,
) -> (Bounds, Bounds) {
    let right = area.x + area.width as i32;
    let right_x = (right - size.width as i32).max(area.x);
    let max_y = area.y + area.height.saturating_sub(size.height) as i32;
    let snap_left = position.is_some_and(|pos| {
        pos.x.abs_diff(area.x) < pos.x.abs_diff(right_x)
    });
    let panel = Bounds {
        x: if snap_left { area.x } else { right_x },
        y: position.map_or(area.y + (max_y - area.y) / 2, |pos| pos.y.clamp(area.y, max_y)),
        width: size.width,
        height: size.height,
    };
    let height = ((112.0 * scale).round() as u32).clamp(1, area.height.max(1));
    let width = ((8.0 * scale).round() as u32).clamp(1, area.width.max(1));
    let handle = Bounds {
        x: if snap_left { area.x } else { right - width as i32 },
        y: (panel.y + panel.height.saturating_sub(height) as i32 / 2)
            .clamp(area.y, area.y + area.height.saturating_sub(height) as i32),
        width,
        height,
    };
    (panel, handle)
}

// While still inside the work area, keep the original 28px threshold.
// When straddling either edge, use the visible overlap instead of the overhang.
fn near_or_across_edge(x: i32, panel: Bounds, handle: Bounds) -> bool {
    let distance = x.abs_diff(panel.x);
    let outside = if handle.x == panel.x { x < panel.x } else { x > panel.x };
    if outside { distance < panel.width } else { distance <= SNAP_DISTANCE }
}

fn layout(
    main: &WebviewWindow, position: Option<PhysicalPosition<i32>>,
) -> tauri::Result<Option<(Bounds, Bounds)>> {
    let Some(monitor) = main.current_monitor()?.or(main.primary_monitor()?) else {
        return Ok(None);
    };
    let area = monitor.work_area();
    Ok(Some(dock_bounds(
        Bounds { x: area.position.x, y: area.position.y, width: area.size.width, height: area.size.height },
        main.outer_size()?,
        monitor.scale_factor(),
        position,
    )))
}

fn restore_layout(
    main: &WebviewWindow, saved: Option<DockPosition>,
) -> tauri::Result<Option<(Bounds, Bounds)>> {
    let Some(saved) = saved else { return layout(main, None); };
    let monitor = main.monitor_from_point(f64::from(saved.edge_x), f64::from(saved.y))?
        .or(main.primary_monitor()?);
    let Some(monitor) = monitor else { return Ok(None); };
    let work = monitor.work_area();
    let area = Bounds {
        x: work.position.x,
        y: work.position.y,
        width: work.size.width,
        height: work.size.height,
    };
    let x = if saved.left { area.x } else { area.x + area.width.saturating_sub(1) as i32 };
    Ok(Some(dock_bounds(
        area, main.outer_size()?, monitor.scale_factor(),
        Some(PhysicalPosition::new(x, saved.y)),
    )))
}

fn restore_floating(main: &WebviewWindow, saved: DockPosition) -> tauri::Result<()> {
    let x = saved.x.unwrap_or(saved.edge_x);
    let Some(monitor) = main.monitor_from_point(f64::from(x), f64::from(saved.y))?
        .or(main.primary_monitor()?) else { return Ok(()); };
    let work = monitor.work_area();
    let size = main.outer_size()?;
    let right = work.position.x + work.size.width.saturating_sub(size.width) as i32;
    let bottom = work.position.y + work.size.height.saturating_sub(size.height) as i32;
    main.set_position(PhysicalPosition::new(x.clamp(work.position.x, right), saved.y.clamp(work.position.y, bottom)))
}

fn change_attachment(main: &WebviewWindow, mode: &mut Mode, attached: bool) -> tauri::Result<()> {
    if mode.attached != attached {
        main.set_always_on_top(attached || mode.always_on_top)?;
        mode.attached = attached;
        mode.outside_since = None;
        let _ = main.emit("mprofile-dock-attached", attached);
    }
    Ok(())
}

fn raise_without_focus(main: &WebviewWindow) {
    #[cfg(windows)]
    {
        use windows::Win32::UI::WindowsAndMessaging::{
            SetWindowPos, HWND_TOPMOST, SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE, SWP_NOOWNERZORDER,
        };
        if let Ok(hwnd) = main.hwnd() {
            if let Err(error) = unsafe {
                SetWindowPos(hwnd, Some(HWND_TOPMOST), 0, 0, 0, 0,
                    SWP_NOACTIVATE | SWP_NOMOVE | SWP_NOSIZE | SWP_NOOWNERZORDER)
            } {
                log::debug!("Could not raise the dock: {error}");
            }
        }
    }
    #[cfg(not(windows))]
    let _ = main;
}

fn dragging() -> bool {
    #[cfg(windows)]
    {
        use windows::Win32::UI::Input::KeyboardAndMouse::{GetAsyncKeyState, VK_LBUTTON, VK_RBUTTON};
        unsafe { GetAsyncKeyState(i32::from(VK_LBUTTON.0)) < 0 || GetAsyncKeyState(i32::from(VK_RBUTTON.0)) < 0 }
    }
    #[cfg(not(windows))]
    { false }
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
        raise_without_focus(handle);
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

fn update(app: &AppHandle) -> tauri::Result<()> {
    let dock = app.state::<Dock>();
    let enabled = dock.active.load(Ordering::Relaxed);
    let Some(main) = app.get_webview_window("main") else { return Ok(()); };
    let Some(handle) = app.get_webview_window(HANDLE_LABEL) else { return Ok(()); };
    let Ok(mut mode) = dock.mode.lock() else { return Ok(()); };

    if main.is_minimized()? || (!mode.collapsed && !main.is_visible()?) {
        if handle.is_visible()? { handle.hide()?; }
        mode.outside_since = None;
        return Ok(());
    }

    if main.is_maximized()? || main.is_fullscreen()? {
        mode.outside_since = None;
        if handle.is_visible()? { handle.hide()?; }
        return Ok(());
    }
    let pointer = main.cursor_position()?;
    let visible = main.is_visible()?;
    if mode.collapsed && !visible {
        let Some((panel, edge)) = layout(&main, Some(main.outer_position()?))? else { return Ok(()); };
        place_handle(&handle, edge)?;
        if edge.contains(pointer.x, pointer.y) {
            main.set_position(PhysicalPosition::new(panel.x, panel.y))?;
            // Use the same window API for both transitions. A raw ShowWindow
            // leaves Tao's visibility flag cleared, making the next hide a no-op.
            main.show()?;
            raise_without_focus(&main);
            handle.hide()?;
            mode.collapsed = false;
            mode.outside_since = None;
        }
        return Ok(());
    }
    if mode.collapsed {
        // The tray or a second instance brought the window back.
        mode.collapsed = false;
        raise_without_focus(&main);
        if handle.is_visible()? { handle.hide()?; }
    }
    if dragging() {
        mode.outside_since = None;
        return Ok(());
    }
    let mut position = main.outer_position()?;
    let size = main.outer_size()?;
    let moved = mode.observed_position != Some(position);
    let resized = mode.observed_size != Some(size);
    if moved || resized {
        mode.outside_since = None;
        // Only a move can engage snapping. Resizing a floating window or ticking
        // the preference does not by itself attach or hide the window.
        let candidate = if enabled && (moved || mode.attached) {
            layout(&main, Some(position))?.filter(|(panel, edge)| near_or_across_edge(position.x, *panel, *edge))
        } else { None };
        if let Some((snap, edge)) = candidate {
            let snapped = PhysicalPosition::new(snap.x, snap.y);
            if snapped != position { main.set_position(snapped)?; }
            position = snapped;
            change_attachment(&main, &mut mode, true)?;
            save_position(app, &mut mode, snap, Some(edge));
        } else {
            change_attachment(&main, &mut mode, false)?;
            if handle.is_visible()? { handle.hide()?; }
            save_position(app, &mut mode, Bounds { x: position.x, y: position.y, width: size.width, height: size.height }, None);
        }
        mode.observed_position = Some(position);
        mode.observed_size = Some(size);
    }
    if !enabled || !mode.attached { return Ok(()); }
    let panel = Bounds { x: position.x, y: position.y, width: size.width, height: size.height };
    if mode.pinned || mode.held || panel.contains(pointer.x, pointer.y) || owned_dialog_visible(&main) {
        mode.outside_since = None;
        return Ok(());
    }
    if mode.outside_since.get_or_insert_with(Instant::now).elapsed() >= HIDE_DELAY {
        if let Some((snap, edge)) = layout(&main, Some(position))? {
            // Do not pull a newly detached window back to an edge.
            if snap.x != position.x || main.outer_position()? != position || dragging() {
                mode.outside_since = None;
                mode.observed_position = None;
                return Ok(());
            }
            // Show the handle first so a failure cannot leave both windows hidden.
            place_handle(&handle, edge)?;
            main.hide()?;
            save_position(app, &mut mode, snap, Some(edge));
            mode.collapsed = true;
            mode.outside_since = None;
        }
    }
    Ok(())
}

fn resize_workspace(app: &AppHandle, main: &WebviewWindow, orders: bool) -> tauri::Result<()> {
    let dock = app.state::<Dock>();
    let Ok(mut mode) = dock.mode.lock() else { return Ok(()); };
    if main.is_maximized()? || main.is_fullscreen()? || main.is_minimized()? {
        if !orders { mode.order_layout = None; }
        return Ok(());
    }
    if orders == mode.order_layout.is_some() { return Ok(()); }
    let Some(monitor) = main.current_monitor()? else { return Ok(()); };
    let area = monitor.work_area();
    let scale = monitor.scale_factor();
    let inner = main.inner_size()?;
    let outer = main.outer_size()?;
    let pos = main.outer_position()?;
    let frame = outer.width.saturating_sub(inner.width);
    let left = area.position.x;
    let right = left + area.size.width as i32;
    let logical = mode.order_layout.map_or(1200.0, |saved| saved.0);
    let width = ((logical * scale).round() as u32).min(area.size.width.saturating_sub(frame)).max(1);
    if orders && width <= inner.width { return Ok(()); }
    let last_x = (right - (width + frame) as i32).max(left);
    let x = if mode.attached {
        let on_left = mode.saved_position.filter(|s| s.attached).map_or(pos.x == left, |s| s.left);
        if on_left { left } else { last_x }
    } else {
        let centered = pos.x + (inner.width as i32 - width as i32) / 2;
        mode.order_layout.filter(|s| s.2 == pos.x).map_or(centered, |s| s.1).clamp(left, last_x)
    };
    main.set_size(PhysicalSize::new(width, inner.height))?;
    main.set_position(PhysicalPosition::new(x, pos.y))?;
    mode.order_layout = if orders { Some((f64::from(inner.width) / scale, pos.x, x)) } else { None };
    mode.observed_position = Some(main.outer_position()?);
    mode.observed_size = Some(main.outer_size()?);
    mode.outside_since = None;
    Ok(())
}

#[tauri::command]
pub async fn set_order_workspace(window: WebviewWindow, app: AppHandle, orders: bool) -> Result<(), String> {
    if window.label() != "main" { return Err("仅允许调整主窗口".into()); }
    resize_workspace(&app, &window, orders).map_err(|e| e.to_string())
}

pub fn start(app: AppHandle) {
    std::thread::spawn(move || loop {
        let active = app.state::<Dock>().active.load(Ordering::Relaxed);
        std::thread::sleep(Duration::from_millis(if active { 100 } else { 300 }));
        if !app.state::<Dock>().initialized.load(Ordering::Relaxed) { continue; }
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
pub fn set_edge_dock(app: AppHandle, enabled: bool, pinned: bool, always_on_top: Option<bool>, restore: Option<bool>) -> Result<bool, String> {
    let result = || -> tauri::Result<bool> {
        let dock = app.state::<Dock>();
        let Some(main) = app.get_webview_window("main") else { return Ok(false); };
        let Some(handle) = app.get_webview_window(HANDLE_LABEL) else { return Ok(false); };
        let Ok(mut mode) = dock.mode.lock() else { return Ok(false); };
        let was_enabled = dock.active.load(Ordering::Relaxed);
        let restoring = restore.unwrap_or(false);
        mode.always_on_top = always_on_top.unwrap_or(false);
        mode.enabled = enabled;
        if restoring || enabled != was_enabled {
            if mode.collapsed { main.show()?; }
            if handle.is_visible()? { handle.hide()?; }
            mode.collapsed = false;
            mode.attached = false;
            if restoring {
                mode.saved_position = read_position(&app);
                if let Some(saved) = mode.saved_position {
                    if enabled && saved.attached {
                        if let Some((panel, edge)) = restore_layout(&main, Some(saved))? {
                            main.set_position(PhysicalPosition::new(panel.x, panel.y))?;
                            mode.attached = true;
                            save_position(&app, &mut mode, panel, Some(edge));
                        }
                    } else if saved.x.is_some() || !saved.attached {
                        restore_floating(&main, saved)?;
                    }
                }
            }
            let position = main.outer_position()?;
            let size = main.outer_size()?;
            mode.observed_position = Some(position);
            mode.observed_size = Some(size);
            if !mode.attached && !main.is_maximized()? && !main.is_minimized()? {
                save_position(&app, &mut mode, Bounds { x: position.x, y: position.y, width: size.width, height: size.height }, None);
            }
        }
        let top = mode.attached || mode.always_on_top;
        main.set_always_on_top(top)?;
        if top { raise_without_focus(&main); }
        mode.pinned = pinned;
        mode.outside_since = None;
        dock.active.store(enabled, Ordering::Relaxed);
        dock.initialized.store(true, Ordering::Relaxed);
        Ok(mode.attached)
    };
    result().map_err(|error| error.to_string())
}

#[tauri::command]
pub fn get_saved_dock_position(app: AppHandle) -> Option<DockPosition> {
    read_position(&app)
}

#[tauri::command]
pub fn restore_saved_dock_position(app: AppHandle, position: Option<DockPosition>) -> Result<(), String> {
    let dock = app.state::<Dock>();
    let mut mode = dock.mode.lock().map_err(|_| "贴边状态不可用".to_string())?;
    if dock.active.load(Ordering::Relaxed) {
        return Err("请先关闭贴边功能再恢复位置。".to_string());
    }
    let path = position_file(&app).map_err(|e| e.to_string())?;
    if let Some(position) = position {
        if position.edge_x.unsigned_abs() > 100_000 || position.y.unsigned_abs() > 100_000 || position.x.is_some_and(|x| x.unsigned_abs() > 100_000) {
            return Err("备份中的吸附位置超出有效范围。".to_string());
        }
        fs::create_dir_all(path.parent().ok_or("无配置目录")?).map_err(|e| e.to_string())?;
        let temp = path.with_extension("tmp");
        fs::write(&temp, serde_json::to_vec(&position).map_err(|e| e.to_string())?).map_err(|e| e.to_string())?;
        fs::rename(&temp, &path).map_err(|e| e.to_string())?;
    } else {
        match fs::remove_file(&path) {
            Ok(()) => {},
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {},
            Err(e) => return Err(e.to_string()),
        }
    }
    mode.saved_position = position;
    Ok(())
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
    fn near_or_over_both_edges_only() {
        let area = Bounds { x: -1920, y: 0, width: 1920, height: 1080 };
        let hit = |x| {
            let (panel, edge) = dock_bounds(area, PhysicalSize::new(760, 720), 1.0, Some(PhysicalPosition::new(x, 40)));
            near_or_across_edge(x, panel, edge)
        };
        for x in [-2679, -2070, -1920, -1892, -788, -760, -640, -1] {
            assert!(hit(x), "expected snap at {x}");
        }
        for x in [-2680, -1891, -1280, -789, 0] {
            assert!(!hit(x), "unexpected snap at {x}");
        }
    }

    #[test]
    fn dock_uses_monitor_work_area_and_dpi() {
        let area = Bounds { x: -1920, y: 30, width: 1920, height: 1040 };
        let (panel, handle) = dock_bounds(area, PhysicalSize::new(760, 720), 1.5, None);
        assert_eq!(panel.x, -760);
        assert_eq!(handle.width, 12);
        assert_eq!(handle.height, 168);
        assert!(handle.contains(-1.0, 550.0));
        assert!(!handle.contains(0.0, 550.0));
        assert!(!handle.contains(-1.0, 30.0));
    }
    #[test]
    fn dock_can_snap_left_and_retain_vertical_position() {
        let area = Bounds { x: 100, y: 20, width: 1920, height: 1080 };
        let (panel, handle) = dock_bounds(
            area, PhysicalSize::new(760, 720), 1.0, Some(PhysicalPosition::new(118, 124)),
        );
        assert_eq!((panel.x, panel.y), (100, 124));
        assert_eq!(handle.x, 100);
        assert!(handle.contains(101.0, 480.0));
    }

}

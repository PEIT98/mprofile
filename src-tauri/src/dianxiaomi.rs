//! Isolated store sessions; only the main application can create or destroy them.
use sha2::{Digest, Sha256};
use std::{collections::HashSet, fs, sync::{Mutex, OnceLock}, thread, time::Duration};
use tauri::{AppHandle, Emitter, Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder, WindowEvent};
use tauri::webview::PageLoadEvent;

fn identity(browser: &str, profile_id: &str) -> Result<(String, String), String> {
    let browser = browser.to_ascii_lowercase();
    if !matches!(browser.as_str(), "edge" | "chrome") || profile_id.is_empty() {
        return Err("无效的浏览器配置".into());
    }
    let key = format!("{browser}:{profile_id}");
    let label = format!("dxm-{:x}", Sha256::digest(key.as_bytes()));
    Ok((key, label))
}

// Only automatic, short-lived webviews are eligible for automatic destruction.
fn automatic_windows() -> &'static Mutex<HashSet<String>> {
    static WINDOWS: OnceLock<Mutex<HashSet<String>>> = OnceLock::new();
    WINDOWS.get_or_init(|| Mutex::new(HashSet::new()))
}

fn is_automatic(label: &str) -> bool {
    automatic_windows().lock().map(|windows| windows.contains(label)).unwrap_or(false)
}

fn release_automatic(label: &str) -> bool {
    automatic_windows().lock().map(|mut windows| windows.remove(label)).unwrap_or(false)
}

// Serialize user open/close and automatic cleanup so the user's window cannot
// accidentally be destroyed by a background check that has relinquished ownership.
fn with_child_operation<T>(operation: impl FnOnce() -> Result<T, String>) -> Result<T, String> {
    static OPERATIONS: Mutex<()> = Mutex::new(());
    let _guard = OPERATIONS.lock().map_err(|_| "子环境操作暂不可用".to_string())?;
    operation()
}

fn probe_login(window: &WebviewWindow, key: &str) {
    // Never run the request on arbitrary sites or expose the session cookies.
    let Ok(url) = window.url() else { return; };
    if url.scheme() != "https" || url.host_str() != Some("www.dianxiaomi.com") {
        // Allow a trusted Dianxiaomi authentication subdomain to request visible login.
        // Never inject script or make API requests on another origin.
        if is_automatic(window.label()) && url.scheme() == "https" {
            if let Some(host) = url.host_str() {
                let auth_host = host.ends_with(".dianxiaomi.com")
                    && matches!(host.split('.').next(), Some("login" | "passport" | "auth"));
                if auth_host {
                    let _ = window.emit("mprofile-dianxiaomi-login", serde_json::json!({
                        "accountKey": key, "loggedIn": false, "error": "请在店小秘登录页面完成验证", "needsLogin": true
                    }));
                }
            }
        }
        return;
    }
    let script = include_str!("dianxiaomi_probe.js")
        .replace("__MPROFILE_ACCOUNT_KEY__", &serde_json::to_string(key).unwrap_or_default())
        .replace("__MPROFILE_BACKGROUND__", if is_automatic(window.label()) { "true" } else { "false" });
    let _ = window.eval(&script);
}

fn open_child(app: &AppHandle, browser: &str, profile_id: &str, name: &str) -> Result<WebviewWindow, String> {
    let (key, label) = identity(browser, profile_id)?;
    if release_automatic(&label) {
        let _ = app.emit("mprofile-dianxiaomi-auto-release", &key);
    }
    build_child(app, browser, profile_id, name, true)
}

fn build_child(app: &AppHandle, browser: &str, profile_id: &str, name: &str, visible: bool) -> Result<WebviewWindow, String> {
    let (key, label) = identity(browser, profile_id)?;
    if let Some(window) = app.get_webview_window(&label) {
        if !visible { return Err("子环境已打开".into()); }
        window.set_title(&format!("店小秘 · {name}")).map_err(|e| e.to_string())?;
        window.show().map_err(|e| e.to_string())?;
        window.unminimize().map_err(|e| e.to_string())?;
        window.set_focus().map_err(|e| e.to_string())?;
        probe_login(&window, &key);
        return Ok(window);
    }
    let directory = app.path().app_local_data_dir().map_err(|e| e.to_string())?
        .join("dianxiaomi").join(&label);
    fs::create_dir_all(&directory).map_err(|e| e.to_string())?;
    let url = "https://www.dianxiaomi.com/".parse().map_err(|_| "店小秘网址无效".to_string())?;
    let closed_key = key.clone();
    let closed_label = label.clone();
    let title = if visible { format!("店小秘 · {name}") } else { format!("店小秘登录 · {name}（验证成功后自动关闭）") };
    let window = WebviewWindowBuilder::new(app, label, WebviewUrl::External(url))
        .title(title)
        .data_directory(directory)
        .inner_size(1100.0, 760.0)
        .min_inner_size(500.0, 400.0)
        .center()
        .visible(visible)
        .focused(visible)
        .on_page_load(move |window, payload| {
            if matches!(payload.event(), PageLoadEvent::Finished) {
                probe_login(&window, &key);
            }
        })
        .build().map_err(|e| e.to_string())?;
    let handle = app.clone();
    window.on_window_event(move |event| {
        if matches!(event, WindowEvent::Destroyed) {
            release_automatic(&closed_label);
            let _ = handle.emit("mprofile-dianxiaomi-closed", &closed_key);
        }
    });
    if visible {
        window.show().map_err(|e| e.to_string())?;
        window.set_focus().map_err(|e| e.to_string())?;
    }
    Ok(window)
}

fn wait_closed(app: &AppHandle, label: &str) -> Result<(), String> {
    for _ in 0..50 {
        if app.get_webview_window(label).is_none() { return Ok(()); }
        thread::sleep(Duration::from_millis(100));
    }
    Err("子环境尚未完全关闭，请稍后重试".into())
}

fn close_child(app: &AppHandle, browser: &str, profile_id: &str) -> Result<bool, String> {
    let (_, label) = identity(browser, profile_id)?;
    if let Some(window) = app.get_webview_window(&label) {
        window.destroy().map_err(|e| e.to_string())?;
        wait_closed(app, &label)?;
        Ok(true)
    } else {
        Ok(false)
    }
}

#[tauri::command]
pub async fn open_dianxiaomi(window: WebviewWindow, app: AppHandle, browser: String, profile_id: String, name: String) -> Result<(), String> {
    if window.label() != "main" { return Err("不允许从该窗口打开子环境".into()); }
    tauri::async_runtime::spawn_blocking(move || with_child_operation(|| open_child(&app, &browser, &profile_id, &name).map(|_| ())))
        .await.map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn close_dianxiaomi(window: WebviewWindow, app: AppHandle, browser: String, profile_id: String) -> Result<bool, String> {
    if window.label() != "main" { return Err("不允许从该窗口关闭子环境".into()); }
    tauri::async_runtime::spawn_blocking(move || with_child_operation(|| close_child(&app, &browser, &profile_id)))
        .await.map_err(|e| e.to_string())?
}

fn start_auto(app: &AppHandle, browser: &str, profile_id: &str, name: &str) -> Result<bool, String> {
    let (_, label) = identity(browser, profile_id)?;
    if app.get_webview_window(&label).is_some() { return Ok(false); }
    {
        let mut windows = automatic_windows().lock().map_err(|_| "无法启动自动检测".to_string())?;
        if !windows.insert(label.clone()) { return Ok(false); }
    }
    match build_child(app, browser, profile_id, name, false) {
        Ok(_) => Ok(true),
        Err(error) => {
            release_automatic(&label);
            Err(error)
        }
    }
}

fn finish_auto(app: &AppHandle, browser: &str, profile_id: &str, show_login: bool) -> Result<bool, String> {
    let (_, label) = identity(browser, profile_id)?;
    if !is_automatic(&label) { return Ok(false); }
    if show_login {
        if let Some(window) = app.get_webview_window(&label) {
            window.show().map_err(|e| e.to_string())?;
            window.unminimize().map_err(|e| e.to_string())?;
            window.set_focus().map_err(|e| e.to_string())?;
            Ok(true)
        } else { Ok(false) }
    } else {
        if !release_automatic(&label) { return Ok(false); }
        close_child(app, browser, profile_id)
    }
}

#[tauri::command]
pub async fn start_dianxiaomi_auto_check(window: WebviewWindow, app: AppHandle, browser: String, profile_id: String, name: String) -> Result<bool, String> {
    if window.label() != "main" { return Err("不允许从该窗口检查子环境".into()); }
    tauri::async_runtime::spawn_blocking(move || with_child_operation(|| start_auto(&app, &browser, &profile_id, &name)))
        .await.map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn finish_dianxiaomi_auto_check(window: WebviewWindow, app: AppHandle, browser: String, profile_id: String, show_login: bool) -> Result<bool, String> {
    if window.label() != "main" { return Err("不允许从该窗口操作子环境".into()); }
    tauri::async_runtime::spawn_blocking(move || with_child_operation(|| finish_auto(&app, &browser, &profile_id, show_login)))
        .await.map_err(|e| e.to_string())?
}

#[cfg(windows)]
pub fn verify_auto_lifecycle(app: &AppHandle) -> Result<(), String> {
    let browser = "edge";
    let profile = "自动检测测试 Profile";
    let (_, label) = identity(browser, profile)?;
    if !start_auto(app, browser, profile, profile)? { return Err("未启动自动检测".into()); }
    let window = app.get_webview_window(&label).ok_or("未创建自动检测窗口")?;
    if window.is_visible().map_err(|e| e.to_string())? { return Err("自动检测窗口不应显示".into()); }
    if !finish_auto(app, browser, profile, false)? || app.get_webview_window(&label).is_some() {
        return Err("自动检测完成后未释放窗口".into());
    }
    if !start_auto(app, browser, profile, profile)? { return Err("无法重新启动自动检测".into()); }
    if !finish_auto(app, browser, profile, true)? { return Err("无法显示登录提示".into()); }
    let window = app.get_webview_window(&label).ok_or("未找到登录提示窗口")?;
    if !window.is_visible().map_err(|e| e.to_string())? { return Err("登录提示窗口未显示".into()); }
    open_child(app, browser, profile, profile)?;
    if finish_auto(app, browser, profile, false)? { return Err("自动检测关闭了手动接管的窗口".into()); }
    if !close_child(app, browser, profile)? { return Err("未找到手动窗口".into()); }
    Ok(())
}

#[cfg(windows)]
pub fn verify_window_lifecycle(app: &AppHandle) -> Result<(), String> {
    let profile = "自检 Profile";
    let (_, label) = identity("edge", profile)?;
    let window = open_child(app, "edge", profile, "窗口测试")?;
    if !window.is_visible().map_err(|e| e.to_string())? {
        return Err("子窗口未显示".into());
    }
    window.hide().map_err(|e| e.to_string())?;
    let restored = open_child(app, "edge", profile, "窗口测试")?;
    if !restored.is_visible().map_err(|e| e.to_string())? || restored.label() != label {
        return Err("窗口未恢复显示".into());
    }
    if !close_child(app, "edge", profile)? {
        return Err("菜单关闭未找到子窗口".into());
    }
    let reopened = open_child(app, "edge", profile, "窗口测试")?;
    if !reopened.is_visible().map_err(|e| e.to_string())? {
        return Err("重新打开失败".into());
    }
    reopened.close().map_err(|e| e.to_string())?;
    wait_closed(app, &label)?;
    if close_child(app, "edge", profile)? {
        return Err("窗口右上角关闭没有销毁窗口".into());
    }
    Ok(())
}

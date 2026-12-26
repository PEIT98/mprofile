//! Isolated store sessions; only the main application can create or destroy them.
use sha2::{Digest, Sha256};
use std::{fs, thread, time::Duration};
use tauri::{AppHandle, Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder};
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

fn probe_login(window: &WebviewWindow, key: &str) {
    // Never run the request on arbitrary sites or expose the session cookies.
    let Ok(url) = window.url() else { return; };
    if url.scheme() != "https" || url.host_str() != Some("www.dianxiaomi.com") {
        return;
    }
    let script = r#"(async()=>{
      if (location.origin !== 'https://www.dianxiaomi.com') return;
      const result = { accountKey: %KEY%, loggedIn: false, error: null };
      try {
        const response = await fetch('/api/userIn.json', { credentials: 'include', cache: 'no-store' });
        const data = await response.json();
        const text = JSON.stringify(data || {}).toLowerCase();
        result.loggedIn = response.ok && !/(login|未登录|请先登录|unauth|not.?login)/.test(text)
          && !((data && data.success === false) || (data && data.code === 401));
      } catch (_) {
        result.error = '暂时无法确认登录状态';
      }
      if (window.__TAURI__?.event?.emit) {
        await window.__TAURI__.event.emit('mprofile-dianxiaomi-login', result);
      }
    })();"#.replace("%KEY%", &serde_json::to_string(key).unwrap_or_default());
    let _ = window.eval(&script);
}

fn open_child(app: &AppHandle, browser: &str, profile_id: &str, name: &str) -> Result<WebviewWindow, String> {
    let (key, label) = identity(browser, profile_id)?;
    if let Some(window) = app.get_webview_window(&label) {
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
    let window = WebviewWindowBuilder::new(app, label, WebviewUrl::External(url))
        .title(format!("店小秘 · {name}"))
        .data_directory(directory)
        .inner_size(1100.0, 760.0)
        .min_inner_size(500.0, 400.0)
        .center()
        .visible(true)
        .focused(true)
        .on_page_load(move |window, payload| {
            if matches!(payload.event(), PageLoadEvent::Finished) {
                probe_login(&window, &key);
            }
        })
        .build().map_err(|e| e.to_string())?;
    window.show().map_err(|e| e.to_string())?;
    window.set_focus().map_err(|e| e.to_string())?;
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
    tauri::async_runtime::spawn_blocking(move || open_child(&app, &browser, &profile_id, &name).map(|_| ()))
        .await.map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn close_dianxiaomi(window: WebviewWindow, app: AppHandle, browser: String, profile_id: String) -> Result<bool, String> {
    if window.label() != "main" { return Err("不允许从该窗口关闭子环境".into()); }
    tauri::async_runtime::spawn_blocking(move || close_child(&app, &browser, &profile_id))
        .await.map_err(|e| e.to_string())?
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

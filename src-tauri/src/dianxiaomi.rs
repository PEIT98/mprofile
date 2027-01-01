//! Isolated store sessions; only the main application can create or destroy them.
use sha2::{Digest, Sha256};
use std::{collections::HashMap, fs, sync::{Mutex, OnceLock}, thread, time::Duration};
use tauri::{AppHandle, Emitter, Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder, WindowEvent};
use tauri::webview::PageLoadEvent;

pub(crate) fn identity(browser: &str, profile_id: &str) -> Result<(String, String), String> {
    let browser = browser.to_ascii_lowercase();
    if !matches!(browser.as_str(), "edge" | "chrome") || profile_id.is_empty() {
        return Err("无效的浏览器配置".into());
    }
    let key = format!("{browser}:{profile_id}");
    let label = format!("dxm-{:x}", Sha256::digest(key.as_bytes()));
    Ok((key, label))
}

// Only background-owned webviews are eligible for automatic destruction.
fn automatic_windows() -> &'static Mutex<HashMap<String, Option<String>>> {
    static WINDOWS: OnceLock<Mutex<HashMap<String, Option<String>>>> = OnceLock::new();
    WINDOWS.get_or_init(|| Mutex::new(HashMap::new()))
}

fn is_automatic(label: &str) -> bool {
    automatic_windows().lock().map(|windows| windows.contains_key(label)).unwrap_or(false)
}

fn release_automatic(label: &str) -> bool {
    automatic_windows().lock().map(|mut windows| windows.remove(label).is_some()).unwrap_or(false)
}

// Serialize user open/close and automatic cleanup so the user's window cannot
// accidentally be destroyed by a background check that has relinquished ownership.
fn with_child_operation<T>(operation: impl FnOnce() -> Result<T, String>) -> Result<T, String> {
    static OPERATIONS: Mutex<()> = Mutex::new(());
    let _guard = OPERATIONS.lock().map_err(|_| "子环境操作暂不可用".to_string())?;
    operation()
}

fn probe_login(window: &WebviewWindow, key: &str) {
    // Consume one request per attempt, even if the page navigates multiple times.
    let ticket = {
        let Ok(mut windows) = automatic_windows().lock() else { return; };
        match windows.get_mut(window.label()) {
            Some(slot) => match slot.take() { Some(id) => Some(id), None => return },
            None => None,
        }
    };
    // Never run the request on arbitrary sites or expose the session cookies.
    let Ok(url) = window.url() else { return; };
    if url.scheme() != "https" || url.host_str() != Some("www.dianxiaomi.com") {
        // Report a trusted sign-in redirect without opening a visible window.
        // Never inject script or make API requests on another origin.
        if ticket.is_some() && url.scheme() == "https" {
            if let Some(host) = url.host_str() {
                let auth_host = host.ends_with(".dianxiaomi.com")
                    && matches!(host.split('.').next(), Some("login" | "passport" | "auth"));
                if auth_host {
                    let _ = window.emit("mprofile-dianxiaomi-login", serde_json::json!({
                        "accountKey": key, "ticket": ticket, "loggedIn": false, "error": "请在店小秘登录页面完成验证", "needsLogin": true
                    }));
                }
            }
        }
        return;
    }
    let script = include_str!("dianxiaomi_probe.js")
        .replace("__MPROFILE_BACKGROUND__", &serde_json::to_string(&ticket).unwrap_or_default())
        .replace("__MPROFILE_ACCOUNT_KEY__", &serde_json::to_string(key).unwrap_or_default());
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
    let title = if visible { format!("店小秘 · {name}") } else { format!("店小秘 · {name}") };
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

fn start_auto(app: &AppHandle, browser: &str, profile_id: &str, name: &str, ticket: String, refresh: bool) -> Result<bool, String> {
    let (key, label) = identity(browser, profile_id)?;
    if let Some(window) = app.get_webview_window(&label) {
        {
            let mut windows = automatic_windows().lock().map_err(|_| "无法检查子环境".to_string())?;
            let Some(slot) = windows.get_mut(&label) else { return Ok(false); };
            *slot = Some(ticket);
        }
        if refresh {
            // Reload the same session. Leave third-party sign-in pages via the fixed home URL.
            let home = "https://www.dianxiaomi.com/".parse().map_err(|_| "网址错误".to_string())?;
            if window.url().ok().is_some_and(|url| url.scheme() == "https" && url.host_str() == Some("www.dianxiaomi.com")) {
                window.reload().map_err(|e| e.to_string())?;
            } else {
                window.navigate(home).map_err(|e| e.to_string())?;
            }
        } else {
            probe_login(&window, &key);
        }
        return Ok(true);
    }
    automatic_windows().lock().map_err(|_| "无法启动自动检测".to_string())?.insert(label.clone(), Some(ticket));
    match build_child(app, browser, profile_id, name, false) {
        Ok(_) => Ok(true),
        Err(error) => {
            release_automatic(&label);
            Err(error)
        }
    }
}

fn finish_auto(app: &AppHandle, browser: &str, profile_id: &str) -> Result<bool, String> {
    let (_, label) = identity(browser, profile_id)?;
    if !is_automatic(&label) { return Ok(false); }
    let closed = close_child(app, browser, profile_id)?;
    release_automatic(&label);
    Ok(closed)
}

#[tauri::command]
pub async fn start_dianxiaomi_auto_check(window: WebviewWindow, app: AppHandle, browser: String, profile_id: String, name: String, ticket: String, refresh: bool) -> Result<bool, String> {
    if window.label() != "main" { return Err("不允许从该窗口检查子环境".into()); }
    tauri::async_runtime::spawn_blocking(move || with_child_operation(|| start_auto(&app, &browser, &profile_id, &name, ticket, refresh)))
        .await.map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn finish_dianxiaomi_auto_check(window: WebviewWindow, app: AppHandle, browser: String, profile_id: String) -> Result<bool, String> {
    if window.label() != "main" { return Err("不允许从该窗口操作子环境".into()); }
    tauri::async_runtime::spawn_blocking(move || with_child_operation(|| finish_auto(&app, &browser, &profile_id)))
        .await.map_err(|e| e.to_string())?
}

#[derive(serde::Deserialize, serde::Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct OrderFilters {
    page_size: u32,
    mode: String,
    state: String,
    shop_id: String,
    apply_status: Option<String>,
    catalog_parts: Option<Vec<String>>,
    country: String,
    order_field: String,
    ascending: bool,
    start_time: String,
    end_time: String,
}

impl OrderFilters {
    fn valid(&self) -> bool {
        let date = |s: &str| s.is_empty() || (s.len() == 10 && s.bytes().enumerate().all(|(i,b)|
            if i == 4 || i == 7 { b == b'-' } else { b.is_ascii_digit() }));
        matches!(self.page_size, 20 | 50 | 100 | 200 | 300)
            && self.catalog_parts.as_ref().map_or(true, |parts| self.mode == "catalog"
                && (1..=3).contains(&parts.len())
                && parts.iter().all(|s| matches!(s.as_str(), "shops" | "groups" | "counts")))
            && matches!(self.apply_status.as_deref(), None | Some("success") | Some("fail"))
            && matches!(self.mode.as_str(), "catalog" | "list" | "search")
            && matches!(self.state.as_str(), "-1" | "paid" | "approved" | "processed" | "allocated_has" | "allocated_out"
                | "ship_failed" | "shipped" | "risk_control" | "refound" | "voided")
            && matches!(self.order_field.as_str(), "sku" | "order_create_time" | "order_timeout_time" | "order_pay_time"
                | "shipped_time" | "refunded_time" | "id")
            && (self.shop_id == "-1" || ((1..=32).contains(&self.shop_id.len()) && self.shop_id.bytes().all(|b| b.is_ascii_digit())))
            && (self.country.is_empty() || (self.country.len() == 2 && self.country.bytes().all(|b| b.is_ascii_uppercase())))
            && date(&self.start_time) && date(&self.end_time)
    }
}

// Only the local UI may send a read-only search to a specific profile.
#[tauri::command]
pub async fn search_dianxiaomi_orders(
    window: WebviewWindow, app: AppHandle, browser: String, profile_id: String,
    request_id: String, search_type: String, order_search_type: String, content: String, page_no: u32, filters: OrderFilters,
) -> Result<(), String> {
    if window.label() != "main" { return Err("仅允许从主窗口查询".into()); }
    let (key, label) = identity(&browser, &profile_id)?;
    if !matches!(search_type.as_str(), "orderId" | "sellerComment" | "packageNumber" | "fCode" | "sku" | "contactName" | "email")
        || !matches!(order_search_type.as_str(), "0" | "1" | "2")
        || page_no == 0 || !filters.valid() || (filters.mode == "search" && content.trim().is_empty()) || content.len() > 256_000
        || request_id.len() != 36 || !request_id.bytes().all(|b| b.is_ascii_hexdigit() || b == b'-')
    {
        return Err("请检查搜索条件或缩短搜索内容".into());
    }
    let data = serde_json::json!({
        "accountKey": key, "requestId": request_id, "searchType": search_type,
        "orderSearchType": order_search_type, "content": content, "pageNo": page_no, "filters": &filters,
    });
    let source = if filters.mode == "catalog" { include_str!("dianxiaomi_catalog.js") }
        else { include_str!("dianxiaomi_orders.js") };
    run_order_action(&app, &label, source, data)
}

#[tauri::command]
pub async fn save_dianxiaomi_picking(
    window: WebviewWindow, app: AppHandle, browser: String, profile_id: String,
    request_id: String, package_id: String, color: String, content: String,
) -> Result<(), String> {
    if window.label() != "main" { return Err("仅允许从主窗口保存备注".into()); }
    let (key, label) = identity(&browser, &profile_id)?;
    if package_id.is_empty() || package_id.len() > 32 || package_id == "0"
        || !package_id.bytes().all(|b| b.is_ascii_digit())
        || !matches!(color.len(), 3 | 6) || !color.bytes().all(|b| b.is_ascii_hexdigit())
        || request_id.len() != 36 || !request_id.bytes().all(|b| b.is_ascii_hexdigit() || b == b'-')
        || content.len() > 256_000
    {
        return Err("请检查包裹编号、备注颜色或长度".into());
    }
    let data = serde_json::json!({
        "accountKey": key, "requestId": request_id, "packageId": package_id,
        "color": color, "content": content,
    });
    run_order_action(&app, &label, include_str!("dianxiaomi_picking.js"), data)
}

#[derive(serde::Deserialize, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PickingWrite {
    package_id: String,
    content: String,
    color: String,
}

#[tauri::command]
pub async fn batch_dianxiaomi_picking(
    window: WebviewWindow, app: AppHandle, browser: String, profile_id: String,
    request_id: String, items: Vec<PickingWrite>,
) -> Result<(), String> {
    if window.label() != "main" { return Err("仅允许从主窗口批量保存备注".into()); }
    let (key, label) = identity(&browser, &profile_id)?;
    if items.is_empty() || items.len() > 300 || request_id.len() != 36
        || !request_id.bytes().all(|b| b.is_ascii_hexdigit() || b == b'-')
    {
        return Err("批量保存请求无效，请重新选择包裹".into());
    }
    let mut seen = std::collections::HashSet::new();
    for item in &items {
        let id = &item.package_id;
        if id.is_empty() || id.len() > 32 || id.starts_with('0')
            || !id.bytes().all(|b| b.is_ascii_digit()) || !seen.insert(id)
            || !matches!(item.color.len(), 3 | 6) || !item.color.bytes().all(|b| b.is_ascii_hexdigit())
            || item.content.len() > 256_000
        {
            return Err("请检查包裹编号、备注颜色或长度".into());
        }
    }
    let data = serde_json::json!({ "accountKey": key, "requestId": request_id, "items": items });
    run_order_action(&app, &label, include_str!("dianxiaomi_batch_picking.js"), data)
}

#[derive(serde::Deserialize, serde::Serialize)]
pub struct ContactWrite {
    id: String,
    number: String,
    contact: HashMap<String, String>,
}

#[tauri::command]
pub async fn batch_dianxiaomi_contacts(
    window: WebviewWindow, app: AppHandle, browser: String, profile_id: String,
    request_id: String, order_state: String, items: Vec<ContactWrite>,
) -> Result<(), String> {
    if window.label() != "main" { return Err("仅允许从主窗口修改收件信息".into()); }
    let (key, label) = identity(&browser, &profile_id)?;
    if items.is_empty() || items.len() > 300 || request_id.len() != 36
        || !request_id.bytes().all(|b| b.is_ascii_hexdigit() || b == b'-')
        || !matches!(order_state.as_str(), "paid" | "approved" | "single" | "email")
        || (matches!(order_state.as_str(), "single" | "email") && items.len() != 1)
    {
        return Err("订单状态或请求无效，请重新选择".into());
    }
    let fields = ["contactPerson", "phoneNumber", "mobile", "email", "companyName", "taxNumber",
        "country", "province", "city", "district", "zip", "detailAddress", "address2",
        "apartmentNumber", "shortAddress"];
    let mut ids = std::collections::HashSet::new();
    let mut numbers = std::collections::HashSet::new();
    for item in &items {
        if item.id.is_empty() || item.id.len() > 32 || item.id.starts_with('0')
            || !item.id.bytes().all(|b| b.is_ascii_digit()) || !ids.insert(&item.id)
            || item.number.is_empty() || item.number.len() > 128 || !numbers.insert(&item.number)
            || item.contact.len() != fields.len()
            || !fields.iter().all(|k| item.contact.get(*k).is_some_and(|v| v.len() <= 8192))
            || (order_state != "email" && (item.contact["country"].len() != 2
                || item.contact["contactPerson"].trim().is_empty()
                || item.contact["detailAddress"].trim().is_empty()))
        {
            return Err("包裹信息不完整、重复或过长，请核对".into());
        }
    }
    let data = serde_json::json!({
        "accountKey": key, "requestId": request_id, "orderState": order_state, "items": items,
    });
    run_order_action(&app, &label, include_str!("dianxiaomi_batch_contacts.js"), data)
}

#[derive(serde::Deserialize, serde::Serialize)]
#[serde(tag = "kind", rename_all = "camelCase", rename_all_fields = "camelCase", deny_unknown_fields)]
pub enum OrderEdit {
    Reapply { package_id: String, auth_id: String, committed: bool },
    ConfirmLabel { package_id: String, auth_id: String },
    SaveGroup { id: String, name: String, shop_ids: Vec<String> },
    DeleteGroup { id: String },
}

#[tauri::command]
pub async fn edit_dianxiaomi_order_data(
    window: WebviewWindow, app: AppHandle, browser: String, profile_id: String,
    request_id: String, edit: OrderEdit,
) -> Result<(), String> {
    if window.label() != "main" { return Err("仅允许从主窗口操作".into()); }
    let (key, label) = identity(&browser, &profile_id)?;
    let valid_id = |s: &str| (1..=32).contains(&s.len()) && !s.starts_with('0') && s.bytes().all(|b| b.is_ascii_digit());
    let valid = match &edit {
        OrderEdit::Reapply { package_id, auth_id, .. }
        | OrderEdit::ConfirmLabel { package_id, auth_id } => valid_id(package_id) && valid_id(auth_id),
        OrderEdit::SaveGroup { id, name, shop_ids } => (id.is_empty() || valid_id(id))
            && !name.trim().is_empty() && name.chars().count() <= 180
            && !shop_ids.is_empty() && shop_ids.iter().all(|s| valid_id(s)),
        OrderEdit::DeleteGroup { id } => valid_id(id),
    };
    if !valid || request_id.len() != 36 || !request_id.bytes().all(|b| b.is_ascii_hexdigit() || b == b'-') {
        return Err("请检查店铺组合或物流参数".into());
    }
    let data = serde_json::json!({ "accountKey": key, "requestId": request_id, "edit": edit });
    run_order_action(&app, &label, include_str!("dianxiaomi_edit.js"), data)
}

#[tauri::command]
pub async fn list_dianxiaomi_providers(
    window: WebviewWindow, app: AppHandle, browser: String, profile_id: String, request_id: String,
) -> Result<(), String> {
    if window.label() != "main" { return Err("仅允许从主窗口获取物流方式".into()); }
    let (key, label) = identity(&browser, &profile_id)?;
    if request_id.len() != 36 || !request_id.bytes().all(|b| b.is_ascii_hexdigit() || b == b'-') {
        return Err("物流查询编号无效".into());
    }
    let data = serde_json::json!({ "accountKey": key, "requestId": request_id });
    run_order_action(&app, &label, include_str!("dianxiaomi_providers.js"), data)
}

#[derive(serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ProviderChange {
    auth_id: String,
    save_type: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    order_state: Option<String>,
}

#[tauri::command]
pub async fn transition_dianxiaomi_packages(
    window: WebviewWindow, app: AppHandle, browser: String, profile_id: String,
    request_id: String, action: String, package_ids: Vec<String>, provider: Option<ProviderChange>,
) -> Result<(), String> {
    if window.label() != "main" { return Err("仅允许从主窗口批量操作订单".into()); }
    let (key, label) = identity(&browser, &profile_id)?;
    let mut seen = std::collections::HashSet::new();
    if (action == "saveProvider") != provider.is_some() {
        return Err("物流操作参数无效".into());
    }
    if let Some(change) = &provider {
        if change.auth_id.is_empty() || change.auth_id.len() > 32 || change.auth_id.starts_with('0')
            || !change.auth_id.bytes().all(|b| b.is_ascii_digit())
            || !matches!(change.save_type.as_str(), "0" | "1")
            || !matches!(change.order_state.as_deref(), None | Some("paid") | Some("approved"))
            || (change.order_state.as_deref() == Some("paid") && change.save_type != "0")
        {
            return Err("请重新选择物流方式".into());
        }
    }
    if !matches!(action.as_str(), "audit" | "moveAllocated" | "setVoided" | "recovery" | "applyTracking" | "saveProvider")
        || package_ids.is_empty() || package_ids.len() > 300
        || request_id.len() != 36 || !request_id.bytes().all(|b| b.is_ascii_hexdigit() || b == b'-')
        || package_ids.iter().any(|id| id.is_empty() || id.len() > 32 || id.starts_with('0')
            || !id.bytes().all(|b| b.is_ascii_digit()) || !seen.insert(id))
    {
        return Err("请重新勾选有效的包裹".into());
    }
    let data = serde_json::json!({
        "accountKey": key, "requestId": request_id, "action": action, "packageIds": package_ids, "provider": provider,
    });
    run_order_action(&app, &label, include_str!("dianxiaomi_audit.js"), data)
}

#[tauri::command]
pub async fn ship_dianxiaomi_package(
    window: WebviewWindow, app: AppHandle, browser: String, profile_id: String,
    request_id: String, package_id: String,
) -> Result<(), String> {
    if window.label() != "main" { return Err("仅允许从主窗口发货".into()); }
    let (key, label) = identity(&browser, &profile_id)?;
    if package_id.is_empty() || package_id.len() > 32 || package_id.starts_with('0')
        || !package_id.bytes().all(|b| b.is_ascii_digit())
        || request_id.len() != 36 || !request_id.bytes().all(|b| b.is_ascii_hexdigit() || b == b'-')
    {
        return Err("发货包裹编号无效".into());
    }
    let data = serde_json::json!({
        "accountKey": key, "requestId": request_id, "packageId": package_id,
    });
    run_order_action(&app, &label, include_str!("dianxiaomi_ship.js"), data)
}

fn run_order_action(app: &AppHandle, label: &str, source: &str, data: serde_json::Value) -> Result<(), String> {
    let child = app.get_webview_window(label).ok_or("子环境已关闭，请重新搜索")?;
    let url = child.url().map_err(|_| "无法获取子环境地址")?;
    if url.origin().ascii_serialization() != "https://www.dianxiaomi.com" {
        return Err("请在该配置的店小秘子环境完成登录".into());
    }
    let script = source.replace("__MPROFILE_QUERY__", &data.to_string());
    child.eval(&script).map_err(|_| "无法提交请求，请检查子环境".to_string())
}

#[cfg(windows)]
pub fn verify_auto_lifecycle(app: &AppHandle) -> Result<(), String> {
    let browser = "edge";
    let profile = "自动检测测试 Profile";
    let (_, label) = identity(browser, profile)?;
    let check = |id: &str, refresh| start_auto(app, browser, profile, profile, id.to_owned(), refresh);
    if !check("first", false)? { return Err("未启动自动检测".into()); }
    let window = app.get_webview_window(&label).ok_or("未创建子环境")?;
    let hwnd = window.hwnd().map_err(|e| e.to_string())?;
    for (id, refresh) in [("reuse", false), ("retry2", true), ("retry3", true)] {
        if !check(id, refresh)? { return Err("未复用子环境".into()); }
        let current = app.get_webview_window(&label).ok_or("找不到子环境")?;
        if current.is_visible().map_err(|e| e.to_string())? || current.hwnd().map_err(|e| e.to_string())? != hwnd {
            return Err("后台重试时显示或更换了窗口".into());
        }
    }
    if !finish_auto(app, browser, profile)? || app.get_webview_window(&label).is_some() {
        return Err("未释放空闲窗口".into());
    }
    if !check("restore", false)? { return Err("无法恢复隐藏窗口".into()); }
    let manual = open_child(app, browser, profile, profile)?;
    if !manual.is_visible().map_err(|e| e.to_string())? || check("skip", true)? || finish_auto(app, browser, profile)? {
        return Err("手动接管失败".into());
    }
    close_child(app, browser, profile)?;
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

#[tauri::command]
pub async fn dianxiaomi_package_detail(
    window: WebviewWindow, app: AppHandle, browser: String, profile_id: String,
    request_id: String, package_id: String, action: String,
    fields: std::collections::HashMap<String, String>,
) -> Result<(), String> {
    if window.label() != "main" { return Err("仅允许从主窗口操作订单".into()); }
    let (key, label) = identity(&browser, &profile_id)?;
    if request_id.len() != 36 || !request_id.bytes().all(|b| b.is_ascii_hexdigit() || b == b'-')
        || package_id.is_empty() || package_id.len() > 32 || package_id.starts_with('0')
        || !package_id.bytes().all(|b| b.is_ascii_digit())
        || !matches!(action.as_str(), "detail" | "templates" | "product" | "manual" | "cancel")
        || fields.len() > 32 || fields.iter().any(|(k,v)| k.len() > 32 || v.len() > 4096)
    { return Err("包裹编号或报关参数无效".into()); }
    let data = serde_json::json!({
        "accountKey": key, "requestId": request_id, "packageId": package_id,
        "action": action, "fields": fields,
    });
    run_order_action(&app, &label, include_str!("dianxiaomi_detail.js"), data)
}

#[derive(serde::Deserialize,serde::Serialize)]
#[serde(rename_all="camelCase",deny_unknown_fields)]
pub struct SourceRequest {
    order_product_id: String,
    goods_id: String,
    platform: String,
    change: Option<SourceChange>,
}
#[derive(serde::Deserialize,serde::Serialize)]
#[serde(rename_all="camelCase",deny_unknown_fields)]
struct SourceChange { id:String, previous:String, source_url:String }

#[tauri::command]
pub async fn product_source(window:WebviewWindow,app:AppHandle,browser:String,profile_id:String,
    request_id:String,source:SourceRequest) -> Result<(),String> {
    if window.label()!="main" {return Err("仅允许主窗口管理来源".into());}
    let (key,label)=identity(&browser,&profile_id)?;
    let valid=|s:&str| !s.is_empty() && s.len()<=32 && !s.starts_with('0') && s.bytes().all(|b| b.is_ascii_digit());
    if request_id.len()!=36 || !request_id.bytes().all(|b| b.is_ascii_hexdigit()||b==b'-')
        || !valid(&source.order_product_id) || (!source.goods_id.is_empty() && !valid(&source.goods_id))
        || source.platform.is_empty() || source.platform.len()>48
        || !source.platform.bytes().all(|b| b.is_ascii_alphanumeric()||matches!(b,b'-'|b'_'))
        || source.change.as_ref().is_some_and(|c| !valid(&c.id)||c.previous.len()>65536||c.source_url.len()>65536) {
        return Err("商品来源参数无效，请核对商品和平台".into());
    }
    run_order_action(&app,&label,include_str!("dianxiaomi_source.js"),
        serde_json::json!({"accountKey":key,"requestId":request_id,"source":source}))
}

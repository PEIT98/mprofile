//! Resolve the signed PDF inside the selected account. Only a main-window
//! button can submit a print job. The main webview never receives the PDF URL.
use std::{sync::{atomic::{AtomicBool, Ordering}, mpsc}, time::Duration};
use tauri::{AppHandle, Manager, Url, WebviewUrl, WebviewWindow, WebviewWindowBuilder, webview::DownloadEvent};

#[cfg(windows)]
mod printer;

const PDF_LIMIT: usize = 20 * 1024 * 1024;
static PRINTING: AtomicBool = AtomicBool::new(false);
struct PrintGuard;
impl Drop for PrintGuard {
    fn drop(&mut self) { PRINTING.store(false, Ordering::Release); }
}

fn print_url(package: &str, auth: &str) -> Result<Url, String> {
    for id in [package, auth] {
        if id.is_empty() || id.len() > 32 || id.starts_with('0') || !id.bytes().all(|c| c.is_ascii_digit()) {
            return Err("包裹或物流授权编号无效".into());
        }
    }
    let mut url = Url::parse("https://www.dianxiaomi.com/printMb.htm").map_err(|_| "面单地址无效")?;
    url.query_pairs_mut().append_pair("packageIds", package).append_pair("authId", auth).append_pair("isCos", "1");
    Ok(url)
}

fn is_pdf(url: &Url) -> bool {
    url.origin().ascii_serialization() == "https://print.dianxiaomi.com"
        && url.username().is_empty() && url.password().is_none()
        && url.path().to_ascii_lowercase().ends_with(".pdf")
}

fn resolve(app: &AppHandle, profile: &str, start: Url) -> Result<Url, String> {
    if app.get_webview_window(profile).is_none() {
        return Err("请先登录当前店小秘账号".into());
    }
    let directory = app.path().app_local_data_dir().map_err(|_| "无法访问账号目录")?
        .join("dianxiaomi").join(profile);
    let (tx, rx) = mpsc::channel::<Result<Url, String>>();
    let download = tx.clone();
    let loaded = tx.clone();
    // A transient WebView2 using the same account data directory follows the
    // authenticated GET. Navigation callbacks can observe cross-origin redirects.
    let helper = WebviewWindowBuilder::new(app, "label-resolver", WebviewUrl::External(start.clone()))
        .data_directory(directory)
        .visible(false).focused(false).skip_taskbar(true)
        .on_navigation(move |url| {
            if url == &start || url.as_str() == "about:blank" { return true; }
            if is_pdf(url) {
                let _ = tx.send(Ok(url.clone()));
            } else {
                let _ = tx.send(Err("面单跳转异常，请检查登录和物流授权".into()));
            }
            false
        })
        .on_download(move |_, event| {
            if let DownloadEvent::Requested { url, .. } = event {
                if is_pdf(&url) { let _ = download.send(Ok(url.clone())); }
            }
            false
        })
        .on_page_load(move |_, payload| {
            if is_pdf(payload.url()) { let _ = loaded.send(Ok(payload.url().clone())); }
        })
        .build().map_err(|_| "无法打开面单，稍后重试")?;
    let result = rx.recv_timeout(Duration::from_secs(25));
    let _ = helper.destroy();
    result.map_err(|_| "没有获取到面单，请检查面单是否已生成")?
}

async fn download(url: Url) -> Result<Vec<u8>, String> {
    if !is_pdf(&url) { return Err("面单地址无效".into()); }
    let client = reqwest::Client::builder().timeout(Duration::from_secs(30))
        .redirect(reqwest::redirect::Policy::none()).build().map_err(|_| "无法创建下载请求")?;
    let mut response = client.get(url).send().await.map_err(|_| "面单下载失败，请检查网络")?;
    if !response.status().is_success() { return Err(format!("面单下载失败 HTTP {}", response.status().as_u16())); }
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|_| "面单下载中断")? {
        if bytes.len() + chunk.len() > PDF_LIMIT { return Err("面单文件过大".into()); }
        bytes.extend_from_slice(&chunk);
    }
    if !bytes.starts_with(b"%PDF-") { return Err("未收到有效 PDF 面单".into()); }
    Ok(bytes)
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PrinterList {
    names: Vec<String>,
    default_name: Option<String>,
}

#[tauri::command]
pub async fn list_label_printers(window: WebviewWindow) -> Result<PrinterList, String> {
    if window.label() != "main" { return Err("仅限主窗口读取打印机".into()); }
    #[cfg(windows)]
    { tauri::async_runtime::spawn_blocking(printer::list).await.map_err(|_| "打印机列表读取中断")? }
    #[cfg(not(windows))]
    { Err("仅支持 Windows 打印".into()) }
}

#[tauri::command]
pub async fn label_printer_paper(window: WebviewWindow, printer_name: Option<String>) -> Result<String, String> {
    if window.label() != "main" { return Err("仅限主窗口读取纸张设置".into()); }
    #[cfg(windows)]
    { tauri::async_runtime::spawn_blocking(move || printer::paper(printer_name.as_deref()))
        .await.map_err(|_| "纸张设置读取中断")? }
    #[cfg(not(windows))]
    { let _ = printer_name; Err("仅支持 Windows 打印".into()) }
}

#[tauri::command]
pub async fn print_dianxiaomi_label(
    window: WebviewWindow, app: AppHandle, browser: String, profile_id: String,
    package_id: String, auth_id: String, printer_name: Option<String>,
) -> Result<String, String> {
    if window.label() != "main" { return Err("仅限主窗口打印".into()); }
    let (_, label) = crate::dianxiaomi::identity(&browser, &profile_id)?;
    let start = print_url(&package_id, &auth_id)?;
    if PRINTING.swap(true, Ordering::AcqRel) { return Err("上一张面单仍在处理中，请检查 Windows 打印队列，暂不重复发送".into()); }
    let _guard = PrintGuard;
    #[cfg(windows)]
    let started = std::time::Instant::now();
    let url = tauri::async_runtime::spawn_blocking(move || resolve(&app, &label, start))
        .await.map_err(|_| "面单获取任务中断")??;
    let bytes = download(url).await?;
    #[cfg(windows)]
    {
        // A driver may block even in DeleteDC. Never let that monopolize the
        // account's work queue, or let another print race an unfinished job.
        tauri::async_runtime::spawn_blocking(move || {
            use std::{sync::{Arc, atomic::AtomicUsize}, time::Instant};
            let deadline = (started + Duration::from_secs(100)).min(Instant::now() + Duration::from_secs(45));
            if Instant::now() >= deadline { return Err("面单获取超时，未发送到打印机".to_owned()); }
            let stage = Arc::new(AtomicUsize::new(0));
            let current = stage.clone();
            let (tx, rx) = mpsc::channel();
            std::thread::Builder::new().name("label-print".into()).spawn(move || {
                let result = printer::print(&bytes, printer_name.as_deref(), deadline, &current);
                drop(_guard);
                let _ = tx.send(result);
            }).map_err(|_| "无法启动打印线程".to_owned())?;
            rx.recv_timeout(deadline.saturating_duration_since(Instant::now())).map_err(|error| {
                let step = ["连接打印机", "渲染面单", "创建打印任务", "发送页面", "结束打印任务", "释放打印机"][stage.load(Ordering::Acquire)];
                let reason = if error == mpsc::RecvTimeoutError::Timeout { "超时" } else { "中断" };
                format!("{step}{reason}，请核对 Windows 打印队列和出纸情况，勿重复打印")
            })?
        }).await.map_err(|_| "未能确认打印结果，请检查队列")?
    }
    #[cfg(not(windows))]
    { let _ = (bytes, printer_name); Err("仅支持 Windows 打印".into()) }
}

#[cfg(windows)]
pub fn verify() -> bool {
    let Ok(url) = print_url("123456789012345678", "987654321098765") else { return false; };
    url.as_str() == "https://www.dianxiaomi.com/printMb.htm?packageIds=123456789012345678&authId=987654321098765&isCos=1"
        && print_url("10", "0").is_err()
        && Url::parse("https://print.dianxiaomi.com/day/label.pdf?key=example").is_ok_and(|url| is_pdf(&url))
        && !Url::parse("https://example.org/label.pdf").is_ok_and(|url| is_pdf(&url))
        && printer::check_selection()
        && printer::check_renderer()
}

// Keep the shared Vika token out of the webview storage and exported profiles.
use serde_json::Value;
use std::time::Duration;

#[cfg(windows)]
mod vault {
    use windows::{core::{w, PWSTR}, Win32::Security::Credentials::*};
    const TARGET: windows::core::PCWSTR = w!("mprofile/Freight/Vika");

    pub fn read() -> Result<Option<String>, String> {
        unsafe {
            let mut ptr = std::ptr::null_mut();
            if let Err(e) = CredReadW(TARGET, CRED_TYPE_GENERIC, Default::default(), &mut ptr) {
                if e.code().0 as u32 == 0x80070490 { return Ok(None); }
                return Err("无法读取 Windows 凭据".into());
            }
            if ptr.is_null() { return Ok(None); }
            let c = &*ptr;
            let value = if c.CredentialBlob.is_null() || c.CredentialBlobSize == 0 {
                None
            } else {
                let bytes = std::slice::from_raw_parts(c.CredentialBlob, c.CredentialBlobSize as usize);
                String::from_utf8(bytes.to_vec()).ok()
            };
            CredFree(ptr.cast());
            Ok(value)
        }
    }
    pub fn save(mut token: String) -> Result<(), String> {
        if token.is_empty() {
            if read()?.is_some() {
                unsafe { CredDeleteW(TARGET, CRED_TYPE_GENERIC, Default::default()) }
                    .map_err(|_| "移除 Windows 凭据失败")?;
            }
            return Ok(());
        }
        if token.len() > 2048 || !token.bytes().all(|b| b.is_ascii_graphic()) {
            return Err("API Token 格式不正确".into());
        }
        let credential = CREDENTIALW {
            Type: CRED_TYPE_GENERIC,
            TargetName: PWSTR(TARGET.0 as *mut u16),
            CredentialBlobSize: token.len() as u32,
            CredentialBlob: token.as_mut_ptr(),
            Persist: CRED_PERSIST_LOCAL_MACHINE,
            ..Default::default()
        };
        unsafe { CredWriteW(&credential, 0) }.map_err(|_| "保存 Windows 凭据失败".into())
    }
}

#[cfg(not(windows))]
mod vault {
    pub fn read() -> Result<Option<String>, String> { Ok(None) }
    pub fn save(_: String) -> Result<(), String> { Err("请使用 Windows 客户端".into()) }
}

#[tauri::command]
pub fn vika_credentials(window: tauri::WebviewWindow, token: Option<String>) -> Result<bool, String> {
    if window.label() != "main" { return Err("仅限主窗口使用".into()); }
    if let Some(value) = token { vault::save(value)?; }
    Ok(vault::read()?.is_some())
}

fn valid(id: &str, prefix: &str) -> bool {
    id.starts_with(prefix) && (4..=80).contains(&id.len()) && id.bytes().all(|b| b.is_ascii_alphanumeric())
}

#[tauri::command]
pub async fn vika_request(
    window: tauri::WebviewWindow, action: String, id: String, payload: Value,
) -> Result<Value, String> {
    if window.label() != "main" { return Err("仅限主窗口使用".into()); }
    if action != "spaces" && !valid(&id, if matches!(action.as_str(), "create" | "nodes") { "spc" } else { "dst" }) {
        return Err("请检查空间站或维格表 ID".into());
    }
    let secret = vault::read()?.ok_or("请先保存维格表 API Token")?;
    let client = reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none()).timeout(Duration::from_secs(30))
        .build().map_err(|_| "无法建立维格表连接")?;
    let root = "https://vika.cn/fusion/v1";
    let sheet = format!("{root}/datasheets/{id}");
    let records = format!("{sheet}/records");
    let request = match action.as_str() {
        "nodes" => client.get(format!("{root}/spaces/{id}/nodes")),
        "spaces" => client.get(format!("{root}/spaces")),
        "addField" => {
            let space = payload["space"].as_str().unwrap_or("");
            let field = &payload["field"];
            if !valid(space,"spc") || !matches!(field["type"].as_str(), Some("Text" | "SingleText")) {
                return Err("请检查空间站 ID 和列类型".into());
            }
            client.post(format!("{root}/spaces/{space}/datasheets/{id}/fields")).json(field)
        }
        "create" => client.post(format!("{root}/spaces/{id}/datasheets")).json(&payload),
        "fields" => client.get(format!("{sheet}/fields")),
        "list" => client.get(records.as_str()).query(&[
            ("pageSize", 1000u64), ("pageNum", payload["page"].as_u64().unwrap_or(1))
        ]),
        "add" => client.post(records.as_str()).json(&payload),
        "update" => client.patch(records.as_str()).json(&payload),
        "remove" => {
            let ids = payload["ids"].as_str().unwrap_or("");
            if ids.split(',').count() > 10 || !ids.split(',').all(|v| valid(v,"rec")) {
                return Err("无效的维格表记录 ID".into());
            }
            client.delete(records.as_str()).query(&[("recordIds", ids)])
        }
        _ => return Err("不支持的维格表操作".into()),
    };
    let response = request.bearer_auth(&secret).send().await
        .map_err(|_| "连接维格表失败或超时，请检查网络后重试")?;
    let status = response.status().as_u16();
    if status == 429 { return Err("VIKA_429".into()); }
    let result = response.json::<Value>().await.unwrap_or(Value::Null);
    let code = result["code"].as_i64()
        .or_else(|| result["code"].as_str()?.parse().ok()).unwrap_or(status as i64);
    if (200..300).contains(&status) && result["success"] == true && (200..300).contains(&code) {
        return Ok(result["data"].clone());
    }
    let step = match action.as_str() {
        "spaces" => "获取空间站", "nodes" => "查找报价表", "create" => "新建专用表", "fields" => "读取列",
        "addField" => "添加列", "list" => "读取记录", "add" => "写入记录",
        "update" => "更新记录", "remove" => "清理旧记录", _ => "请求",
    };
    let hint = match if status >= 400 { status as i64 } else { code } {
        401 => "Token 无效，请重新配置",
        403 | 602 => "请检查操作权限和 API 配额",
        404 | 301 => "请检查表格或空间站 ID 和权限",
        429 => return Err("VIKA_429".into()),
        _ => "请核对请求参数和操作权限",
    };
    // Never show raw request/response bodies or credentials in the UI.
    let detail = ["message", "msg", "error"].iter()
        .filter_map(|&k| result[k].as_str()).map(str::trim)
        .find(|v| !v.is_empty() && !v.eq_ignore_ascii_case("success"))
        .unwrap_or(hint).replace(secret.as_str(), "[已隐藏]");
    let safe: String = detail.chars().filter(|c| !c.is_control()).take(220).collect();
    Err(format!("维格表{step}失败（HTTP {status}，业务码 {code}）{safe}"))
}

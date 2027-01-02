// Keep the shared Vika token out of the webview storage and exported profiles.
use serde_json::Value;
use base64::{engine::general_purpose::STANDARD as BASE64, Engine as _};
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

const MAX_FILE: usize = 33 * 1024 * 1024;

fn upload_body(payload: &Value) -> Result<(String, Vec<u8>), String> {
    let encoded = payload["content"].as_str().ok_or("缺少报价附件")?;
    if encoded.len() > MAX_FILE / 3 * 4 { return Err("报价附件过大".into()); }
    let file = BASE64.decode(encoded).map_err(|_| "附件编码无效")?;
    if !file.starts_with(&[0x1f,0x8b,0x08]) || file.len() > MAX_FILE {
        return Err("报价附件格式无效".into());
    }
    // The filename and MIME part are fixed. No user-supplied multipart headers.
    let boundary = "----mprofileFreightAttachment9406fc07b657";
    if file.windows(boundary.len()).any(|w| w == boundary.as_bytes()) {
        return Err("附件内容与分隔符冲突".into());
    }
    let mut body = format!("--{boundary}\r\nContent-Disposition: form-data; name=\"file\"; filename=\"mprofile-freight.json.gz\"\r\nContent-Type: application/gzip\r\n\r\n").into_bytes();
    body.extend_from_slice(&file);
    body.extend_from_slice(format!("\r\n--{boundary}--\r\n").as_bytes());
    Ok((format!("multipart/form-data; boundary={boundary}"),body))
}

fn file_url(payload: &Value) -> Result<reqwest::Url,String> {
    let path = payload["token"].as_str().unwrap_or("");
    if !path.starts_with("space/") || path.len()>512 || path.contains("..") ||
        !path.bytes().all(|b| b.is_ascii_alphanumeric() || b"/._-".contains(&b)) {
        return Err("维格表附件路径无效".into());
    }
    let fallback = format!("https://s4.vika.cn/{path}");
    let raw = payload["url"].as_str().filter(|v| !v.is_empty()).unwrap_or(&fallback);
    let url = reqwest::Url::parse(raw).map_err(|_| "附件地址无效")?;
    if url.scheme()!="https" || !url.host_str().unwrap_or("").ends_with(".vika.cn") ||
        url.port().is_some() || !url.username().is_empty() || url.password().is_some() ||
        url.path().strip_prefix('/')!=Some(path) {
        return Err("报价附件地址不属于维格表或路径不符".into());
    }
    Ok(url)
}

async fn download_file(client:&reqwest::Client,payload:&Value) -> Result<Value,String> {
    // Signed storage links must never receive the user's API credential.
    let mut response=client.get(file_url(payload)?).timeout(Duration::from_secs(90))
        .send().await.map_err(|_|"下载报价附件失败，请检查网络")?;
    if !response.status().is_success() { return Err(format!("附件下载失败（HTTP {}），请重试",response.status().as_u16())); }
    if response.content_length().unwrap_or(0)>MAX_FILE as u64 { return Err("报价附件过大".into()); }
    let mut data=Vec::new();
    while let Some(chunk)=response.chunk().await.map_err(|_|"报价附件下载中断")? {
        if data.len()+chunk.len()>MAX_FILE { return Err("报价附件过大".into()); }
        data.extend_from_slice(&chunk);
    }
    Ok(Value::String(BASE64.encode(data)))
}

#[tauri::command]
pub async fn vika_request(
    window: tauri::WebviewWindow, action: String, id: String, payload: Value, token: Option<String>,
) -> Result<Value, String> {
    if window.label() != "main" { return Err("仅限主窗口使用".into()); }
    if action != "spaces" && !valid(&id, if matches!(action.as_str(), "create" | "nodes") { "spc" } else { "dst" }) {
        return Err("请检查空间站或维格表 ID".into());
    }
    // A proposed key is transient until the selected attachment table is verified.
    let secret = match token {
        Some(key) if !key.is_empty() && key.len() <= 2048 && key.bytes().all(|b| b.is_ascii_graphic()) => key,
        Some(_) => return Err("API 密钥格式不正确".into()),
        None => vault::read()?.ok_or("请先填写维格表 API 密钥")?,
    };
    let client = reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none()).timeout(Duration::from_secs(30))
        .build().map_err(|_| "无法建立维格表连接")?;
    let root = "https://vika.cn/fusion/v1";
    let sheet = format!("{root}/datasheets/{id}");
    let records = format!("{sheet}/records");
    let request = match action.as_str() {
        "download" => return download_file(&client,&payload).await,
        "upload" => {
            let (kind,body)=upload_body(&payload)?;
            client.post(format!("{sheet}/attachments")).timeout(Duration::from_secs(90))
                .header(reqwest::header::CONTENT_TYPE,kind).body(body)
        }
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
        "upload" => "上传报价附件", "spaces" => "获取空间站", "nodes" => "查找报价表", "create" => "新建专用表", "fields" => "读取列",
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

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn attachment_body_is_a_single_binary_file() {
        let bytes = [0x1f_u8,0x8b,8,0,0,254,255];
        let (kind,body)=upload_body(&json!({"content":BASE64.encode(bytes)})).unwrap();
        let boundary=kind.strip_prefix("multipart/form-data; boundary=").unwrap();
        assert!(body.starts_with(format!("--{boundary}\r\nContent-Disposition: form-data; name=\"file\";").as_bytes()));
        assert!(body.windows(bytes.len()).any(|b| b==bytes.as_slice()));
        assert!(body.ends_with(format!("\r\n--{boundary}--\r\n").as_bytes()));
        assert!(upload_body(&json!({"content":"YWJj"})).is_err());
    }

    #[test]
    fn storage_url_matches_approved_path() {
        let mut p=json!({"token":"space/2027/01/02/test"});
        assert_eq!(file_url(&p).unwrap().host_str(),Some("s4.vika.cn"));
        p["url"]=json!("https://s1.vika.cn/space/2027/01/02/test?sign=sample");
        assert!(file_url(&p).is_ok());
        for invalid in ["http://s4.vika.cn/space/2027/01/02/test","https://s4.vika.cn/space/other",
                        "https://s4.vika.cn.example.org/space/2027/01/02/test"] {
            p["url"]=json!(invalid);
            assert!(file_url(&p).is_err());
        }
    }
}

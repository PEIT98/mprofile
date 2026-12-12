use crate::{browser::BrowserProfile, process};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{collections::HashSet, fs, io::Write, path::Path};
use tempfile::NamedTempFile;
use uuid::Uuid;

const ROOTS: [&str; 3] = ["bookmark_bar", "other", "synced"];

fn read(path: &Path) -> Result<Option<Value>, String> {
    match fs::read(path) {
        Ok(bytes) => {
            let data: Value = serde_json::from_slice(&bytes)
                .map_err(|e| format!("收藏文件无法读取：{e}"))?;
            if data["version"].as_u64() != Some(1)
                || ROOTS.iter().any(|key| !data["roots"][*key]["children"].is_array())
            {
                return Err("收藏文件格式不受支持".into());
            }
            Ok(Some(data))
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(format!("读取收藏失败：{e}")),
    }
}

fn folder(name: &str, id: i64, children: Vec<Value>) -> Value {
    json!({
        "name": name, "id": id.to_string(), "type": "folder",
        "guid": Uuid::new_v4().to_string(), "date_added": "0",
        "date_modified": "0", "children": children
    })
}

fn empty_bookmarks() -> Value {
    let mut document = json!({"version": 1, "roots": {}});
    for (index, (key, title, guid)) in [
        ("bookmark_bar", "Bookmarks bar", "0bc5d13f-2cba-5d74-951f-3f233fe6c908"),
        ("other", "Other bookmarks", "82b081ec-3dd3-529c-8475-ab6c344590dd"),
        ("synced", "Mobile bookmarks", "4cf2e351-0e85-532b-bb37-df045d8f8d0f"),
    ].into_iter().enumerate() {
        let mut root = folder(title, index as i64 + 1, vec![]);
        root["guid"] = json!(guid);
        document["roots"][key] = root;
    }
    document
}

fn children(node: &Value) -> impl Iterator<Item = &Value> {
    node["children"].as_array().into_iter().flatten()
}

fn scan(node: &Value, urls: &mut HashSet<String>, max_id: &mut i64) {
    if let Some(url) = node["url"].as_str() {
        urls.insert(url.into());
    }
    if let Some(id) = node["id"].as_str().and_then(|id| id.parse().ok()) {
        *max_id = (*max_id).max(id);
    }
    for child in children(node) {
        scan(child, urls, max_id);
    }
}

fn copy_node(node: &Value, urls: &mut HashSet<String>, id: &mut i64, count: &mut usize) -> Option<Value> {
    let name = node["name"].as_str().unwrap_or_default();
    match node["type"].as_str()? {
        "url" => {
            let url = node["url"].as_str()?;
            if !urls.insert(url.into()) {
                return None;
            }
            *id += 1;
            *count += 1;
            Some(json!({
                "url": url, "name": name, "type": "url", "id": id.to_string(),
                "guid": Uuid::new_v4().to_string(),
                "date_added": node["date_added"].as_str().unwrap_or("0")
            }))
        }
        "folder" => {
            let copied: Vec<_> = children(node)
                .filter_map(|child| copy_node(child, urls, id, count))
                .collect();
            if copied.is_empty() {
                return None;
            }
            *id += 1;
            Some(folder(name, *id, copied))
        }
        _ => None,
    }
}

fn checksum(node: &Value, md5: &mut md5::Context, sha: &mut Sha256) {
    let title: Vec<_> = node["name"].as_str().unwrap_or_default()
        .encode_utf16().flat_map(u16::to_le_bytes).collect();
    for bytes in [
        node["id"].as_str().unwrap_or_default().as_bytes(),
        &title,
        node["type"].as_str().unwrap_or_default().as_bytes(),
        node["url"].as_str().unwrap_or_default().as_bytes(),
    ] {
        md5.consume(bytes);
        sha.update(bytes);
    }
    for child in children(node) {
        checksum(child, md5, sha);
    }
}

pub fn copy(source: &BrowserProfile, target: &BrowserProfile) -> Result<usize, String> {
    static COPY_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());
    let _guard = COPY_LOCK.lock().map_err(|e| e.to_string())?;
    if source.browser == target.browser && source.id == target.id {
        return Err("请选择另一个浏览器配置".into());
    }
    copy_files(source, target, || {
        if process::browser_is_running(&target.browser) {
            Err(format!("请先完全退出 {}（包括后台进程），再复制收藏", target.browser.display_name()))
        } else {
            Ok(())
        }
    })
}

fn copy_files(
    source: &BrowserProfile,
    target: &BrowserProfile,
    check_target: impl Fn() -> Result<(), String>,
) -> Result<usize, String> {
    let source_dir = Path::new(&source.path);
    let target_dir = Path::new(&target.path);
    check_target()?;
    let path = target_dir.join("Bookmarks");
    let original = read(&path)?;
    let mut destination = original.clone().unwrap_or_else(empty_bookmarks);
    let mut urls = HashSet::new();
    let mut id = 0;
    for node in destination["roots"].as_object().into_iter().flat_map(|roots| roots.values()) {
        scan(node, &mut urls, &mut id);
    }
    if id > i64::MAX / 2 {
        return Err("目标收藏编号超出支持范围".into());
    }
    if let Some(account) = read(&target_dir.join("AccountBookmarks"))? {
        let mut account_id = 0;
        for key in ROOTS {
            scan(&account["roots"][key], &mut urls, &mut account_id);
        }
    }

    let mut count = 0;
    let mut copied = Vec::new();
    for file in ["Bookmarks", "AccountBookmarks"] {
        if let Some(bookmarks) = read(&source_dir.join(file))? {
            for key in ROOTS {
                if let Some(node) = copy_node(&bookmarks["roots"][key], &mut urls, &mut id, &mut count) {
                    copied.push(node);
                }
            }
        }
    }
    if copied.is_empty() {
        return Ok(0);
    }
    destination["roots"]["other"]["children"].as_array_mut()
        .ok_or("目标收藏没有「其他收藏」文件夹")?
        .push(folder(&format!("从 {} · {} 复制", source.browser.display_name(), source.name), id + 1, copied));

    let mut md5 = md5::Context::new();
    let mut sha = Sha256::new();
    for key in ROOTS {
        checksum(&destination["roots"][key], &mut md5, &mut sha);
    }
    destination["checksum"] = json!(format!("{:x}", md5.finalize()));
    destination["checksum_sha256"] = json!(format!("{:x}", sha.finalize()));

    let file_error = |e: std::io::Error| format!("保存收藏失败：{e}");
    let mut temp = NamedTempFile::new_in(target_dir).map_err(file_error)?;
    serde_json::to_writer_pretty(temp.as_file_mut(), &destination).map_err(|e| e.to_string())?;
    temp.flush().map_err(file_error)?;
    temp.as_file().sync_all().map_err(file_error)?;
    check_target()?;
    if read(&path)? != original {
        return Err("目标收藏已在复制期间改变，请重试".into());
    }
    if original.is_some() {
        fs::copy(&path, target_dir.join(format!("Bookmarks.mprofile-{}.bak", Uuid::new_v4())))
            .map_err(file_error)?;
    }
    temp.persist(path).map_err(|e| file_error(e.error))?;
    Ok(count)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::browser::BrowserType;

    #[test]
    fn copies_bookmarks_without_overwriting_or_duplicating() {
        let source_dir = tempfile::tempdir().unwrap();
        let target_dir = tempfile::tempdir().unwrap();
        let profile = |path: &Path, browser| BrowserProfile {
            id: "Default".into(), name: "测试店铺".into(), browser,
            user_email: None, avatar_icon: None, path: path.to_string_lossy().into_owned(),
        };
        let source = profile(source_dir.path(), BrowserType::Chrome);
        let target = profile(target_dir.path(), BrowserType::Edge);
        let bookmark = |name, url| json!({"type":"url","name":name,"url":url,"id":"10"});
        let mut original = empty_bookmarks();
        original["roots"]["bookmark_bar"]["children"] = json!([
            folder("文件夹", 20, vec![
                bookmark("现有收藏", "https://example.com/"),
                bookmark("新收藏", "https://example.org/")
            ])
        ]);
        let source_path = source_dir.path().join("Bookmarks");
        fs::write(&source_path, original.to_string()).unwrap();

        let mut existing = empty_bookmarks();
        existing["roots"]["bookmark_bar"]["children"] = json!([bookmark("现有收藏", "https://example.com/")]);
        let target_path = target_dir.path().join("Bookmarks");
        fs::write(&target_path, existing.to_string()).unwrap();
        assert_eq!(copy_files(&source, &target, || Ok(())).unwrap(), 1);
        assert_eq!(copy_files(&source, &target, || Ok(())).unwrap(), 0);

        let result = read(&target_path).unwrap().unwrap();
        assert_eq!(result["roots"]["bookmark_bar"], existing["roots"]["bookmark_bar"]);
        let copied = &result["roots"]["other"]["children"][0]["children"][0]["children"][0];
        assert_eq!(copied["name"], "文件夹");
        assert_eq!(copied["children"][0]["url"], "https://example.org/");
        assert_eq!(copied["children"].as_array().unwrap().len(), 1);
        assert_eq!(read(&source_path).unwrap().unwrap(), original);
        let backups: Vec<_> = fs::read_dir(target_dir.path()).unwrap().flatten()
            .filter(|file| file.file_name().to_string_lossy().ends_with(".bak")).collect();
        assert_eq!(backups.len(), 1);
        assert_eq!(read(&backups[0].path()).unwrap().unwrap(), existing);
    }
}

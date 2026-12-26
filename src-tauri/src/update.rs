// Updates are restricted to the published mprofile GitHub repository and checked
// against GitHub's immutable asset name, size and SHA-256 digest before execution.
use reqwest::Client;
use semver::Version;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::io::Write;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager};

const RELEASE_API: &str = "https://api.github.com/repos/PEIT98/mprofile/releases/latest";
const MAX_INSTALLER_BYTES: u64 = 256 * 1024 * 1024;
static INSTALLING: AtomicBool = AtomicBool::new(false);

#[derive(Deserialize)]
struct Release {
    tag_name: String,
    draft: bool,
    prerelease: bool,
    body: Option<String>,
    assets: Vec<ReleaseAsset>,
}
#[derive(Deserialize)]
struct ReleaseAsset {
    name: String,
    browser_download_url: String,
    size: u64,
    digest: Option<String>,
}
#[derive(Clone, Serialize, Debug)]
pub struct UpdateInfo {
    version: String,
    notes: String,
    size: u64,
    url: String,
}
struct VerifiedRelease {
    info: UpdateInfo,
    digest: String,
    file_name: String,
}
#[derive(Clone, Serialize)]
struct DownloadProgress {
    downloaded: u64,
    total: u64,
}

fn client() -> Result<Client, String> {
    Client::builder()
        .user_agent("mprofile-windows-updater")
        .https_only(true)
        .connect_timeout(Duration::from_secs(15))
        .timeout(Duration::from_secs(300))
        .redirect(reqwest::redirect::Policy::custom(|attempt| {
            let host = attempt.url().host_str().unwrap_or("");
            if attempt.previous().len() >= 5 || attempt.url().scheme() != "https"
                || !matches!(host, "github.com" | "api.github.com" | "release-assets.githubusercontent.com"
                    | "objects.githubusercontent.com" | "github-releases.githubusercontent.com")
            {
                attempt.error("unexpected update redirect")
            } else {
                attempt.follow()
            }
        }))
        .build()
        .map_err(|e| format!("无法初始化更新连接：{e}"))
}

fn select_release(current: &Version, release: Release) -> Result<Option<VerifiedRelease>, String> {
    if release.draft || release.prerelease {
        return Ok(None);
    }
    let version_text = release.tag_name.strip_prefix('v').and_then(|s| s.strip_suffix("-zh"))
        .ok_or("更新版本标签格式不正确。")?;
    let version = Version::parse(version_text).map_err(|_| "更新版本号无效。")?;
    if !version.pre.is_empty() || !version.build.is_empty() || version <= *current {
        return Ok(None);
    }
    let name = format!("mprofile_{version}_x64-setup.exe");
    let url = format!("https://github.com/PEIT98/mprofile/releases/download/{}/{name}", release.tag_name);
    let asset = release.assets.into_iter().find(|a| a.name == name && a.browser_download_url == url)
        .ok_or("新版尚未提供正确的 Windows x64 安装包。")?;
    if asset.size == 0 || asset.size > MAX_INSTALLER_BYTES {
        return Err("安装包大小无效。".into());
    }
    let digest = asset.digest.as_deref().and_then(|d| d.strip_prefix("sha256:"))
        .filter(|d| d.len() == 64 && d.bytes().all(|b| b.is_ascii_hexdigit()))
        .ok_or("GitHub 未提供安装包 SHA-256 校验信息，已阻止自动安装。")?
        .to_ascii_lowercase();
    Ok(Some(VerifiedRelease {
        info: UpdateInfo { version: version.to_string(), notes: release.body.unwrap_or_default().chars().take(2000).collect(), size: asset.size, url },
        digest, file_name: name,
    }))
}

async fn latest(client: &Client, current: &Version) -> Result<Option<VerifiedRelease>, String> {
    let response = client.get(RELEASE_API)
        .header("Accept", "application/vnd.github+json")
        .header("X-GitHub-Api-Version", "2022-11-28")
        .send().await.map_err(|e| format!("无法连接 GitHub 检查更新：{e}"))?;
    if !response.status().is_success() {
        return Err(format!("GitHub 检查更新失败：HTTP {}", response.status()));
    }
    let release: Release = response.json().await.map_err(|e| format!("无法读取发布信息：{e}"))?;
    select_release(current, release)
}

#[tauri::command]
pub async fn check_update(app: AppHandle) -> Result<Option<UpdateInfo>, String> {
    let client = client()?;
    Ok(latest(&client, &app.package_info().version).await?.map(|v| v.info))
}

struct InstallGuard;
impl Drop for InstallGuard {
    fn drop(&mut self) { INSTALLING.store(false, Ordering::Release); }
}

#[tauri::command]
pub async fn install_update(app: AppHandle, version: String) -> Result<(), String> {
    if !cfg!(all(target_os = "windows", target_arch = "x86_64")) {
        return Err("目前仅支持 Windows x64 版本自动更新。".into());
    }
    if INSTALLING.compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire).is_err() {
        return Err("已有更新正在下载。".into());
    }
    let _guard = InstallGuard;
    let client = client()?;
    let release = latest(&client, &app.package_info().version).await?
        .ok_or("没有可安装的更新。")?;
    if release.info.version != version {
        return Err("发布版本已变化，请重新检查更新。".into());
    }
    let root = app.path().app_cache_dir().map_err(|e| e.to_string())?.join("updates");
    std::fs::create_dir_all(&root).map_err(|e| format!("无法创建更新目录：{e}"))?;
    // Clean only our own stale temporary staging directories.
    if let Ok(entries) = std::fs::read_dir(&root) {
        for entry in entries.flatten() {
            if !entry.file_name().to_string_lossy().starts_with("release-") { continue; }
            if let Ok(meta) = entry.metadata() {
                if meta.is_dir() && meta.modified().ok().and_then(|t| t.elapsed().ok())
                    .is_some_and(|age| age > Duration::from_secs(86400)) {
                    let _ = std::fs::remove_dir_all(entry.path());
                }
            }
        }
    }
    let directory = tempfile::Builder::new().prefix("release-").tempdir_in(&root)
        .map_err(|e| format!("无法创建临时更新目录：{e}"))?;
    let path = directory.path().join(&release.file_name);
    let mut file = std::fs::OpenOptions::new().write(true).create_new(true).open(&path)
        .map_err(|e| format!("无法写入更新文件：{e}"))?;
    let mut response = client.get(&release.info.url).send().await
        .map_err(|e| format!("下载失败：{e}"))?
        .error_for_status().map_err(|e| format!("下载失败：{e}"))?;
    if let Some(size) = response.content_length() {
        if size != release.info.size { return Err("下载大小与发布信息不一致。".into()); }
    }
    let mut hasher = Sha256::new();
    let mut received = 0u64;
    let total = release.info.size;
    let _ = app.emit("update-progress", DownloadProgress { downloaded: 0, total });
    while let Some(chunk) = response.chunk().await.map_err(|e| format!("下载中断：{e}"))? {
        received = received.checked_add(chunk.len() as u64).ok_or("下载大小溢出")?;
        if received > total { return Err("下载文件超过预期大小。".into()); }
        file.write_all(&chunk).map_err(|e| format!("写入下载文件失败：{e}"))?;
        hasher.update(&chunk);
        let _ = app.emit("update-progress", DownloadProgress { downloaded: received, total });
    }
    file.sync_all().map_err(|e| format!("保存安装包失败：{e}"))?;
    drop(file);
    if received != total || format!("{:x}", hasher.finalize()) != release.digest {
        return Err("安装包完整性校验失败，未执行安装。".into());
    }
    std::process::Command::new(&path).args(["/P", "/UPDATE", "/R"])
        .spawn().map_err(|e| format!("无法启动安装程序：{e}"))?;
    // Keep the verified installer available while NSIS runs. Old staging
    // directories are cleaned on the next update.
    let _ = directory.keep();
    app.exit(0);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    fn release(version: &str) -> Release {
        let name = format!("mprofile_{version}_x64-setup.exe");
        Release {
            tag_name: format!("v{version}-zh"), draft: false, prerelease: false, body: Some("test".into()),
            assets: vec![ReleaseAsset { browser_download_url: format!("https://github.com/PEIT98/mprofile/releases/download/v{version}-zh/{name}"), name,
                size: 100, digest: Some(format!("sha256:{}", "a".repeat(64))) }],
        }
    }
    #[test]
    fn selects_only_newer_valid_release() {
        let current = Version::parse("0.1.26").unwrap();
        assert!(select_release(&current, release("0.1.25")).unwrap().is_none());
        assert!(select_release(&current, release("0.1.26")).unwrap().is_none());
        assert_eq!(select_release(&current, release("0.1.27")).unwrap().unwrap().info.version, "0.1.27");
    }
    #[test]
    fn live_public_release_digest_matches_download() {
        if std::env::var("MPROFILE_TEST_LIVE_UPDATE").as_deref() != Ok("1") { return; }
        tauri::async_runtime::block_on(async {
            let client = client().unwrap();
            let release = latest(&client, &Version::new(0, 0, 0)).await.unwrap().unwrap();
            let bytes = client.get(&release.info.url).send().await.unwrap()
                .error_for_status().unwrap().bytes().await.unwrap();
            assert_eq!(bytes.len() as u64, release.info.size);
            assert_eq!(format!("{:x}", Sha256::digest(&bytes)), release.digest);
        });
    }
    #[test]
    fn rejects_missing_digest_and_wrong_url() {
        let current = Version::parse("0.1.26").unwrap();
        let mut r = release("0.1.27");
        r.assets[0].digest = None;
        assert!(select_release(&current, r).is_err());
        let mut r = release("0.1.27");
        r.assets[0].browser_download_url = "https://example.com/installer.exe".into();
        assert!(select_release(&current, r).is_err());
    }
}

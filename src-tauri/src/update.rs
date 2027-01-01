// Only the official GitHub Release attachment and REST API supply metadata and the expected hash.
// The optional accelerator receives only the validated public installer URL.
use reqwest::Client;
use semver::Version;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::io::Write;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager};

const RELEASE_MANIFEST: &str = "https://github.com/PEIT98/mprofile/releases/latest/download/mprofile-update.json";
const RELEASE_API: &str = "https://api.github.com/repos/PEIT98/mprofile/releases/latest";
const MIRRORS: &[&str] = &[
    "gh-proxy.org", "ghfast.top", "ghproxy.net", "gh-proxy.com", "gh.acmsz.top", "git.yylx.win",
];
const HEAD_START: Duration = Duration::from_secs(5);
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
    source: &'static str,
    downloaded: u64,
    total: u64,
    failed: bool,
}

#[derive(Clone, Copy)]
enum Source { Github, Mirror(&'static str) }

impl Source {
    fn label(self) -> &'static str {
        match self { Self::Github => "GitHub", Self::Mirror(host) => host }
    }

    fn url(self, release: &VerifiedRelease) -> String {
        match self {
            Self::Github => release.info.url.clone(),
            Self::Mirror(host) => format!("https://{host}/{}", release.info.url),
        }
    }
}

fn manual_source(mode: &str) -> Result<Source, String> {
    if mode == "github" { return Ok(Source::Github); }
    MIRRORS.iter().copied().find(|host| *host == mode)
        .map(Source::Mirror).ok_or_else(|| "未知下载线路".to_string())
}

fn client() -> Result<Client, String> {
    Client::builder()
        .user_agent("mprofile-windows-updater")
        .https_only(true)
        .connect_timeout(Duration::from_secs(12))
        .read_timeout(Duration::from_secs(18))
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

async fn read_release(client: &Client, current: &Version, url: &'static str) -> Result<Option<VerifiedRelease>, String> {
    let mut request = client.get(url)
        .header("Cache-Control", "no-cache")
        .timeout(Duration::from_secs(12));
    let source = if url == RELEASE_API {
        request = request.header("Accept", "application/vnd.github+json")
            .header("X-GitHub-Api-Version", "2022-11-28");
        "GitHub API"
    } else {
        "GitHub 发布清单"
    };
    let response = request.send().await.map_err(|e| {
        if e.is_timeout() { format!("{source} 连接超时") } else { format!("{source} 连接失败") }
    })?;
    let status = response.status();
    if !status.is_success() {
        let limited = status.as_u16() == 429 || (status.as_u16() == 403 &&
            (response.headers().get("x-ratelimit-remaining").and_then(|v| v.to_str().ok()) == Some("0")
            || response.headers().contains_key("retry-after")));
        return Err(if limited { format!("{source} 请求受限（HTTP {status}）") }
            else { format!("{source} 返回 HTTP {status}") });
    }
    let release: Release = response.json().await.map_err(|_| format!("{source} 返回的版本信息无效"))?;
    select_release(current, release)
}

async fn latest(client: &Client, current: &Version) -> Result<Option<VerifiedRelease>, String> {
    // Prefer the public release attachment so a normal check consumes no REST quota.
    // Check and install both revalidate metadata, never using the installer mirrors for it.
    first_verified(
        read_release(client, current, RELEASE_MANIFEST),
        read_release(client, current, RELEASE_API),
        Duration::from_secs(3),
    ).await.map_err(|error| format!("两个官方更新来源均不可用（{error}）。请稍后重试，或点击下方「版本下载」手动更新。"))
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

fn matches_asset(release: &VerifiedRelease, received: u64, hasher: Sha256) -> bool {
    received == release.info.size && format!("{:x}", hasher.finalize()) == release.digest
}

// Keep the direct transfer alive while the accelerator catches up. A failed or
// corrupt response never wins the race. Dropping the other future cleans its file.
async fn first_verified<T, F, G>(direct: F, accelerated: G, delay: Duration) -> Result<T, String>
where
    F: std::future::Future<Output = Result<T, String>>,
    G: std::future::Future<Output = Result<T, String>>,
{
    let mut direct = Box::pin(direct);
    match tokio::time::timeout(delay, direct.as_mut()).await {
        Ok(Ok(file)) => Ok(file),
        Ok(Err(_)) => accelerated.await,
        Err(_) => {
            use futures_util::future::{select, Either};
            match select(direct, Box::pin(accelerated)).await {
                Either::Left((Ok(file), _)) | Either::Right((Ok(file), _)) => Ok(file),
                Either::Left((Err(_), remaining)) => remaining.await,
                Either::Right((Err(_), remaining)) => remaining.await,
            }
        }
    }
}

async fn download(
    client: &Client, release: &VerifiedRelease, directory: &std::path::Path,
    source: Source, app: Option<&AppHandle>,
) -> Result<tempfile::NamedTempFile, String> {
    let progress = |downloaded, failed| {
        if let Some(app) = app {
            let _ = app.emit("update-progress", DownloadProgress {
                source: source.label(), downloaded, total: release.info.size, failed,
            });
        }
    };
    progress(0, false);
    let result: Result<tempfile::NamedTempFile, String> = async {
        let mut file = tempfile::NamedTempFile::new_in(directory)
            .map_err(|e| format!("无法创建临时下载文件：{e}"))?;
        let mut response = client.get(source.url(release)).send().await
            .map_err(|_| "连接超时或不可用")?
            .error_for_status().map_err(|e| format!("下载失败：{}", e.without_url()))?;
        if let Some(size) = response.content_length() {
            if size != release.info.size { return Err("下载大小与发布信息不一致。".into()); }
        }
        let mut hasher = Sha256::new();
        let mut received = 0u64;
        let total = release.info.size;

        while let Some(chunk) = response.chunk().await.map_err(|e| format!("下载中断：{}", e.without_url()))? {
            received = received.checked_add(chunk.len() as u64).ok_or("下载大小溢出")?;
            if received > total { return Err("下载文件超过预期大小。".into()); }
            file.write_all(&chunk).map_err(|e| format!("写入下载文件失败：{e}"))?;
            hasher.update(&chunk);
            progress(received, false);
        }
        if !matches_asset(release, received, hasher) {
            return Err("安装包完整性校验失败，未执行安装。".into());
        }
        file.as_file().sync_all().map_err(|e| format!("保存安装包失败：{e}"))?;
        Ok(file)
    }.await;
    result.map_err(|error| {
        progress(0, true);
        format!("{} 下载失败：{error}", source.label())
    })
}

#[tauri::command]
pub async fn install_update(app: AppHandle, version: String, mode: String) -> Result<(), String> {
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
    let fetch = |source| download(&client, &release, directory.path(), source, Some(&app));
    let verified = if mode == "auto" {
        let alternatives = async {
            for &host in MIRRORS {
                let attempt = fetch(Source::Mirror(host));
                match tokio::time::timeout(Duration::from_secs(16), attempt).await {
                    Ok(Ok(file)) => return Ok(file),
                    Ok(Err(_)) => continue,
                    Err(_) => {
                        let _ = app.emit("update-progress", DownloadProgress {
                            source: host, downloaded: 0, total: release.info.size, failed: true,
                        });
                    }
                }
            }
            Err("加速线路均未能下载并校验安装包，请稍后重试。".to_string())
        };
        first_verified(fetch(Source::Github), alternatives, HEAD_START).await?
    } else {
        fetch(manual_source(&mode)?).await?
    };
    verified.persist_noclobber(&path).map_err(|e| format!("保存安装包失败：{e}"))?;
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
    fn metadata_fallback_preserves_validation() {
        tauri::async_runtime::block_on(async {
            let current = Version::new(0, 1, 65);
            let valid = || async { select_release(&current, release("0.1.67")) };
            let blocked = || async { Err("HTTP 403".to_string()) };
            let delay = Duration::from_millis(1);
            let result = first_verified(blocked(), valid(), delay).await.unwrap().unwrap();
            assert_eq!(result.info.version, "0.1.67");
            let slow = async {
                tokio::time::sleep(Duration::from_millis(15)).await;
                valid().await
            };
            assert!(first_verified(slow, blocked(), delay).await.unwrap().is_some());
            let mut invalid = release("0.1.67");
            invalid.assets[0].digest = None;
            assert!(first_verified(async { select_release(&current, invalid) }, blocked(), delay).await.is_err());
        });
    }

    #[test]
    fn live_published_manifest_matches_installer() {
        let Ok(expected) = std::env::var("MPROFILE_PUBLISHED_DIGEST") else { return; };
        tauri::async_runtime::block_on(async {
            let client = client().unwrap();
            let release = read_release(&client, &Version::new(0, 0, 0), RELEASE_MANIFEST)
                .await.unwrap().unwrap();
            assert_eq!(release.info.version, env!("CARGO_PKG_VERSION"));
            assert_eq!(format!("sha256:{}", release.digest), expected);
            assert_eq!(release.info.size.to_string(), std::env::var("MPROFILE_PUBLISHED_SIZE").unwrap());
        });
    }

    #[test]
    fn live_public_release_digest_matches_download() {
        if std::env::var("MPROFILE_TEST_LIVE_UPDATE").as_deref() != Ok("1") { return; }
        tauri::async_runtime::block_on(async {
            let client = client().unwrap();
            let release = latest(&client, &Version::new(0, 0, 0)).await.unwrap().unwrap();
            let dir = tempfile::tempdir().unwrap();
            let file = download(&client, &release, dir.path(), Source::Github, None).await.unwrap();
            assert_eq!(file.as_file().metadata().unwrap().len(), release.info.size);
        });
    }
    #[test]
    fn downloads_share_the_official_digest() {
        let mut build = select_release(&Version::new(0, 0, 0), release("0.1.27")).unwrap().unwrap();
        assert_eq!(Source::Github.url(&build), build.info.url);
        assert!(manual_source("https://example.com").is_err());
        for &host in MIRRORS {
            assert_eq!(manual_source(host).unwrap().url(&build), format!("https://{host}/{}", build.info.url));
        }
        build.info.size = 4;
        build.digest = format!("{:x}", Sha256::digest(b"test"));
        assert!(matches_asset(&build, 4, Sha256::new().chain_update(b"test")));
        assert!(!matches_asset(&build, 4, Sha256::new().chain_update(b"html")));
        assert!(!matches_asset(&build, 3, Sha256::new().chain_update(b"test")));
    }

    #[test]
    fn switches_only_to_a_verified_download() {
        async fn fake(ms: u64, result: Result<u8, String>) -> Result<u8, String> {
            tokio::time::sleep(Duration::from_millis(ms)).await;
            result
        }
        tauri::async_runtime::block_on(async {
            let delay = Duration::from_millis(5);
            assert_eq!(first_verified(fake(0, Ok(1)), fake(0, Ok(2)), HEAD_START).await, Ok(1));
            assert_eq!(first_verified(fake(0, Err("offline".into())), fake(0, Ok(2)), HEAD_START).await, Ok(2));
            assert_eq!(first_verified(fake(500, Ok(1)), fake(0, Ok(2)), delay).await, Ok(2));
            assert_eq!(first_verified(fake(50, Ok(1)), fake(0, Err("invalid".into())), delay).await, Ok(1));
            assert!(first_verified(fake(0, Err("x".into())), fake(0, Err("y".into())), delay).await.is_err());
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

// Tauri commands - IPC between frontend and backend

use crate::browser::{detect_all_profiles, BrowserProfile, BrowserType};
use crate::launcher;
use crate::process;
use serde::Serialize;
use std::fs;
use std::io::{ErrorKind, Write};
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Manager, WebviewWindow};

/// Run the login probe inside the lazily-created Dianxiaomi webview.
/// The browser session's cookies are used by fetch and never leave the webview.
#[tauri::command]
pub fn check_dianxiaomi_login(app: AppHandle, window_label: String) -> Result<(), String> {
    let window: WebviewWindow = app
        .get_webview_window(&window_label)
        .ok_or_else(|| "店小秘子环境尚未打开".to_string())?;
    let script = r#"(async()=>{
      const result = { windowLabel: %LABEL%, loggedIn: false, error: null };
      try {
        const response = await fetch('/api/userIn.json', { credentials: 'include', cache: 'no-store' });
        const data = await response.json();
        const text = JSON.stringify(data || {}).toLowerCase();
        result.loggedIn = response.ok && !/(login|未登录|请先登录|unauth|not.?login)/.test(text)
          && !((data && data.success === false) || (data && data.code === 401));
      } catch (error) {
        result.error = String(error);
      }
      if (window.__TAURI__?.event?.emit) {
        await window.__TAURI__.event.emit('mprofile-dianxiaomi-login', result);
      }
    })();"#
        .replace("%LABEL%", &serde_json::to_string(&window_label).unwrap_or_else(|_| "\"\"".into()));
    window.eval(&script).map_err(|error| error.to_string())
}

/// Parse browser string to BrowserType
fn parse_browser_type(browser: &str) -> Result<BrowserType, String> {
    match browser.to_lowercase().as_str() {
        "chrome" => Ok(BrowserType::Chrome),
        "edge" => Ok(BrowserType::Edge),
        _ => Err(format!("Unknown browser: {}", browser)),
    }
}

/// Get current Unix timestamp as f64
fn current_timestamp() -> f64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs_f64()
}

/// Find a profile by browser type and ID
fn find_profile(browser: &BrowserType, profile_id: &str) -> Result<BrowserProfile, String> {
    detect_all_profiles()
        .into_iter()
        .find(|p| &p.browser == browser && p.id == profile_id)
        .ok_or_else(|| format!("Profile not found: {}", profile_id))
}

/// Profile with running status
#[derive(Serialize)]
pub struct ProfileWithStatus {
    #[serde(flatten)]
    pub profile: BrowserProfile,
    pub running_status: process::RunningStatus,
}

/// Result for bulk export operation
#[derive(Serialize)]
pub struct BulkExportResult {
    pub success_count: u32,
    pub failed_count: u32,
    pub exported_path: String,
}

/// Result for bulk import operation
#[derive(Serialize)]
pub struct BulkImportResult {
    pub success_count: u32,
    pub failed_count: u32,
    pub imported_profiles: Vec<String>,
}

/// Result for bulk create operation
#[derive(Serialize)]
pub struct BulkCreateResult {
    pub success_count: u32,
    pub failed_count: u32,
    pub created_profiles: Vec<String>,
}

/// Get all detected browser profiles
#[tauri::command]
pub fn get_profiles() -> Vec<BrowserProfile> {
    detect_all_profiles()
}

/// Get all profiles with their running status
#[tauri::command]
pub async fn get_profiles_with_status() -> Result<Vec<ProfileWithStatus>, String> {
    tauri::async_runtime::spawn_blocking(|| {
        let profiles = detect_all_profiles();
        let statuses = process::get_running_statuses(&profiles);
        profiles.into_iter().zip(statuses)
            .map(|(profile, running_status)| ProfileWithStatus { profile, running_status })
            .collect()
    }).await.map_err(|error| error.to_string())
}

#[tauri::command]
pub fn open_or_focus_profile(browser: String, profile_id: String) -> Result<process::OpenAction, String> {
    let browser = parse_browser_type(&browser)?;
    let profiles = detect_all_profiles();
    let profile = profiles.iter().find(|p| p.browser == browser && p.id == profile_id)
        .ok_or("找不到此浏览器配置")?;
    let action = process::open_or_choose(&profiles, profile)?;
    if matches!(action, process::OpenAction::Launch) {
        launcher::launch_profile(profile)?;
    }
    Ok(action)
}

#[tauri::command]
pub fn focus_profile_window(browser: String, profile_id: String, window_id: String, allow_unconfirmed: bool) -> Result<(), String> {
    let browser = parse_browser_type(&browser)?;
    let profiles = detect_all_profiles();
    let profile = profiles.iter().find(|p| p.browser == browser && p.id == profile_id)
        .ok_or("找不到此浏览器配置")?;
    process::focus_selected(&profiles, profile, &window_id, allow_unconfirmed)
}

/// Launch a browser profile
#[tauri::command]
pub fn launch_profile(browser: String, profile_id: String) -> Result<(), String> {
    let browser_type = parse_browser_type(&browser)?;
    let profile = find_profile(&browser_type, &profile_id)?;
    launcher::launch_profile(&profile)
}

/// Launch a browser profile in incognito mode
#[tauri::command]
pub fn launch_profile_incognito(browser: String, profile_id: String) -> Result<(), String> {
    let browser_type = parse_browser_type(&browser)?;
    let profile = find_profile(&browser_type, &profile_id)?;
    launcher::launch_profile_incognito(&profile)
}

/// Create a shortcut for the specified browser profile.
#[tauri::command]
pub async fn create_profile_shortcut(
    browser: String,
    profile_id: String,
    for_taskbar: bool,
) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let browser_type = parse_browser_type(&browser)?;
        let profile = find_profile(&browser_type, &profile_id)?;
        launcher::create_profile_shortcut(&profile, for_taskbar)
    })
    .await
    .map_err(|error| error.to_string())?
}

/// Export a profile to a destination folder
#[tauri::command]
pub fn export_profile(
    browser: String,
    profile_id: String,
    destination: String,
) -> Result<String, String> {
    let browser_type = parse_browser_type(&browser)?;
    let profile = find_profile(&browser_type, &profile_id)?;

    let source_path = PathBuf::from(&profile.path);
    if !source_path.exists() {
        return Err(format!("Profile path does not exist: {}", profile.path));
    }

    let dest_path = PathBuf::from(&destination);
    let export_name = format!("{}-{}", browser, profile_id.replace(' ', "_"));
    let export_path = dest_path.join(&export_name);

    // Create destination directory
    fs::create_dir_all(&export_path)
        .map_err(|e| format!("Failed to create destination folder: {}", e))?;

    // Copy profile folder recursively
    copy_dir_recursive(&source_path, &export_path)
        .map_err(|e| format!("Failed to copy profile: {}", e))?;

    // Save profile metadata for import (info_cache entry from Local State)
    if let Some(meta) = get_profile_info_cache_entry(&browser_type, &profile_id) {
        let meta_path = export_path.join("mprofile-meta.json");
        let _ = fs::write(&meta_path, serde_json::to_string_pretty(&meta).unwrap_or_default());
    }

    Ok(export_path.to_string_lossy().to_string())
}

/// Get info_cache entry for a profile from Local State
fn get_profile_info_cache_entry(browser: &BrowserType, profile_id: &str) -> Option<serde_json::Value> {
    let user_data_dir = get_browser_user_data_dir(browser)?;
    let local_state_path = user_data_dir.join("Local State");

    let content = fs::read_to_string(&local_state_path).ok()?;
    let json: serde_json::Value = serde_json::from_str(&content).ok()?;

    json.get("profile")
        .and_then(|p| p.get("info_cache"))
        .and_then(|c| c.get(profile_id))
        .cloned()
}

/// Helper: recursively copy a directory (skip locked/problematic files)
fn copy_dir_recursive(src: &Path, dst: &Path) -> std::io::Result<()> {
    if !dst.exists() {
        fs::create_dir_all(dst)?;
    }

    for entry in fs::read_dir(src)? {
        let entry = entry?;
        let src_path = entry.path();
        let dst_path = dst.join(entry.file_name());

        if src_path.is_dir() {
            // Skip problematic directories
            let dir_name = entry.file_name().to_string_lossy().to_lowercase();
            if dir_name == "cache" || dir_name == "code cache" || dir_name == "gpucache" {
                continue;
            }
            // Ignore errors in subdirectories (some may be locked)
            let _ = copy_dir_recursive(&src_path, &dst_path);
        } else {
            // Skip lock files and problematic files
            let file_name = entry.file_name().to_string_lossy().to_lowercase();
            if file_name.contains("lockfile")
                || file_name.contains("lock")
                || file_name == "singletoncookie"
                || file_name == "singletonlock"
                || file_name == "singletonsocket"
            {
                continue;
            }
            // Ignore copy errors (file may be locked by browser)
            let _ = fs::copy(&src_path, &dst_path);
        }
    }
    Ok(())
}

/// Import a profile from a source folder
#[tauri::command]
pub fn import_profile(
    browser: String,
    source: String,
    new_name: Option<String>,
) -> Result<String, String> {
    let browser_type = parse_browser_type(&browser)?;

    let mut source_path = PathBuf::from(&source);
    if !source_path.exists() {
        return Err(format!("Source folder does not exist: {}", source));
    }
    if !source_path.is_dir() {
        return Err("Source must be a directory".to_string());
    }

    // Smart detection: if source doesn't have Preferences but has a single subfolder with Preferences,
    // use that subfolder instead (common case when user selects export parent folder)
    let prefs_file = source_path.join("Preferences");
    if !prefs_file.exists() {
        // Look for subfolder with Preferences
        if let Ok(entries) = fs::read_dir(&source_path) {
            let subdirs: Vec<_> = entries
                .flatten()
                .filter(|e| e.path().is_dir() && e.path().join("Preferences").exists())
                .collect();

            if subdirs.len() == 1 {
                // Found exactly one valid profile subfolder, use it
                source_path = subdirs[0].path();
            } else if subdirs.is_empty() {
                return Err("Source folder does not contain a valid browser profile (no Preferences file found)".to_string());
            } else {
                return Err(format!(
                    "Source folder contains multiple profiles ({}). Please select a specific profile folder.",
                    subdirs.len()
                ));
            }
        }
    }

    // Read metadata file if exists (exported by mprofile)
    let meta_path = source_path.join("mprofile-meta.json");
    let metadata: Option<serde_json::Value> = fs::read_to_string(&meta_path)
        .ok()
        .and_then(|content| serde_json::from_str(&content).ok());

    // Get browser user data directory
    let user_data_dir = get_browser_user_data_dir(&browser_type)
        .ok_or_else(|| "Could not find browser user data directory".to_string())?;

    // Ensure user data directory exists
    if !user_data_dir.exists() {
        return Err(format!(
            "Browser user data directory does not exist: {}. Is {:?} installed?",
            user_data_dir.display(),
            browser_type
        ));
    }

    // Generate profile name
    let profile_name = new_name.unwrap_or_else(|| {
        format!("Imported_{}", chrono_timestamp())
    });

    let dest_path = user_data_dir.join(&profile_name);
    if dest_path.exists() {
        return Err(format!("Profile '{}' already exists", profile_name));
    }

    // Create destination directory first
    fs::create_dir_all(&dest_path)
        .map_err(|e| format!("Failed to create profile directory: {}", e))?;

    // Copy source to destination
    copy_dir_recursive(&source_path, &dest_path)
        .map_err(|e| format!("Failed to import profile: {}", e))?;

    // Register profile in Local State so it appears in browser's profile picker
    add_profile_to_local_state(&browser_type, &profile_name, metadata)?;

    Ok(profile_name)
}

/// Add a profile entry to the browser's Local State file
fn add_profile_to_local_state(
    browser: &BrowserType,
    profile_id: &str,
    metadata: Option<serde_json::Value>,
) -> Result<(), String> {
    let user_data_dir = get_browser_user_data_dir(browser)
        .ok_or("Could not find browser user data directory")?;

    register_profile_in_local_state(&user_data_dir, profile_id, metadata, false)
}

fn register_profile_in_local_state(
    user_data_dir: &Path,
    profile_id: &str,
    metadata: Option<serde_json::Value>,
    preserve_existing: bool,
) -> Result<(), String> {
    let local_state_path = user_data_dir.join("Local State");

    // Read current Local State or create minimal structure. Never overwrite a file that
    // could not be read or parsed.
    let original = match fs::read(&local_state_path) {
        Ok(bytes) => Some(bytes),
        Err(e) if e.kind() == ErrorKind::NotFound => None,
        Err(e) => return Err(format!("Failed to read Local State: {}", e)),
    };
    let mut json: serde_json::Value = match &original {
        Some(bytes) => serde_json::from_slice(bytes)
            .map_err(|e| format!("Failed to parse Local State: {}", e))?,
        None => serde_json::json!({
            "profile": {
                "info_cache": {},
                "profiles_order": []
            }
        }),
    };
    if !json.is_object() {
        return Err("Local State is not a JSON object".to_string());
    }

    // Ensure profile section exists
    if json.get("profile").is_none() {
        json["profile"] = serde_json::json!({
            "info_cache": {},
            "profiles_order": []
        });
    }

    let profile_obj = json.get_mut("profile").ok_or("Missing profile section")?;
    if !profile_obj.is_object() {
        return Err("Local State profile section is not an object".to_string());
    }

    // Ensure info_cache exists and preserve any profile concurrently registered by the browser.
    if profile_obj.get("info_cache").is_none() {
        profile_obj["info_cache"] = serde_json::json!({});
    }
    let cache = profile_obj["info_cache"].as_object().ok_or("Invalid profile info_cache")?;
    if preserve_existing && cache.keys().any(|id| id.eq_ignore_ascii_case(profile_id)) {
        return Ok(());
    }

    // Build info_cache entry - use metadata if available, else create minimal entry
    let now = current_timestamp();
    let info_entry = if let Some(mut meta) = metadata {
        if !meta.is_object() {
            return Err("Profile metadata is not an object".to_string());
        }
        meta["active_time"] = serde_json::json!(now);
        meta
    } else {
        // Create minimal entry - try to extract name from Preferences
        let profile_path = user_data_dir.join(profile_id);
        let display_name = extract_profile_name_from_prefs(&profile_path)
            .unwrap_or_else(|| profile_id.to_string());

        serde_json::json!({
            "active_time": now,
            "avatar_icon": "chrome://theme/IDR_PROFILE_AVATAR_0",
            "background_apps": false,
            "force_signin_profile_locked": false,
            "gaia_id": "",
            "gaia_name": "",
            "is_consented_primary_account": false,
            "is_ephemeral": false,
            "is_using_default_avatar": true,
            "is_using_default_name": false,
            "metrics_bucket_index": 1,
            "name": display_name,
            "shortcut_name": "",
            "user_name": ""
        })
    };

    // Add to info_cache
    profile_obj["info_cache"][profile_id] = info_entry;

    // Add to profiles_order if not present
    if let Some(profiles_order) = profile_obj.get_mut("profiles_order") {
        if let Some(order_arr) = profiles_order.as_array_mut() {
            if !order_arr.iter().any(|v| v.as_str() == Some(profile_id)) {
                order_arr.push(serde_json::json!(profile_id));
            }
        }
    } else {
        profile_obj["profiles_order"] = serde_json::json!([profile_id]);
    }

    // Write a complete file first, leaving the existing Local State intact on failure.
    let updated_content = serde_json::to_vec(&json)
        .map_err(|e| format!("Failed to serialize Local State: {}", e))?;
    let temp_path = user_data_dir.join(format!(
        ".mprofile-local-state-{}-{}.tmp", std::process::id(),
        SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_nanos()
    ));
    let mut file = fs::OpenOptions::new().write(true).create_new(true).open(&temp_path)
        .map_err(|e| format!("Failed to stage Local State: {}", e))?;
    let result = (|| -> Result<(), String> {
        file.write_all(&updated_content).and_then(|_| file.sync_all())
            .map_err(|e| format!("Failed to stage Local State: {}", e))?;
        drop(file);
        let current = match fs::read(&local_state_path) {
            Ok(bytes) => Some(bytes),
            Err(e) if e.kind() == ErrorKind::NotFound => None,
            Err(e) => return Err(format!("Failed to recheck Local State: {}", e)),
        };
        if current != original {
            return Err("Local State changed during registration".to_string());
        }
        fs::rename(&temp_path, &local_state_path)
            .map_err(|e| format!("Failed to replace Local State: {}", e))?;
        Ok(())
    })();
    if result.is_err() {
        let _ = fs::remove_file(&temp_path);
    }
    result
}

/// Extract profile display name from Preferences file
fn extract_profile_name_from_prefs(profile_path: &Path) -> Option<String> {
    let prefs_path = profile_path.join("Preferences");
    let content = fs::read_to_string(&prefs_path).ok()?;
    let json: serde_json::Value = serde_json::from_str(&content).ok()?;

    json.get("profile")
        .and_then(|p| p.get("name"))
        .and_then(|n| n.as_str())
        .filter(|s| !s.is_empty())
        .map(String::from)
}

/// Get browser user data directory
fn get_browser_user_data_dir(browser: &BrowserType) -> Option<PathBuf> {
    let local_app_data = std::env::var("LOCALAPPDATA").ok()?;
    let base = PathBuf::from(local_app_data);

    match browser {
        BrowserType::Chrome => Some(base.join("Google/Chrome/User Data")),
        BrowserType::Edge => Some(base.join("Microsoft/Edge/User Data")),
    }
}

/// Simple timestamp for unique naming
fn chrono_timestamp() -> String {
    format!("{}", current_timestamp() as u64)
}

/// Export all profiles of a specific browser to a destination folder
#[tauri::command]
pub fn export_all_profiles(browser: String, destination: String) -> Result<BulkExportResult, String> {
    let browser_type = parse_browser_type(&browser)?;
    let profiles: Vec<_> = detect_all_profiles()
        .into_iter()
        .filter(|p| p.browser == browser_type)
        .collect();

    let dest_path = PathBuf::from(&destination);

    fs::create_dir_all(&dest_path)
        .map_err(|e| format!("Failed to create destination: {}", e))?;

    let mut success = 0u32;
    let mut failed = 0u32;

    for profile in profiles {
        let export_name = format!(
            "{}-{}",
            format!("{:?}", profile.browser).to_lowercase(),
            profile.id.replace(' ', "_")
        );
        let export_path = dest_path.join(&export_name);

        // Copy profile folder
        if copy_dir_recursive(&PathBuf::from(&profile.path), &export_path).is_err() {
            failed += 1;
            continue;
        }

        // Write mprofile-meta.json for each profile (like single export)
        if let Some(meta) = get_profile_info_cache_entry(&browser_type, &profile.id) {
            let meta_path = export_path.join("mprofile-meta.json");
            let _ = fs::write(&meta_path, serde_json::to_string_pretty(&meta).unwrap_or_default());
        }

        success += 1;
    }

    Ok(BulkExportResult {
        success_count: success,
        failed_count: failed,
        exported_path: destination,
    })
}

/// Validate a single Windows directory name; never treat a browser system folder as a profile.
fn is_valid_profile_name(name: &str) -> bool {
    if name.is_empty()
        || name.trim() != name
        || name.starts_with('.')
        || name.ends_with('.')
        || name.contains(['/', '\\', ':', '*', '?', '"', '<', '>', '|'])
        || name.chars().any(char::is_control)
    {
        return false;
    }
    let lower = name.to_ascii_lowercase();
    if matches!(lower.as_str(), "default" | "system profile" | "guest profile"
        | "crashpad" | "safe browsing" | "browsermetrics" | "shadercache"
        | "grshadercache" | "graphitedawncache" | "dawngraphitecache"
        | "dawnwebgpucache" | "component_crx_cache" | "extensions_crx_cache"
        | "optimizationguidepredictionmodels" | "local state")
    {
        return false;
    }
    let stem = lower.split('.').next().unwrap_or("").trim_end();
    !matches!(stem, "con" | "prn" | "aux" | "nul" | "conin$" | "conout$")
        && !((stem.starts_with("com") || stem.starts_with("lpt"))
            && matches!(stem.get(3..).unwrap_or(""), "1" | "2" | "3" | "4" | "5" | "6" | "7" | "8" | "9" | "¹" | "²" | "³"))
}

/// A directory created by older versions could be left empty if Local State could not be
/// updated (or the running browser rewrote it). Recover only genuinely empty directories.
fn create_profile_directory(user_data_dir: &Path, name: &str) -> Result<(), String> {
    if !is_valid_profile_name(name) {
        return Err("配置名称无效或为浏览器保留名称，请更换名称。".to_string());
    }

    // A cached profile is not a failed creation; never replace its metadata.
    if let Ok(content) = fs::read_to_string(user_data_dir.join("Local State")) {
        if let Ok(json) = serde_json::from_str::<serde_json::Value>(&content) {
            if let Some(cache) = json.pointer("/profile/info_cache").and_then(|v| v.as_object()) {
                if cache.keys().any(|id| id.eq_ignore_ascii_case(name)) {
                    return Err(format!("配置「{}」已经存在，请刷新列表后使用原配置。", name));
                }
            }
        }
    }

    fs::create_dir_all(user_data_dir)
        .map_err(|e| format!("无法创建浏览器数据目录：{}", e))?;
    let profile_path = user_data_dir.join(name);
    match fs::create_dir(&profile_path) {
        Ok(()) => {}
        Err(e) if e.kind() == ErrorKind::AlreadyExists => {
            let metadata = fs::symlink_metadata(&profile_path)
                .map_err(|e| format!("无法检查同名目录：{}", e))?;
            let mut ordinary_directory = metadata.is_dir() && !metadata.file_type().is_symlink();
            #[cfg(windows)]
            {
                use std::os::windows::fs::MetadataExt;
                // Junctions and other reparse points must never be reused.
                ordinary_directory &= metadata.file_attributes() & 0x400 == 0;
            }
            if !ordinary_directory {
                return Err(format!("「{}」已被文件或链接占用，请更换名称。", name));
            }
            let mut entries = fs::read_dir(&profile_path)
                .map_err(|e| format!("无法检查同名配置目录：{}", e))?;
            match entries.next() {
                None => {} // Safe recovery of an empty folder from an older attempt.
                Some(Ok(_)) => {
                    return Err(format!("配置「{}」的目录已存在且包含数据，未覆盖原数据。请刷新列表或更换名称。", name));
                }
                Some(Err(e)) => return Err(format!("无法检查同名配置目录：{}", e)),
            }
        }
        Err(e) => return Err(format!("无法创建配置目录：{}", e)),
    }

    // Give the new profile durable, minimal preferences before attempting Local State.
    // Chromium fills the remaining defaults on the first launch. The profile scan can
    // now find it even if the live browser overwrites or locks Local State.
    let preferences = serde_json::json!({
        "profile": {
            "name": name,
            "using_default_name": false
        }
    });
    let content = serde_json::to_vec(&preferences)
        .map_err(|e| format!("无法生成配置文件：{}", e))?;
    let prefs_path = profile_path.join("Preferences");
    let mut file = fs::OpenOptions::new().write(true).create_new(true).open(&prefs_path)
        .map_err(|e| format!("无法新建配置文件（未覆盖现有文件）：{}", e))?;
    if let Err(e) = file.write_all(&content).and_then(|_| file.sync_all()) {
        drop(file);
        // Only the file exclusively created by this attempt can be cleaned up.
        let _ = fs::remove_file(&prefs_path);
        return Err(format!("无法保存配置文件：{}", e));
    }
    Ok(())
}

/// Shared single/batch implementation. Registration is best effort; a profile that
/// already has Preferences is visible in mprofile and can be opened by directory.
fn create_profile_with_registration(user_data_dir: &Path, name: &str) -> Result<(), String> {
    create_profile_directory(user_data_dir, name)?;
    if let Err(error) = register_profile_in_local_state(user_data_dir, name, None, true) {
        log::warn!("新建配置 {} 已保存，浏览器配置列表将在首次打开时更新：{}", name, error);
    }
    Ok(())
}

/// Create a new empty profile
#[tauri::command]
pub fn create_profile(browser: String, name: String) -> Result<String, String> {
    let browser_type = parse_browser_type(&browser)?;
    let user_data_dir = get_browser_user_data_dir(&browser_type)
        .ok_or("找不到浏览器用户数据目录。")?;
    create_profile_with_registration(&user_data_dir, &name)?;
    Ok(name)
}

/// Create multiple profiles at once using the same recovery and validation logic.
#[tauri::command]
pub fn create_multiple_profiles(browser: String, names: Vec<String>) -> Result<BulkCreateResult, String> {
    let browser_type = parse_browser_type(&browser)?;
    let user_data_dir = get_browser_user_data_dir(&browser_type)
        .ok_or("找不到浏览器用户数据目录。")?;
    let mut created = Vec::new();
    let mut failed = 0u32;
    for name in names {
        match create_profile_with_registration(&user_data_dir, &name) {
            Ok(()) => created.push(name),
            Err(error) => {
                log::warn!("创建配置失败：{}", error);
                failed += 1;
            }
        }
    }
    Ok(BulkCreateResult {
        success_count: created.len() as u32,
        failed_count: failed,
        created_profiles: created,
    })
}

/// Import all profiles from a source folder
#[tauri::command]
pub fn import_all_profiles(browser: String, source: String) -> Result<BulkImportResult, String> {
    let browser_type = parse_browser_type(&browser)?;

    let source_path = PathBuf::from(&source);
    if !source_path.is_dir() {
        return Err("Source is not a directory".to_string());
    }

    let user_data_dir = get_browser_user_data_dir(&browser_type)
        .ok_or("Could not find browser user data directory")?;

    let mut success = 0u32;
    let mut failed = 0u32;
    let mut imported = Vec::new();

    let entries = fs::read_dir(&source_path)
        .map_err(|e| format!("Failed to read source: {}", e))?;

    for entry in entries.flatten() {
        if !entry.path().is_dir() {
            continue;
        }

        let folder_name = entry.file_name().to_string_lossy().to_string();
        let dest_path = user_data_dir.join(&folder_name);

        if dest_path.exists() {
            failed += 1;
            continue;
        }

        // Copy profile folder
        if copy_dir_recursive(&entry.path(), &dest_path).is_err() {
            failed += 1;
            continue;
        }

        // Read mprofile-meta.json if exists (exported by mprofile)
        let meta_path = entry.path().join("mprofile-meta.json");
        let metadata: Option<serde_json::Value> = fs::read_to_string(&meta_path)
            .ok()
            .and_then(|content| serde_json::from_str(&content).ok());

        // Register profile in Local State (like single import)
        if add_profile_to_local_state(&browser_type, &folder_name, metadata).is_err() {
            // Folder copied but registration failed - still count as success
            // Profile will appear but may lack full metadata
        }

        success += 1;
        imported.push(folder_name);
    }

    Ok(BulkImportResult {
        success_count: success,
        failed_count: failed,
        imported_profiles: imported,
    })
}

/// Delete a profile completely (folder + Local State entry)
#[tauri::command]
pub fn delete_profile(browser: String, profile_id: String, force_close: bool) -> Result<(), String> {
    let browser_type = parse_browser_type(&browser)?;

    // Prevent deleting Default profile
    if profile_id == "Default" {
        return Err("Cannot delete Default profile".to_string());
    }

    // Force close browser if requested
    if force_close {
        close_browser(&browser_type)?;
        std::thread::sleep(std::time::Duration::from_millis(1500));
    }

    let profile = find_profile(&browser_type, &profile_id)?;
    let profile_path = PathBuf::from(&profile.path);

    // Remove entry from Local State FIRST (before browser can recreate it)
    remove_profile_from_local_state(&browser_type, &profile_id)?;

    // Delete the profile folder if exists
    if profile_path.exists() {
        fs::remove_dir_all(&profile_path)
            .map_err(|e| format!("Failed to delete profile folder: {}. Close the browser first.", e))?;
    }

    Ok(())
}

/// Close browser process
fn close_browser(browser: &BrowserType) -> Result<(), String> {
    let process_name = match browser {
        BrowserType::Chrome => "chrome.exe",
        BrowserType::Edge => "msedge.exe",
    };

    // Use taskkill to close the browser gracefully
    let output = std::process::Command::new("taskkill")
        .args(["/IM", process_name, "/F"])
        .output()
        .map_err(|e| format!("Failed to close browser: {}", e))?;

    if !output.status.success() {
        // Browser might not be running, that's OK
        let stderr = String::from_utf8_lossy(&output.stderr);
        if !stderr.contains("not found") && !stderr.contains("không tìm thấy") {
            eprintln!("taskkill warning: {}", stderr);
        }
    }

    Ok(())
}

/// Remove a profile entry from the browser's Local State file
fn remove_profile_from_local_state(browser: &BrowserType, profile_id: &str) -> Result<(), String> {
    let user_data_dir = get_browser_user_data_dir(browser)
        .ok_or("Could not find browser user data directory")?;

    let local_state_path = user_data_dir.join("Local State");
    if !local_state_path.exists() {
        return Ok(()); // No Local State file, nothing to do
    }

    // Read current Local State
    let content = fs::read_to_string(&local_state_path)
        .map_err(|e| format!("Failed to read Local State: {}", e))?;

    let mut json: serde_json::Value = serde_json::from_str(&content)
        .map_err(|e| format!("Failed to parse Local State: {}", e))?;

    // Remove from profile section
    if let Some(profile_obj) = json.get_mut("profile") {
        // Remove from info_cache
        if let Some(info_cache) = profile_obj.get_mut("info_cache") {
            if let Some(cache_obj) = info_cache.as_object_mut() {
                cache_obj.remove(profile_id);
            }
        }

        // Remove from profiles_order
        if let Some(profiles_order) = profile_obj.get_mut("profiles_order") {
            if let Some(order_arr) = profiles_order.as_array_mut() {
                order_arr.retain(|v| v.as_str() != Some(profile_id));
            }
        }

        // Remove from last_active_profiles
        if let Some(last_active) = profile_obj.get_mut("last_active_profiles") {
            if let Some(active_arr) = last_active.as_array_mut() {
                active_arr.retain(|v| v.as_str() != Some(profile_id));
            }
        }

        // Update last_used if it points to deleted profile
        if let Some(last_used) = profile_obj.get("last_used") {
            if last_used.as_str() == Some(profile_id) {
                profile_obj["last_used"] = serde_json::Value::String("Default".to_string());
            }
        }
    }

    // Write back to Local State (compact format like Chrome does)
    let updated_content = serde_json::to_string(&json)
        .map_err(|e| format!("Failed to serialize Local State: {}", e))?;

    fs::write(&local_state_path, updated_content)
        .map_err(|e| format!("Failed to write Local State: {}", e))?;

    Ok(())
}

/// Rename a profile (both display name and folder)
#[tauri::command]
pub fn rename_profile(
    browser: String,
    profile_id: String,
    new_name: String,
) -> Result<String, String> {
    let browser_type = parse_browser_type(&browser)?;

    // Prevent renaming Default profile
    if profile_id == "Default" {
        return Err("Cannot rename Default profile".to_string());
    }

    // Validate new name
    let new_name = new_name.trim();
    if new_name.is_empty() {
        return Err("New name cannot be empty".to_string());
    }

    // Reject invalid characters (includes '.' to prevent path traversal)
    let invalid_chars = ['/', '\\', ':', '*', '?', '"', '<', '>', '|', '.'];
    if new_name.chars().any(|c| invalid_chars.contains(&c)) {
        return Err("Name contains invalid characters".to_string());
    }

    // Generate new folder name from display name
    let new_folder_name = format!("Profile_{}", new_name.replace(' ', "_"));

    let user_data_dir = get_browser_user_data_dir(&browser_type)
        .ok_or("Could not find browser user data directory")?;

    let old_path = user_data_dir.join(&profile_id);
    let new_path = user_data_dir.join(&new_folder_name);

    // Check if old profile exists
    if !old_path.exists() {
        return Err(format!("Profile folder does not exist: {}", profile_id));
    }

    // Check if new folder name already exists
    if new_path.exists() && new_folder_name != profile_id {
        return Err(format!("A profile with folder name '{}' already exists", new_folder_name));
    }

    // Close browser before renaming
    close_browser(&browser_type)?;
    std::thread::sleep(std::time::Duration::from_millis(500));

    // Rename the folder if the folder name changed
    if new_folder_name != profile_id {
        fs::rename(&old_path, &new_path)
            .map_err(|e| format!("Failed to rename profile folder: {}. Close the browser first.", e))?;
    }

    // Update Local State with new folder name and display name
    update_profile_in_local_state(&browser_type, &profile_id, &new_folder_name, new_name)?;

    Ok(new_folder_name)
}

/// Update profile entry in Local State (rename key and update display name)
fn update_profile_in_local_state(
    browser: &BrowserType,
    old_id: &str,
    new_id: &str,
    display_name: &str,
) -> Result<(), String> {
    let user_data_dir = get_browser_user_data_dir(browser)
        .ok_or("Could not find browser user data directory")?;

    let local_state_path = user_data_dir.join("Local State");
    if !local_state_path.exists() {
        return Err("Local State file not found".to_string());
    }

    let content = fs::read_to_string(&local_state_path)
        .map_err(|e| format!("Failed to read Local State: {}", e))?;

    let mut json: serde_json::Value = serde_json::from_str(&content)
        .map_err(|e| format!("Failed to parse Local State: {}", e))?;

    if let Some(profile_obj) = json.get_mut("profile") {
        // Update info_cache: move entry from old_id to new_id and update name
        if let Some(info_cache) = profile_obj.get_mut("info_cache") {
            if let Some(cache_obj) = info_cache.as_object_mut() {
                let entry = if let Some(mut existing) = cache_obj.remove(old_id) {
                    // Update existing entry
                    existing["name"] = serde_json::json!(display_name);
                    existing["is_using_default_name"] = serde_json::json!(false);
                    existing
                } else {
                    // Create minimal entry if not found
                    serde_json::json!({
                        "name": display_name,
                        "is_using_default_name": false,
                        "avatar_icon": "chrome://theme/IDR_PROFILE_AVATAR_0",
                        "background_apps": false
                    })
                };
                cache_obj.insert(new_id.to_string(), entry);
            }
        }

        // Update profiles_order
        if let Some(profiles_order) = profile_obj.get_mut("profiles_order") {
            if let Some(order_arr) = profiles_order.as_array_mut() {
                for item in order_arr.iter_mut() {
                    if item.as_str() == Some(old_id) {
                        *item = serde_json::json!(new_id);
                    }
                }
            }
        }

        // Update last_active_profiles
        if let Some(last_active) = profile_obj.get_mut("last_active_profiles") {
            if let Some(active_arr) = last_active.as_array_mut() {
                for item in active_arr.iter_mut() {
                    if item.as_str() == Some(old_id) {
                        *item = serde_json::json!(new_id);
                    }
                }
            }
        }

        // Update last_used if it points to old profile
        if let Some(last_used) = profile_obj.get("last_used") {
            if last_used.as_str() == Some(old_id) {
                profile_obj["last_used"] = serde_json::json!(new_id);
            }
        }
    }

    // Write back
    let updated_content = serde_json::to_string(&json)
        .map_err(|e| format!("Failed to serialize Local State: {}", e))?;

    fs::write(&local_state_path, updated_content)
        .map_err(|e| format!("Failed to write Local State: {}", e))?;

    Ok(())
}


#[cfg(test)]
mod creation_tests {
    use super::*;

    struct TestData(PathBuf);
    impl TestData {
        fn new() -> Self {
            let path = std::env::temp_dir().join(format!(
                "mprofile-create-{}-{}", std::process::id(),
                SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos()
            ));
            fs::create_dir(&path).unwrap();
            Self(path)
        }
    }
    impl Drop for TestData {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    fn detected(dir: &Path, id: &str) -> bool {
        crate::browser::chromium::detect_profiles_in(BrowserType::Edge, dir)
            .iter().any(|profile| profile.id == id && profile.name == id)
    }

    #[test]
    fn creates_visible_profile_without_opening_even_if_browser_rewrites_local_state() {
        let data = TestData::new();
        create_profile_with_registration(&data.0, "主账号").unwrap();
        assert!(detected(&data.0, "主账号"));
        let local_state = data.0.join("Local State");
        let json: serde_json::Value = serde_json::from_slice(&fs::read(&local_state).unwrap()).unwrap();
        assert_eq!(json["profile"]["info_cache"]["主账号"]["name"], "主账号");
        // Simulate the browser writing its older in-memory profile cache.
        fs::write(local_state, r#"{"profile":{"info_cache":{}}}"#).unwrap();
        assert!(detected(&data.0, "主账号"));
        assert!(create_profile_with_registration(&data.0, "主账号").is_err());
    }

    #[test]
    fn repairs_legacy_empty_folder() {
        let data = TestData::new();
        let folder = data.0.join("peitao2026");
        fs::create_dir(&folder).unwrap();
        assert!(!detected(&data.0, "peitao2026"));
        create_profile_with_registration(&data.0, "peitao2026").unwrap();
        assert!(detected(&data.0, "peitao2026"));
        assert!(folder.join("Preferences").is_file());
        assert!(create_profile_with_registration(&data.0, "peitao2026").is_err());
    }

    #[test]
    fn preserves_unregistered_directory_with_data_and_registered_empty_folder() {
        let data = TestData::new();
        let folder = data.0.join("existing");
        fs::create_dir(&folder).unwrap();
        fs::write(folder.join("History"), b"original").unwrap();
        assert!(create_profile_with_registration(&data.0, "existing").is_err());
        assert_eq!(fs::read(folder.join("History")).unwrap(), b"original");
        assert!(!folder.join("Preferences").exists());

        let registered = data.0.join("registered");
        fs::create_dir(&registered).unwrap();
        let state = r#"{"profile":{"info_cache":{"registered":{"name":"Old name","user_name":"account@example.test"}}}}"#;
        fs::write(data.0.join("Local State"), state).unwrap();
        assert!(create_profile_with_registration(&data.0, "registered").is_err());
        assert!(!registered.join("Preferences").exists());
        assert_eq!(fs::read_to_string(data.0.join("Local State")).unwrap(), state);
    }

    #[test]
    fn corrupt_local_state_is_preserved_and_new_profile_stays_visible() {
        let data = TestData::new();
        let state = data.0.join("Local State");
        fs::write(&state, "{invalid").unwrap();
        create_profile_with_registration(&data.0, "新配置").unwrap();
        assert_eq!(fs::read_to_string(state).unwrap(), "{invalid");
        assert!(detected(&data.0, "新配置"));
    }

    #[test]
    fn invalid_or_reserved_names_are_rejected() {
        let data = TestData::new();
        for name in ["", ".", "..", ".private", "foo.", "foo/bar", "CON", "lpt1.txt", "Crashpad", "Default"] {
            assert!(create_profile_with_registration(&data.0, name).is_err(), "accepted {name}");
        }
        assert_eq!(fs::read_dir(&data.0).unwrap().count(), 0);
    }

    #[test]
    fn registered_profiles_are_merged_without_losing_existing_state() {
        let data = TestData::new();
        create_profile_with_registration(&data.0, "A").unwrap();
        create_profile_with_registration(&data.0, "B").unwrap();
        let state: serde_json::Value = serde_json::from_slice(&fs::read(data.0.join("Local State")).unwrap()).unwrap();
        assert_eq!(state["profile"]["info_cache"]["A"]["name"], "A");
        assert_eq!(state["profile"]["info_cache"]["B"]["name"], "B");
        assert_eq!(state["profile"]["profiles_order"], serde_json::json!(["A", "B"]));
        assert!(detected(&data.0, "A"));
        assert!(detected(&data.0, "B"));
    }
}


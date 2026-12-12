// Tauri commands - IPC between frontend and backend

use crate::browser::{detect_all_profiles, BrowserProfile, BrowserType};
use crate::launcher;
use crate::process;
use serde::Serialize;
use std::fs;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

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
    pub is_running: bool,
    pub browser_running: bool,
    pub background_only: bool,
    pub probably_running: bool,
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
pub fn get_profiles_with_status() -> Vec<ProfileWithStatus> {
    let profiles = detect_all_profiles();
    let (running, windows, browsers) = process::get_running_profiles();
    let last_profiles: Vec<_> = [BrowserType::Chrome, BrowserType::Edge].into_iter()
        .filter(|browser| windows.iter().filter(|&window| window == browser).count() == 1)
        .filter_map(|browser| {
            let dir = get_browser_user_data_dir(&browser)?;
            let data: serde_json::Value =
                serde_json::from_str(&fs::read_to_string(dir.join("Local State")).ok()?).ok()?;
            let id = data["profile"]["last_used"].as_str()?.to_owned();
            Some((browser, id))
        }).collect();

    profiles
        .into_iter()
        .map(|p| {
            let has_window = windows.contains(&p.browser);
            let probably_running = last_profiles.iter()
                .any(|(browser, id)| browser == &p.browser && id == &p.id);
            let is_running = windows.iter().filter(|&browser| browser == &p.browser).count() == 1
                && !last_profiles.iter().any(|(browser, _)| browser == &p.browser)
                && running
                .iter()
                .any(|r| r.browser == p.browser && r.profile_id == p.id);
            ProfileWithStatus {
                browser_running: has_window,
                background_only: browsers.contains(&p.browser) && !has_window,
                probably_running,
                profile: p,
                is_running,
            }
        })
        .collect()
}

#[tauri::command]
pub async fn copy_profile_bookmarks(
    source_browser: String,
    source_id: String,
    target_browser: String,
    target_id: String,
) -> Result<usize, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let source = find_profile(&parse_browser_type(&source_browser)?, &source_id)?;
        let target = find_profile(&parse_browser_type(&target_browser)?, &target_id)?;
        crate::bookmarks::copy(&source, &target)
    }).await.map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn export_bookmarks_for_import(
    source_browser: String,
    source_id: String,
    target_browser: String,
    target_id: String,
    destination: String,
) -> Result<usize, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let source = find_profile(&parse_browser_type(&source_browser)?, &source_id)?;
        let target = find_profile(&parse_browser_type(&target_browser)?, &target_id)?;
        crate::bookmarks::export_for_import(&source, &target, Path::new(&destination))
    }).await.map_err(|e| e.to_string())?
}

#[tauri::command]
pub fn open_bookmark_manager(browser: String, profile_id: String) -> Result<(), String> {
    let profile = find_profile(&parse_browser_type(&browser)?, &profile_id)?;
    launcher::open_bookmark_manager(&profile)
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

    let local_state_path = user_data_dir.join("Local State");

    // Read current Local State or create minimal structure
    let mut json: serde_json::Value = if local_state_path.exists() {
        let content = fs::read_to_string(&local_state_path)
            .map_err(|e| format!("Failed to read Local State: {}", e))?;
        serde_json::from_str(&content)
            .map_err(|e| format!("Failed to parse Local State: {}", e))?
    } else {
        serde_json::json!({
            "profile": {
                "info_cache": {},
                "profiles_order": []
            }
        })
    };

    // Ensure profile section exists
    if json.get("profile").is_none() {
        json["profile"] = serde_json::json!({
            "info_cache": {},
            "profiles_order": []
        });
    }

    let profile_obj = json.get_mut("profile").unwrap();

    // Ensure info_cache exists
    if profile_obj.get("info_cache").is_none() {
        profile_obj["info_cache"] = serde_json::json!({});
    }

    // Build info_cache entry - use metadata if available, else create minimal entry
    let now = current_timestamp();
    let info_entry = if let Some(mut meta) = metadata {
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

    // Write back to Local State (compact format)
    let updated_content = serde_json::to_string(&json)
        .map_err(|e| format!("Failed to serialize Local State: {}", e))?;

    fs::write(&local_state_path, updated_content)
        .map_err(|e| format!("Failed to write Local State: {}", e))?;

    Ok(())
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

/// Validate profile name (no invalid characters)
fn is_valid_profile_name(name: &str) -> bool {
    !name.is_empty() && !name.contains(['/', '\\', ':', '*', '?', '"', '<', '>', '|'])
}

/// Create a new empty profile
#[tauri::command]
pub fn create_profile(browser: String, name: String) -> Result<String, String> {
    let browser_type = parse_browser_type(&browser)?;

    if !is_valid_profile_name(&name) {
        return Err("Invalid profile name".to_string());
    }

    let user_data_dir = get_browser_user_data_dir(&browser_type)
        .ok_or("Could not find browser user data directory")?;

    let profile_path = user_data_dir.join(&name);
    if profile_path.exists() {
        return Err(format!("Profile '{}' already exists", name));
    }

    fs::create_dir_all(&profile_path)
        .map_err(|e| format!("Failed to create profile: {}", e))?;

    // Register profile in Local State so it appears in browser's profile picker
    add_profile_to_local_state(&browser_type, &name, None)?;

    Ok(name)
}

/// Create multiple profiles at once
#[tauri::command]
pub fn create_multiple_profiles(browser: String, names: Vec<String>) -> Result<BulkCreateResult, String> {
    let browser_type = parse_browser_type(&browser)?;

    let user_data_dir = get_browser_user_data_dir(&browser_type)
        .ok_or("Could not find browser user data directory")?;

    let mut success = 0u32;
    let mut failed = 0u32;
    let mut created = Vec::new();

    for name in names {
        if !is_valid_profile_name(&name) {
            failed += 1;
            continue;
        }

        let profile_path = user_data_dir.join(&name);
        if profile_path.exists() {
            failed += 1;
            continue;
        }

        // Create folder
        if fs::create_dir_all(&profile_path).is_err() {
            failed += 1;
            continue;
        }

        // Register in Local State
        if add_profile_to_local_state(&browser_type, &name, None).is_err() {
            // Folder created but registration failed - still count as created
            created.push(name);
            success += 1;
            continue;
        }

        created.push(name);
        success += 1;
    }

    Ok(BulkCreateResult {
        success_count: success,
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

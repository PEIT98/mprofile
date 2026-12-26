// Chromium-based browser profile detection (Chrome, Edge)
// Reads profile info from Local State JSON file + scans for imported profiles

use super::{BrowserProfile, BrowserType};
use serde_json::Value;
use std::collections::HashSet;
use std::env;
use std::fs;
use std::path::{Path, PathBuf};

/// Get the User Data path for a Chromium browser
fn get_user_data_path(browser: &BrowserType) -> Option<PathBuf> {
    let local_app_data = env::var("LOCALAPPDATA").ok()?;

    let browser_path = match browser {
        BrowserType::Chrome => PathBuf::from(&local_app_data)
            .join("Google")
            .join("Chrome")
            .join("User Data"),
        BrowserType::Edge => PathBuf::from(&local_app_data)
            .join("Microsoft")
            .join("Edge")
            .join("User Data"),
    };

    if browser_path.exists() {
        Some(browser_path)
    } else {
        None
    }
}

/// Check if a folder looks like a browser profile (has Preferences file)
fn is_profile_folder(path: &PathBuf) -> bool {
    path.is_dir() && path.join("Preferences").exists()
}

/// Detect all profiles for a specific browser
pub fn detect_profiles(browser: BrowserType) -> Option<Vec<BrowserProfile>> {
    let user_data_path = get_user_data_path(&browser)?;
    Some(detect_profiles_in(browser, &user_data_path))
}

pub(crate) fn detect_profiles_in(browser: BrowserType, user_data_path: &Path) -> Vec<BrowserProfile> {
    let local_state_path = user_data_path.join("Local State");

    let mut profiles = Vec::new();
    let mut known_ids = HashSet::new();

    // First: Read profiles from Local State JSON
    if let Ok(content) = fs::read_to_string(&local_state_path) {
        if let Ok(json) = serde_json::from_str::<Value>(&content) {
            if let Some(info_cache) = json
                .get("profile")
                .and_then(|p| p.get("info_cache"))
                .and_then(|c| c.as_object())
            {
                for (profile_id, info) in info_cache {
                    let profile_path = user_data_path.join(profile_id);
                    if !profile_path.exists() {
                        continue;
                    }

                    known_ids.insert(profile_id.clone());

                    let name = info
                        .get("name")
                        .and_then(|n| n.as_str())
                        .unwrap_or(profile_id)
                        .to_string();

                    let user_email = info
                        .get("user_name")
                        .and_then(|n| n.as_str())
                        .filter(|s| !s.is_empty())
                        .map(String::from);

                    let avatar_icon = info
                        .get("avatar_icon")
                        .and_then(|n| n.as_str())
                        .map(String::from);

                    profiles.push(BrowserProfile {
                        id: profile_id.clone(),
                        name,
                        browser: browser.clone(),
                        user_email,
                        avatar_icon,
                        path: profile_path.to_string_lossy().to_string(),
                    });
                }
            }
        }
    }

    // Second: Scan for profile folders not in Local State (imported/created profiles)
    if let Ok(entries) = fs::read_dir(&user_data_path) {
        for entry in entries.flatten() {
            let folder_name = entry.file_name().to_string_lossy().to_string();

            // Skip if already in known profiles or system folders
            if known_ids.contains(&folder_name) {
                continue;
            }

            // Skip known system folders
            let lower_name = folder_name.to_lowercase();
            if lower_name == "system profile"
                || lower_name == "guest profile"
                || lower_name == "crashpad"
                || lower_name == "safe browsing"
                || lower_name.starts_with(".")
                || !entry.path().is_dir()
            {
                continue;
            }

            // Check if it's a valid profile folder
            let folder_path = entry.path();
            if !is_profile_folder(&folder_path) {
                continue;
            }

            // Try to read profile name from Preferences
            let mut name = folder_name.clone();
            let prefs_path = folder_path.join("Preferences");
            if let Ok(prefs_content) = fs::read_to_string(&prefs_path) {
                if let Ok(prefs_json) = serde_json::from_str::<Value>(&prefs_content) {
                    if let Some(profile_name) = prefs_json
                        .get("profile")
                        .and_then(|p| p.get("name"))
                        .and_then(|n| n.as_str())
                    {
                        if !profile_name.is_empty() {
                            name = profile_name.to_string();
                        }
                    }
                }
            }

            profiles.push(BrowserProfile {
                id: folder_name,
                name,
                browser: browser.clone(),
                user_email: None,
                avatar_icon: None,
                path: folder_path.to_string_lossy().to_string(),
            });
        }
    }

    profiles
}

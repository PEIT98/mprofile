// Profile launcher module
// Launches browser profiles via command line

use crate::browser::{BrowserProfile, BrowserType};
use std::path::PathBuf;
use std::process::Command;

/// Get the full path to a browser executable on Windows
fn get_browser_path(browser: &BrowserType) -> Option<PathBuf> {
    let program_files = std::env::var("ProgramFiles").ok()?;
    let program_files_x86 = std::env::var("ProgramFiles(x86)").ok();
    let local_app_data = std::env::var("LOCALAPPDATA").ok();

    let possible_paths: Vec<PathBuf> = match browser {
        BrowserType::Chrome => {
            let mut paths = vec![
                PathBuf::from(&program_files).join("Google/Chrome/Application/chrome.exe"),
            ];
            if let Some(ref pf86) = program_files_x86 {
                paths.push(PathBuf::from(pf86).join("Google/Chrome/Application/chrome.exe"));
            }
            if let Some(ref local) = local_app_data {
                paths.push(PathBuf::from(local).join("Google/Chrome/Application/chrome.exe"));
            }
            paths
        }
        BrowserType::Edge => {
            let mut paths = vec![
                PathBuf::from(&program_files).join("Microsoft/Edge/Application/msedge.exe"),
            ];
            if let Some(ref pf86) = program_files_x86 {
                paths.push(PathBuf::from(pf86).join("Microsoft/Edge/Application/msedge.exe"));
            }
            paths
        }
    };

    possible_paths.into_iter().find(|p| p.exists())
}

/// Launch a browser profile
pub fn launch_profile(profile: &BrowserProfile) -> Result<(), String> {
    let executable = get_browser_path(&profile.browser)
        .ok_or_else(|| format!("Browser executable not found for {:?}", profile.browser))?;
    let profile_arg = format!("--profile-directory={}", profile.id);

    Command::new(&executable)
        .arg(&profile_arg)
        .spawn()
        .map_err(|e| format!("Failed to launch {:?}: {}", executable, e))?;

    Ok(())
}

/// Launch a browser profile in incognito/private mode
pub fn launch_profile_incognito(profile: &BrowserProfile) -> Result<(), String> {
    let executable = get_browser_path(&profile.browser)
        .ok_or_else(|| format!("Browser executable not found for {:?}", profile.browser))?;
    let profile_arg = format!("--profile-directory={}", profile.id);

    let incognito_flag = match profile.browser {
        BrowserType::Chrome => "--incognito",
        BrowserType::Edge => "--inprivate",
    };

    Command::new(&executable)
        .arg(&profile_arg)
        .arg(incognito_flag)
        .spawn()
        .map_err(|e| format!("Failed to launch {:?}: {}", executable, e))?;

    Ok(())
}

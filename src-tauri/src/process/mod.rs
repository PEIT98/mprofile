// Process detection module
// Detects running browser profiles using sysinfo

use crate::browser::BrowserType;
use std::collections::HashSet;
use sysinfo::System;

/// Represents a running browser profile
#[derive(Debug, Clone)]
pub struct RunningProfile {
    pub browser: BrowserType,
    pub profile_id: String,
}

fn browser_for_process(name: &str) -> Option<BrowserType> {
    match name.to_ascii_lowercase().as_str() {
        "chrome.exe" | "chrome" => Some(BrowserType::Chrome),
        "msedge.exe" | "msedge" => Some(BrowserType::Edge),
        _ => None,
    }
}

fn snapshot() -> System {
    let mut sys = System::new();
    sys.refresh_processes(sysinfo::ProcessesToUpdate::All, true);
    sys
}

pub fn browser_is_running(browser: &BrowserType) -> bool {
    snapshot().processes().values().any(|process| {
        browser_for_process(&process.name().to_string_lossy()).as_ref() == Some(browser)
    })
}

/// Get all currently running browser profiles
pub fn get_running_profiles() -> (Vec<RunningProfile>, Vec<BrowserType>) {
    let sys = snapshot();
    let mut browsers = Vec::new();

    let mut running = Vec::new();
    let mut seen = HashSet::new();

    for (_pid, process) in sys.processes() {
        if let Some(browser) = browser_for_process(&process.name().to_string_lossy()) {
            if !browsers.contains(&browser) {
                browsers.push(browser.clone());
            }
            // Check command line for profile directory
            for arg in process.cmd() {
                let arg_str = arg.to_string_lossy();
                if arg_str.starts_with("--profile-directory=") {
                    let profile_id = arg_str
                        .trim_start_matches("--profile-directory=")
                        .trim_matches('"')
                        .to_string();

                    // Deduplicate by browser + profile_id
                    let key = format!("{:?}-{}", browser, profile_id);
                    if seen.insert(key) {
                        running.push(RunningProfile {
                            browser: browser.clone(),
                            profile_id,
                        });
                    }
                    break;
                }
            }
        }
    }

    (running, browsers)
}

/// Check if a specific profile is running
#[allow(dead_code)]
pub fn is_profile_running(browser: &BrowserType, profile_id: &str) -> bool {
    get_running_profiles().0
        .iter()
        .any(|r| &r.browser == browser && r.profile_id == profile_id)
}

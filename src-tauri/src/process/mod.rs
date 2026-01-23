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

/// Get all currently running browser profiles
pub fn get_running_profiles() -> Vec<RunningProfile> {
    let mut sys = System::new();
    sys.refresh_processes(sysinfo::ProcessesToUpdate::All, true);

    let mut running = Vec::new();
    let mut seen = HashSet::new();

    for (_pid, process) in sys.processes() {
        let name = process.name().to_string_lossy().to_lowercase();

        // Determine browser type from process name
        let browser_type = if name.contains("chrome") && !name.contains("edge") {
            Some(BrowserType::Chrome)
        } else if name.contains("msedge") {
            Some(BrowserType::Edge)
        } else {
            None
        };

        if let Some(browser) = browser_type {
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

    running
}

/// Check if a specific profile is running
#[allow(dead_code)]
pub fn is_profile_running(browser: &BrowserType, profile_id: &str) -> bool {
    get_running_profiles()
        .iter()
        .any(|r| &r.browser == browser && r.profile_id == profile_id)
}

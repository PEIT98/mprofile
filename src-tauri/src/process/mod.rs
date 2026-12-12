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

#[cfg(windows)]
fn visible_browser_windows() -> Vec<u32> {
    use windows_sys::Win32::{
        Foundation::{HWND, LPARAM},
        UI::WindowsAndMessaging::{EnumWindows, GetClassNameW, GetWindowThreadProcessId, IsWindowVisible},
    };
    unsafe extern "system" fn collect(window: HWND, data: LPARAM) -> i32 {
        let mut class = [0u16; 64];
        let mut pid = 0;
        unsafe {
            if IsWindowVisible(window) != 0 {
                let size = GetClassNameW(window, class.as_mut_ptr(), class.len() as i32);
                if size > 0 && String::from_utf16_lossy(&class[..size as usize]) == "Chrome_WidgetWin_1" {
                    GetWindowThreadProcessId(window, &mut pid);
                    if pid != 0 {
                        (&mut *(data as *mut Vec<u32>)).push(pid);
                    }
                }
            }
        }
        1
    }
    let mut windows = Vec::new();
    unsafe { EnumWindows(Some(collect), &mut windows as *mut _ as LPARAM); }
    windows
}

#[cfg(not(windows))]
fn visible_browser_windows() -> Vec<u32> {
    Vec::new()
}

/// Get all currently running browser profiles
pub fn get_running_profiles() -> (Vec<RunningProfile>, Vec<BrowserType>, Vec<BrowserType>) {
    let sys = snapshot();
    let windows = visible_browser_windows();
    let mut foreground = Vec::new();
    let mut browsers = Vec::new();

    let mut running = Vec::new();
    let mut seen = HashSet::new();

    for (pid, process) in sys.processes() {
        if let Some(browser) = browser_for_process(&process.name().to_string_lossy()) {
            if !browsers.contains(&browser) {
                browsers.push(browser.clone());
            }
            if !windows.contains(&pid.as_u32()) {
                continue;
            }
            foreground.extend(windows.iter().filter(|&&window_pid| window_pid == pid.as_u32()).map(|_| browser.clone()));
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

    (running, foreground, browsers)
}

/// Check if a specific profile is running
#[allow(dead_code)]
pub fn is_profile_running(browser: &BrowserType, profile_id: &str) -> bool {
    get_running_profiles().0
        .iter()
        .any(|r| &r.browser == browser && r.profile_id == profile_id)
}

use crate::browser::{BrowserProfile, BrowserType};
use serde::Serialize;
use std::{fs, path::Path};

#[derive(Clone, Copy, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum RunningStatus {
    Running,
    LikelyRunning,
    NoWindow,
    Unknown,
}

struct BrowserWindow {
    browser: BrowserType,
    app_id: Option<String>,
}

pub fn get_running_statuses(profiles: &[BrowserProfile]) -> Vec<RunningStatus> {
    let Some(windows) = browser_windows() else {
        return vec![RunningStatus::Unknown; profiles.len()];
    };
    let mut statuses = vec![RunningStatus::NoWindow; profiles.len()];
    for browser in [BrowserType::Chrome, BrowserType::Edge] {
        let candidates: Vec<_> = profiles.iter().enumerate()
            .filter(|(_, profile)| profile.browser == browser).collect();
        let browser_windows: Vec<_> = windows.iter().filter(|w| w.browser == browser).collect();
        let mut unmatched = 0;
        for window in &browser_windows {
            let matches: Vec<_> = candidates.iter().filter(|(_, profile)| {
                window.app_id.as_deref().is_some_and(|id| matches_app_id(profile, id))
            }).collect();
            if let [(index, _)] = matches.as_slice() {
                statuses[*index] = RunningStatus::Running;
            } else {
                unmatched += 1;
            }
        }
        if unmatched > 0 {
            for (index, _) in &candidates {
                if !matches!(statuses[*index], RunningStatus::Running) {
                    statuses[*index] = RunningStatus::Unknown;
                }
            }
        }
        if browser_windows.len() == 1 && unmatched == 1 {
            // Use the last selected profile only as an estimate after seeing a real window.
            let last_used = candidates.first().and_then(|(_, profile)| {
                let directory = Path::new(&profile.path).parent()?;
                let state: serde_json::Value = serde_json::from_slice(
                    &fs::read(directory.join("Local State")).ok()?
                ).ok()?;
                Some(state["profile"]["last_used"].as_str()?.to_owned())
            });
            if let Some((index, _)) = candidates.iter().find(|(_, profile)| {
                last_used.as_deref() == Some(profile.id.as_str())
            }) {
                statuses[*index] = RunningStatus::LikelyRunning;
            }
        }
    }
    statuses
}

fn matches_app_id(profile: &BrowserProfile, app_id: &str) -> bool {
    let id = app_id.to_ascii_lowercase();
    let browser_prefix = match profile.browser {
        BrowserType::Chrome => "chrome",
        BrowserType::Edge => "msedge",
    };
    if !id.starts_with(browser_prefix) || id.contains("._crx_") {
        return false;
    }
    let Some(directory) = Path::new(&profile.path).parent().and_then(Path::file_name) else {
        return false;
    };
    let suffix: String = format!(".{}.{}", directory.to_string_lossy(), profile.id)
        .chars().filter(|c| c.is_ascii_alphanumeric() || *c == '.').collect();
    // A profile name made entirely of non-ASCII characters has no unique suffix.
    if !suffix.ends_with('.') && id.ends_with(&suffix.to_ascii_lowercase()) {
        return true;
    }
    profile.id == "Default" && (id == "chrome" || id == "msedge")
}

#[cfg(not(windows))]
fn browser_windows() -> Option<Vec<BrowserWindow>> {
    None
}

#[cfg(windows)]
fn browser_windows() -> Option<Vec<BrowserWindow>> {
    use sysinfo::{Pid, ProcessesToUpdate, System};
    use windows::{
        core::BOOL,
        Win32::{
            Foundation::{HWND, LPARAM, TRUE},
            Storage::EnhancedStorage::PKEY_AppUserModel_ID,
            System::Com::{
                CoInitializeEx, CoTaskMemFree, CoUninitialize, COINIT_APARTMENTTHREADED,
                StructuredStorage::{PropVariantClear, PropVariantToStringAlloc},
            },
            UI::{
                Shell::PropertiesSystem::{IPropertyStore, SHGetPropertyStoreForWindow},
                WindowsAndMessaging::{EnumWindows, GetClassNameW, GetWindowThreadProcessId, IsWindowVisible},
            },
        },
    };

    struct Apartment;
    impl Drop for Apartment {
        fn drop(&mut self) {
            unsafe { CoUninitialize() };
        }
    }

    unsafe extern "system" fn collect(window: HWND, data: LPARAM) -> BOOL {
        let mut class = [0u16; 64];
        unsafe {
            if !IsWindowVisible(window).as_bool() {
                return TRUE;
            }
            let size = GetClassNameW(window, &mut class);
            if size <= 0 || String::from_utf16_lossy(&class[..size as usize]) != "Chrome_WidgetWin_1" {
                return TRUE;
            }
            let mut pid = 0;
            GetWindowThreadProcessId(window, Some(&mut pid));
            if pid != 0 {
                (&mut *(data.0 as *mut Vec<(HWND, u32)>)).push((window, pid));
            }
        }
        TRUE
    }

    let apartment = unsafe { CoInitializeEx(None, COINIT_APARTMENTTHREADED) };
    // Windows enumeration is independent of whether COM is available on this thread.
    let _guard = apartment.is_ok().then(|| Apartment);
    let apartment_available = apartment.is_ok() || apartment.0 == 0x80010106u32 as i32;
    let mut handles = Vec::<(HWND, u32)>::new();
    unsafe { EnumWindows(Some(collect), LPARAM(&mut handles as *mut _ as isize)).ok()?; }
    let pids: Vec<_> = handles.iter().map(|(_, pid)| Pid::from_u32(*pid)).collect();
    let mut system = System::new();
    system.refresh_processes(ProcessesToUpdate::Some(&pids), true);
    Some(handles.into_iter().filter_map(|(window, pid)| {
        let process = system.process(Pid::from_u32(pid))?;
        let browser = match process.name().to_string_lossy().to_ascii_lowercase().as_str() {
            "chrome.exe" => BrowserType::Chrome,
            "msedge.exe" => BrowserType::Edge,
            _ => return None,
        };
        let app_id = apartment_available.then(|| unsafe {
            let store: IPropertyStore = SHGetPropertyStoreForWindow(window).ok()?;
            let mut value = store.GetValue(&PKEY_AppUserModel_ID).ok()?;
            let text = PropVariantToStringAlloc(&value);
            let _ = PropVariantClear(&mut value);
            let text = text.ok()?;
            let string = text.to_string().ok();
            CoTaskMemFree(Some(text.0.cast()));
            string
        }).flatten();
        Some(BrowserWindow { browser, app_id })
    }).collect())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn matches_chromium_profile_suffix() {
        let mut profile = BrowserProfile {
            id: "Profile 2".into(), name: "小号".into(), browser: BrowserType::Edge,
            user_email: None, avatar_icon: None, path: "User Data/Profile 2".into(),
        };
        assert!(matches_app_id(&profile, "MSEdge.UserData.Profile2"));
        assert!(!matches_app_id(&profile, "MSEdge.UserData.Profile20"));
        assert!(!matches_app_id(&profile, "MSEdge._crx_sample.UserData.Profile2"));
        profile.id = "Default".into();
        assert!(matches_app_id(&profile, "MSEdge"));
        assert!(!matches_app_id(&profile, "MSEdge.UserData.Profile2"));
    }
}

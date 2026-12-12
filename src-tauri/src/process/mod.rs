use crate::browser::{BrowserProfile, BrowserType};
use serde::Serialize;
use std::{fs, path::Path};

#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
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
    pid: u32,
    handle: isize,
}

pub fn get_running_statuses(profiles: &[BrowserProfile]) -> Vec<RunningStatus> {
    let Some(windows) = browser_windows() else {
        return vec![RunningStatus::Unknown; profiles.len()];
    };
    classify_windows(profiles, &windows)
}

fn classify_windows(profiles: &[BrowserProfile], windows: &[BrowserWindow]) -> Vec<RunningStatus> {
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
        if unmatched == 0 {
            continue;
        }
        // Read Chromium's last-active profile list only when there are actual windows.
        let state = candidates.first().and_then(|(_, profile)| {
            let directory = Path::new(&profile.path).parent()?;
            serde_json::from_slice::<serde_json::Value>(
                &fs::read(directory.join("Local State")).ok()?
            ).ok()
        });
        let Some(state) = state else { continue };
        let profile_state = &state["profile"];
        let active: Vec<_> = candidates.iter().filter(|(index, profile)| {
            statuses[*index] != RunningStatus::Running
                && profile_state["last_active_profiles"].as_array().is_some_and(|ids| {
                    ids.iter().any(|id| id.as_str() == Some(profile.id.as_str()))
                })
        }).collect();
        if active.len() == unmatched {
            for (index, _) in active {
                statuses[*index] = RunningStatus::LikelyRunning;
            }
        } else if browser_windows.len() == 1 {
            if let Some((index, _)) = candidates.iter().find(|(_, profile)| {
                profile_state["last_used"].as_str() == Some(profile.id.as_str())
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
    use std::collections::HashMap;
    use windows::{
        core::{BOOL, PWSTR},
        Win32::{
            Foundation::{CloseHandle, HWND, LPARAM, TRUE},
            Storage::EnhancedStorage::PKEY_AppUserModel_ID,
            System::{
                Threading::{OpenProcess, QueryFullProcessImageNameW, PROCESS_NAME_WIN32, PROCESS_QUERY_LIMITED_INFORMATION},
                Com::{
                CoInitializeEx, CoTaskMemFree, CoUninitialize, COINIT_APARTMENTTHREADED,
                StructuredStorage::{PropVariantClear, PropVariantToStringAlloc},
                },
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
            if size <= 0 || !String::from_utf16_lossy(&class[..size as usize]).starts_with("Chrome_WidgetWin_") {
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
    fn browser_for_pid(pid: u32) -> Option<BrowserType> {
        unsafe {
            let process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid).ok()?;
            let mut image = [0u16; 1024];
            let mut length = image.len() as u32;
            let result = QueryFullProcessImageNameW(
                process, PROCESS_NAME_WIN32, PWSTR(image.as_mut_ptr()), &mut length,
            );
            let _ = CloseHandle(process);
            result.ok()?;
            let image = String::from_utf16_lossy(&image[..length as usize]);
            match Path::new(&image).file_name()?.to_str()?.to_ascii_lowercase().as_str() {
                "chrome.exe" => Some(BrowserType::Chrome),
                "msedge.exe" => Some(BrowserType::Edge),
                _ => None,
            }
        }
    }

    let mut browsers = HashMap::new();
    Some(handles.into_iter().filter_map(|(window, pid)| {
        let browser = browsers.entry(pid).or_insert_with(|| browser_for_pid(pid)).clone()?;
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
        Some(BrowserWindow { browser, app_id, pid, handle: window.0 as isize })
    }).collect())
}

#[derive(Serialize)]
pub struct WindowChoice {
    id: String,
    title: String,
}

#[derive(Serialize)]
#[serde(tag = "action", rename_all = "snake_case")]
pub enum OpenAction {
    Launch,
    Focused,
    Choose { confirmed: bool, windows: Vec<WindowChoice> },
}

fn window_id(window: &BrowserWindow) -> String {
    format!("{}:{}", window.pid, window.handle)
}

fn candidates<'a>(
    windows: &'a [BrowserWindow],
    profiles: &[BrowserProfile],
    target: &BrowserProfile,
) -> (Vec<&'a BrowserWindow>, Vec<&'a BrowserWindow>) {
    let mut confirmed = Vec::new();
    let mut unknown = Vec::new();
    for window in windows.iter().filter(|window| window.browser == target.browser) {
        let mut matches = profiles.iter().filter(|profile| {
            profile.browser == target.browser && window.app_id.as_deref()
                .is_some_and(|id| matches_app_id(profile, id))
        });
        match (matches.next(), matches.next()) {
            (Some(profile), None) if profile.id == target.id => confirmed.push(window),
            (Some(_), None) => {}
            _ => unknown.push(window),
        }
    }
    (confirmed, unknown)
}

pub fn open_or_choose(profiles: &[BrowserProfile], target: &BrowserProfile) -> Result<OpenAction, String> {
    let windows = browser_windows().ok_or("无法检查当前浏览器窗口")?;
    let (confirmed, unknown) = candidates(&windows, profiles, target);
    match confirmed.as_slice() {
        [window] => {
            focus_window(window)?;
            Ok(OpenAction::Focused)
        }
        [] if unknown.is_empty() => Ok(OpenAction::Launch),
        _ => {
            let is_confirmed = !confirmed.is_empty();
            let choices = if is_confirmed { confirmed } else { unknown };
            Ok(OpenAction::Choose {
                confirmed: is_confirmed,
                windows: choices.into_iter().map(|window| WindowChoice {
                    id: window_id(window),
                    title: window_title(window),
                }).collect(),
            })
        }
    }
}

pub fn focus_selected(
    profiles: &[BrowserProfile], target: &BrowserProfile, id: &str, allow_unconfirmed: bool,
) -> Result<(), String> {
    let windows = browser_windows().ok_or("无法检查当前浏览器窗口")?;
    let (confirmed, unknown) = candidates(&windows, profiles, target);
    let window = confirmed.into_iter()
        .chain(unknown.into_iter().filter(|_| allow_unconfirmed))
        .find(|window| window_id(window) == id)
        .ok_or("该窗口已关闭或归属已改变，请重新选择")?;
    focus_window(window)
}

#[cfg(windows)]
fn window_title(window: &BrowserWindow) -> String {
    use windows::Win32::{Foundation::HWND, UI::WindowsAndMessaging::GetWindowTextW};
    let mut text = [0u16; 512];
    let length = unsafe { GetWindowTextW(HWND(window.handle as _), &mut text) };
    if length > 0 { String::from_utf16_lossy(&text[..length as usize]) } else { "无标题窗口".into() }
}

#[cfg(not(windows))]
fn window_title(_: &BrowserWindow) -> String { "无标题窗口".into() }

#[cfg(windows)]
fn focus_window(window: &BrowserWindow) -> Result<(), String> {
    use windows::Win32::{Foundation::HWND, UI::WindowsAndMessaging::{
        GetForegroundWindow, GetWindowThreadProcessId, IsIconic, SetForegroundWindow,
        ShowWindowAsync, SW_RESTORE,
    }};
    let handle = HWND(window.handle as _);
    let mut pid = 0;
    unsafe {
        GetWindowThreadProcessId(handle, Some(&mut pid));
        if pid != window.pid {
            return Err("该窗口已关闭，请重新点击账号".into());
        }
        if IsIconic(handle).as_bool() {
            let _ = ShowWindowAsync(handle, SW_RESTORE);
        }
        if !SetForegroundWindow(handle).as_bool() && GetForegroundWindow() != handle {
            return Err("Windows 未允许切换到该窗口，可从任务栏选择它".into());
        }
    }
    Ok(())
}

#[cfg(not(windows))]
fn focus_window(_: &BrowserWindow) -> Result<(), String> { Err("切换窗口需要 Windows".into()) }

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

    #[test]
    fn window_choices_exclude_other_confirmed_profiles() {
        let profile = |id: &str| BrowserProfile {
            id: id.into(), name: id.into(), browser: BrowserType::Edge,
            user_email: None, avatar_icon: None, path: format!("User Data/{id}"),
        };
        let profiles = [profile("Default"), profile("Profile 2"), profile("Profile 3")];
        let window = |handle, app_id: Option<&str>| BrowserWindow {
            browser: BrowserType::Edge, app_id: app_id.map(str::to_owned), pid: 1, handle,
        };
        let windows = [
            window(1, Some("MSEdge")),
            window(2, Some("MSEdge.UserData.Profile2")),
            window(3, Some("MSEdge.UserData.Profile2")),
            window(4, None),
        ];
        let (confirmed, unknown) = candidates(&windows, &profiles, &profiles[1]);
        assert_eq!(confirmed.iter().map(|w| w.handle).collect::<Vec<_>>(), [2, 3]);
        assert_eq!(unknown.iter().map(|w| w.handle).collect::<Vec<_>>(), [4]);
        let (confirmed, unknown) = candidates(&windows, &profiles, &profiles[2]);
        assert!(confirmed.is_empty());
        assert_eq!(unknown.iter().map(|w| w.handle).collect::<Vec<_>>(), [4]);
    }

    #[cfg(windows)]
    #[test]
    fn detects_two_live_edge_profiles() {
        use std::{process::{Child, Command}, thread, time::{Duration, Instant}};
        if std::env::var_os("MPROFILE_TEST_LIVE_EDGE").is_none() {
            return;
        }

        let executable = ["ProgramFiles(x86)", "ProgramFiles"].into_iter()
            .filter_map(std::env::var_os)
            .map(|dir| Path::new(&dir).join("Microsoft/Edge/Application/msedge.exe"))
            .find(|path| path.is_file()).expect("Edge must be installed on the Windows runner");
        let user_data = std::env::temp_dir().join(format!("MprofileEdgeTest{}", std::process::id()));
        let launch = |id| Command::new(&executable)
            .arg(format!("--user-data-dir={}", user_data.display()))
            .arg(format!("--profile-directory={id}"))
            .args(["--no-first-run", "--no-default-browser-check",
                "--disable-features=msEdgeFre,msEdgeFirstRunExperience",
                "--new-window", "about:blank"])
            .spawn().expect("Edge could not be started");

        struct TestBrowser(Child);
        impl Drop for TestBrowser {
            fn drop(&mut self) {
                let _ = Command::new("taskkill")
                    .args(["/PID", &self.0.id().to_string(), "/T", "/F"]).output();
                let _ = self.0.wait();
            }
        }
        let browser = TestBrowser(launch("Default"));
        let windows = || browser_windows().unwrap_or_default().into_iter()
            .filter(|window| window.pid == browser.0.id()).collect::<Vec<_>>();
        let wait_for = |condition: &dyn Fn() -> bool| {
            let timeout = Instant::now() + Duration::from_secs(45);
            while Instant::now() < timeout {
                if condition() { return true; }
                thread::sleep(Duration::from_millis(500));
            }
            false
        };
        assert!(wait_for(&|| !windows().is_empty()), "No visible Edge window was detected");

        let _second = launch("Profile 2");
        let profiles: Vec<_> = ["Default", "Profile 2"].into_iter().map(|id| BrowserProfile {
            id: id.into(), name: id.into(), browser: BrowserType::Edge,
            user_email: None, avatar_icon: None, path: user_data.join(id).to_string_lossy().into_owned(),
        }).collect();
        assert!(wait_for(&|| {
            let open = windows();
            open.len() >= 2 && classify_windows(&profiles, &open).iter()
                .all(|state| matches!(state, RunningStatus::Running | RunningStatus::LikelyRunning))
        }), "Could not classify both Edge profiles. Window AppIDs: {:?}; status: {:?}",
            windows().into_iter().map(|window| window.app_id).collect::<Vec<_>>(),
            classify_windows(&profiles, &windows()));
    }
}

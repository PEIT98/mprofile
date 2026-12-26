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
    title: String,
    pid: u32,
    handle: isize,
}

pub fn get_running_statuses(profiles: &[BrowserProfile]) -> Vec<RunningStatus> {
    let Some(windows) = browser_windows() else {
        return vec![RunningStatus::Unknown; profiles.len()];
    };
    classify_windows(profiles, &windows)
}

// Edge-installed sites can share the browser PID and window class. Never use
// an app window as evidence that another browser profile is running.
fn edge_app_command(command: &str) -> bool {
    command.split_ascii_whitespace().any(|arg| {
        let flag = arg.trim_matches('"').to_ascii_lowercase();
        flag.starts_with("--app-id=") || flag.starts_with("--app=")
    })
}

fn is_profile_window(window: &BrowserWindow) -> bool {
    if window.browser != BrowserType::Edge { return true; }
    let Some(id) = window.app_id.as_deref() else { return true; };
    let id = id.to_ascii_lowercase();
    if !id.split('.').any(|part| part.starts_with("_crx_")) { return true; }
    // Some normal Edge windows have an app-style ID but a full browser caption.
    // A definite --app-id/--app command was already filtered at enumeration.
    edge_caption_prefix(&normalize_title(&window.title)).is_some()
}

fn classify_windows(profiles: &[BrowserProfile], windows: &[BrowserWindow]) -> Vec<RunningStatus> {
    let mut statuses = vec![RunningStatus::NoWindow; profiles.len()];
    for browser in [BrowserType::Chrome, BrowserType::Edge] {
        let candidates: Vec<_> = profiles.iter().enumerate()
            .filter(|(_, profile)| profile.browser == browser).collect();
        let browser_windows: Vec<_> = windows.iter().filter(|w| w.browser == browser && is_profile_window(w)).collect();
        let mut unmatched = 0;
        for window in &browser_windows {
            if let Some(index) = match_window_profile(profiles, window) {
                statuses[index] = RunningStatus::Running;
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
        .chars().filter(|c| c.is_alphanumeric() || matches!(*c, '.' | '_')).collect();
    // Preserve Unicode and underscores so distinct directories keep distinct identities.
    if !suffix.ends_with('.') && id.ends_with(&suffix.to_ascii_lowercase()) {
        return true;
    }
    let legacy_suffix = suffix.replace('_', "").to_ascii_lowercase();
    if profile.id.is_ascii() && !legacy_suffix.ends_with('.') && id.ends_with(&legacy_suffix) {
        return true;
    }
    profile.id == "Default" && (id == "chrome" || id == "msedge")
}

fn normalize_title(text: &str) -> String {
    let cleaned: String = text.chars().filter_map(|ch| match ch {
        '\u{00ad}' | '\u{061c}' | '\u{200b}'..='\u{200f}' |
        '\u{202a}'..='\u{202e}' | '\u{2060}'..='\u{206f}' | '\u{feff}' => None,
        '\u{2010}'..='\u{2015}' | '\u{2212}' | '\u{ff0d}' => Some('-'),
        ch if ch.is_whitespace() => Some(' '),
        ch if ch.is_control() => None,
        ch => Some(ch),
    }).collect();
    cleaned.split_whitespace().collect::<Vec<_>>().join(" ").to_lowercase()
}

fn edge_caption_prefix(title: &str) -> Option<&str> {
    let product = ["microsoft edge beta", "microsoft edge dev",
        "microsoft edge canary", "microsoft edge"]
        .into_iter().find(|product| title.ends_with(*product))?;
    Some(title.strip_suffix(product)?.trim_end().strip_suffix('-')?.trim_end())
}

fn edge_title_profile(profiles: &[BrowserProfile], window: &BrowserWindow) -> Option<usize> {
    if window.browser != BrowserType::Edge {
        return None;
    }
    let title = normalize_title(&window.title);
    let prefix = edge_caption_prefix(&title)?;
    let mut named = profiles.iter().enumerate().filter(|(_, profile)| {
        if profile.browser != window.browser {
            return false;
        }
        let name = normalize_title(&profile.name);
        !name.is_empty() && prefix.strip_suffix(name.as_str())
            .and_then(|page| page.trim_end().strip_suffix('-'))
            .is_some_and(|page| !page.trim().is_empty())
    });
    match (named.next(), named.next()) {
        (Some((index, _)), None) => Some(index),
        _ => None,
    }
}

fn match_window_profile(profiles: &[BrowserProfile], window: &BrowserWindow) -> Option<usize> {
    let mut app_matches = profiles.iter().enumerate().filter(|(_, profile)| {
        profile.browser == window.browser && window.app_id.as_deref()
            .is_some_and(|id| matches_app_id(profile, id))
    });
    let exact_match = match (app_matches.next(), app_matches.next()) {
        (Some((index, _)), None) => Some(index),
        _ => None,
    };

    // A bare product AppUserModelID can be shared across profiles.
    // Prefer an explicit browser-provided profile label in that case.
    let generic_id = window.app_id.as_deref().is_some_and(|id| {
        id.eq_ignore_ascii_case("msedge") || id.eq_ignore_ascii_case("chrome")
    });
    if let Some(index) = exact_match {
        if !generic_id {
            return Some(index);
        }
    }

    // The full Edge product suffix identifies normal browser captions even
    // when an opaque, app-style or missing AppUserModelID cannot be decoded.
    edge_title_profile(profiles, window).or(exact_match)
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
            Storage::EnhancedStorage::{PKEY_AppUserModel_ID, PKEY_AppUserModel_RelaunchCommand},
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
        let store: Option<IPropertyStore> = apartment_available.then(|| unsafe {
            SHGetPropertyStoreForWindow(window).ok()
        }).flatten();
        let property = |key: &windows::Win32::Foundation::PROPERTYKEY| -> Option<String> {
            let store = store.as_ref()?;
            unsafe {
                let mut value = store.GetValue(key).ok()?;
                let text = PropVariantToStringAlloc(&value);
                let _ = PropVariantClear(&mut value);
                let text = text.ok()?;
                let string = text.to_string().ok();
                CoTaskMemFree(Some(text.0.cast()));
                string
            }
        };
        // Check only the window's own relaunch flags. The shared browser process
        // command line cannot distinguish an installed site from normal tabs.
        if browser == BrowserType::Edge && property(&PKEY_AppUserModel_RelaunchCommand)
            .as_deref().is_some_and(edge_app_command) {
            return None;
        }
        let app_id = property(&PKEY_AppUserModel_ID);
        let handle = window.0 as isize;
        Some(BrowserWindow { browser, app_id, title: read_window_title(handle), pid, handle })
    }).collect())
}

#[derive(Serialize)]
pub struct WindowChoice {
    id: String,
    title: String,
    app_id: Option<String>,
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
    for window in windows.iter().filter(|window| window.browser == target.browser && is_profile_window(window)) {
        match match_window_profile(profiles, window) {
            Some(index) if profiles[index].id == target.id => confirmed.push(window),
            Some(_) => {}
            None => unknown.push(window),
        }
    }
    (confirmed, unknown)
}

pub fn open_or_choose(profiles: &[BrowserProfile], target: &BrowserProfile) -> Result<OpenAction, String> {
    let windows = browser_windows().ok_or("无法检查当前浏览器窗口")?;
    route_profile(&windows, profiles, target, focus_window)
}

fn route_profile(
    windows: &[BrowserWindow], profiles: &[BrowserProfile], target: &BrowserProfile,
    focus: impl FnOnce(&BrowserWindow) -> Result<(), String>,
) -> Result<OpenAction, String> {
    let (confirmed, _) = candidates(windows, profiles, target);
    match confirmed.as_slice() {
        [] => Ok(OpenAction::Launch),
        [window] => {
            focus(window)?;
            Ok(OpenAction::Focused)
        }
        _ => Ok(OpenAction::Choose {
            confirmed: true,
            windows: confirmed.into_iter().map(|window| WindowChoice {
                id: window_id(window),
                title: window.title.clone(),
                app_id: window.app_id.clone(),
            }).collect(),
        }),
    }
}

pub fn focus_selected(
    profiles: &[BrowserProfile], target: &BrowserProfile, id: &str, _allow_unconfirmed: bool,
) -> Result<(), String> {
    let windows = browser_windows().ok_or("无法检查当前浏览器窗口")?;
    let (confirmed, _) = candidates(&windows, profiles, target);
    let window = confirmed.into_iter()
        .find(|window| window_id(window) == id)
        .ok_or("该窗口已关闭或归属已改变，请重新选择")?;
    focus_window(window)
}

#[cfg(windows)]
fn read_window_title(handle: isize) -> String {
    use windows::Win32::{Foundation::HWND, UI::WindowsAndMessaging::{GetWindowTextLengthW, GetWindowTextW}};
    let hwnd = HWND(handle as _);
    let capacity = (unsafe { GetWindowTextLengthW(hwnd) }.max(0) as usize + 1).clamp(512, 32768);
    let mut text = vec![0u16; capacity];
    let length = unsafe { GetWindowTextW(hwnd, &mut text) };
    if length > 0 { String::from_utf16_lossy(&text[..length as usize]) } else { "无标题窗口".into() }
}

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
    fn edge_installed_app_does_not_pollute_status_or_window_picker() {
        let profile = |id: &str, name: &str| BrowserProfile {
            id: id.into(), name: name.into(), browser: BrowserType::Edge,
            user_email: None, avatar_icon: None, path: format!("User Data/{id}"),
        };
        let profiles = [profile("Default", "个人"), profile("Profile 2", "小号"), profile("Profile_大号", "大号")];
        let window = |handle, id: &str, title: &str| BrowserWindow {
            browser: BrowserType::Edge, app_id: Some(id.into()), title: title.into(), pid: 123, handle,
        };
        let mut windows = vec![
            window(1, "MSEdge._crx_example", "WhatsApp 网页版"),
            window(2, "MSEdgeBeta._CRX_store.UserData.Default", "店小秘"),
            window(3, "_crx_other", ""),
        ];
        assert_eq!(classify_windows(&profiles, &windows), vec![RunningStatus::NoWindow; 3]);
        for profile in &profiles {
            let (known, unknown) = candidates(&windows, &profiles, profile);
            assert!(known.is_empty() && unknown.is_empty());
        }
        windows.push(window(4, "MSEdge", "首页 - Microsoft Edge"));
        windows.push(window(5, "MSEdge._crx_sample", "订单 - 大号 - Microsoft Edge Beta"));
        assert_eq!(classify_windows(&profiles, &windows), vec![RunningStatus::Running, RunningStatus::NoWindow, RunningStatus::Running]);
        let (known, unknown) = candidates(&windows, &profiles, &profiles[1]);
        assert!(known.is_empty() && unknown.is_empty());
        let (known, unknown) = candidates(&windows, &profiles, &profiles[2]);
        assert_eq!(known.iter().map(|w| w.handle).collect::<Vec<_>>(), [5]);
        assert!(unknown.is_empty());
    }

    #[test]
    fn edge_installed_app_route_only_target_windows() {
        let profile = |id: &str| BrowserProfile {
            id: id.into(), name: id.into(), browser: BrowserType::Edge, user_email: None,
            avatar_icon: None, path: format!("User Data/{id}"),
        };
        let profiles = [profile("Default"), profile("Profile_大号"), profile("Profile 2")];
        let app = |handle, id: Option<&str>, title: &str| BrowserWindow {
            browser: BrowserType::Edge, app_id: id.map(str::to_owned), title: title.into(), pid: 9, handle,
        };
        let mut windows = vec![
            app(1, Some("MSEdge._crx_example"), "WhatsApp 网页版"),
            app(2, None, "未知窗口"),
            app(3, Some("MSEdge.UserData.Profile2"), "其他账号 - Microsoft Edge"),
            app(4, Some("MSEdge"), "个人 - Microsoft Edge"),
        ];
        let target = &profiles[1];
        let result = route_profile(&windows, &profiles, target, |_| panic!("foreign focus")).unwrap();
        assert!(matches!(result, OpenAction::Launch));
        windows.push(app(5, None, "订单 - 大号 - Microsoft Edge Beta"));
        let named = BrowserProfile { name: "大号".into(), ..target.clone() };
        let profiles = [profiles[0].clone(), named, profiles[2].clone()];
        let target = &profiles[1];
        let result = route_profile(&windows, &profiles, target, |w| { assert_eq!(w.handle, 5); Ok(()) }).unwrap();
        assert!(matches!(result, OpenAction::Focused));
        windows.push(app(6, Some("MSEdge.UserData.Profile_大号"), "第二个窗口"));
        let result = route_profile(&windows, &profiles, target, |_| panic!("premature focus")).unwrap();
        let OpenAction::Choose { confirmed, windows } = result else { panic!("picker missing") };
        assert!(confirmed);
        assert_eq!(windows.iter().map(|w| w.id.as_str()).collect::<Vec<_>>(), ["9:5", "9:6"]);
    }

    #[test]
    fn edge_installed_app_command_flags_only() {
        assert!(edge_app_command(r#""C:\Program Files\Edge\msedge_proxy.exe" --profile-directory=Default --app-id=abcd"#));
        assert!(edge_app_command(r#"msedge.exe "--APP=https://example.com""#));
        assert!(!edge_app_command("msedge.exe --profile-directory=Default https://example.com/?q=--app-id=abcd"));
        assert!(!edge_app_command("msedge.exe --app-user-model-id=foo"));
        assert!(!edge_app_command(""));
    }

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
            browser: BrowserType::Edge, app_id: app_id.map(str::to_owned), title: String::new(), pid: 1, handle,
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

    #[test]
    fn distinguishes_custom_chinese_edge_profiles() {
        let profile = |id: &str, name: &str| BrowserProfile {
            id: id.into(), name: name.into(), browser: BrowserType::Edge,
            user_email: None, avatar_icon: None, path: format!("User Data/{id}"),
        };
        let mut profiles = [
            profile("Default", "个人"), profile("Profile 2", "小号"),
            profile("Profile_主账号", "主账号"), profile("Profile_大号", "大号"),
        ];
        let window = |handle, app_id: &str, title: &str| BrowserWindow {
            browser: BrowserType::Edge, app_id: Some(app_id.into()), title: title.into(),
            pid: 1, handle,
        };
        let windows = [
            window(1, "MSEdge", "首页 - Microsoft Edge"),
            window(2, "MSEdge.UserData.Profile2", "首页 - 小号 - Microsoft Edge"),
            window(3, "MSEdge.UserData.Profile", "订单 - 主账号 - Microsoft Edge Beta"),
            window(4, "MSEdge.OpaqueId", "店小秘--全部订单 和另外 2 个页面 - 大号 - Microsoft Edge Beta"),
        ];
        assert_eq!(classify_windows(&profiles, &windows), vec![RunningStatus::Running; 4]);
        for index in [2, 3] {
            let (confirmed, unknown) = candidates(&windows, &profiles, &profiles[index]);
            assert_eq!(confirmed.iter().map(|w| w.handle).collect::<Vec<_>>(), [index as isize + 1]);
            assert!(unknown.is_empty());
        }
        assert_eq!(match_window_profile(&profiles, &window(5, "MSEdge.UserData.Profile_大号", "")), Some(3));
        assert_eq!(match_window_profile(&profiles, &window(6, "MSEdge.UserData.Profile", "订单 - Microsoft Edge Beta")), None);
        assert_eq!(match_window_profile(&profiles, &window(7, "MSEdge._crx_sample", "WhatsApp 网页版")), None);
        assert_eq!(match_window_profile(&profiles, &window(8, "MSEdge._crx_sample", "关于版本 和另外 2 个页面 - 大号 - Microsoft Edge Beta")), Some(3));
        assert_eq!(match_window_profile(&profiles, &window(9, "MSEdge.OpaqueId", "关于版本\u{200e}\u{00a0}-\u{00a0}大号\u{200f} – Microsoft Edge Beta\u{200e}")), Some(3));
        assert_eq!(match_window_profile(&profiles, &window(10, "MSEdge.OpaqueId", "关于版本 - 小号 - Microsoft Edge Beta")), Some(1));
        assert_eq!(match_window_profile(&profiles, &window(11, "MSEdge", "关于版本 - 大号 - Microsoft Edge Beta")), Some(3));
        assert_eq!(match_window_profile(&profiles, &window(12, "MSEdge.OpaqueId", "关于版本 - 超级大号 - Microsoft Edge Beta")), None);
        assert_eq!(match_window_profile(&profiles, &window(13, "MSEdge.OpaqueId", "关于版本 - 大号 - Fake Microsoft Edge Beta")), None);
        assert_eq!(match_window_profile(&profiles, &window(14, "MSEdge.OpaqueId", "关于版本 - 大号- Microsoft Edge Beta")), Some(3));
        profiles[2].name = "大号".into();
        assert_eq!(match_window_profile(&profiles, &windows[3]), None);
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

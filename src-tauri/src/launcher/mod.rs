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

/// Launch a browser profile.
pub fn launch_profile(profile: &BrowserProfile) -> Result<(), String> {
    launch_with_page(profile, None)
}

pub fn open_bookmark_manager(profile: &BrowserProfile) -> Result<(), String> {
    let page = match profile.browser {
        BrowserType::Chrome => "chrome://bookmarks/",
        BrowserType::Edge => "edge://favorites/",
    };
    launch_with_page(profile, Some(page))
}

fn launch_with_page(profile: &BrowserProfile, page: Option<&str>) -> Result<(), String> {
    let executable = get_browser_path(&profile.browser)
        .ok_or_else(|| format!("Browser executable not found for {:?}", profile.browser))?;
    Command::new(&executable)
        .arg(format!("--profile-directory={}", profile.id))
        .args(page)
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


/// Create a browser shortcut on the desktop or in the Start menu for manual pinning.
pub fn create_profile_shortcut(profile: &BrowserProfile, for_taskbar: bool) -> Result<(), String> {
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        use std::sync::Mutex;

        static SHORTCUT_WRITE: Mutex<()> = Mutex::new(());
        let _guard = SHORTCUT_WRITE.lock().map_err(|_| "无法获取快捷方式写入锁")?;
        let executable = get_browser_path(&profile.browser)
            .ok_or_else(|| format!("找不到 {:?} 的安装位置", profile.browser))?;
        let powershell = std::env::var_os("SystemRoot")
            .map(PathBuf::from)
            .ok_or("无法定位 Windows 系统目录")?
            .join("System32/WindowsPowerShell/v1.0/powershell.exe");
        let output = Command::new(powershell)
            .creation_flags(0x08000000) // CREATE_NO_WINDOW
            .args([
                "-NoProfile",
                "-NonInteractive",
                "-Command",
                include_str!("shortcut.ps1"),
            ])
            .env("MPROFILE_SHORTCUT_EXE", executable)
            .env("MPROFILE_SHORTCUT_PROFILE", &profile.id)
            .env("MPROFILE_SHORTCUT_NAME", &profile.name)
            .env("MPROFILE_SHORTCUT_BROWSER", format!("{:?}", profile.browser))
            .env(
                "MPROFILE_SHORTCUT_START_MENU",
                if for_taskbar { "1" } else { "0" },
            )
            .output()
            .map_err(|e| format!("无法运行快捷方式创建程序：{e}"))?;
        if !output.status.success() {
            return Err(format!("无法保存快捷方式（退出状态 {}）", output.status));
        }
        Ok(())
    }

    #[cfg(not(target_os = "windows"))]
    {
        let _ = (profile, for_taskbar);
        Err("此功能需要 Windows".into())
    }
}

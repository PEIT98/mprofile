#[cfg(windows)]
fn run_startup(mode: &str) -> Result<bool, String> {
    use std::{os::windows::process::CommandExt, process::Command};

    let exe = std::env::current_exe().map_err(|error| error.to_string())?;
    let powershell = std::env::var_os("SystemRoot")
        .map(std::path::PathBuf::from)
        .ok_or("无法定位 Windows 系统目录")?
        .join("System32/WindowsPowerShell/v1.0/powershell.exe");
    let output = Command::new(powershell)
        .args(["-NoProfile", "-NonInteractive", "-Command", r#"
            $ErrorActionPreference = 'Stop'
            $path = 'Software\Microsoft\Windows\CurrentVersion\Run'
            $name = 'mprofile'
            $root = [Microsoft.Win32.Registry]::CurrentUser
            if ($env:MPROFILE_STARTUP_MODE -eq 'read') {
                $key = $root.OpenSubKey($path)
                if ($null -eq $key) { exit 0 }
                try {
                    if ($null -ne $key.GetValue($name)) { 'enabled' }
                } finally { $key.Dispose() }
            } else {
                $key = $root.CreateSubKey($path)
                try {
                    if ($env:MPROFILE_STARTUP_MODE -eq 'enable') {
                        $key.SetValue($name, ([string][char]34 + $env:MPROFILE_STARTUP_EXE + [char]34))
                    } else {
                        $key.DeleteValue($name, $false)
                    }
                } finally { $key.Dispose() }
            }
        "#])
        .env("MPROFILE_STARTUP_MODE", mode)
        .env("MPROFILE_STARTUP_EXE", exe)
        .creation_flags(0x08000000)
        .output()
        .map_err(|error| error.to_string())?;
    if !output.status.success() {
        return Err("无法访问 Windows 启动项，请检查当前账户权限。".into());
    }
    Ok(String::from_utf8_lossy(&output.stdout).trim() == "enabled")
}

#[tauri::command]
pub async fn get_launch_at_login() -> Result<bool, String> {
    #[cfg(windows)]
    return tauri::async_runtime::spawn_blocking(|| run_startup("read"))
        .await.map_err(|error| error.to_string())?;
    #[cfg(not(windows))]
    Ok(false)
}

#[tauri::command]
pub async fn set_launch_at_login(enabled: bool) -> Result<(), String> {
    #[cfg(windows)]
    return tauri::async_runtime::spawn_blocking(move || {
        run_startup(if enabled { "enable" } else { "disable" }).map(|_| ())
    }).await.map_err(|error| error.to_string())?;
    #[cfg(not(windows))]
    {
        let _ = enabled;
        Err("仅 Windows 桌面版支持开机自启".into())
    }
}

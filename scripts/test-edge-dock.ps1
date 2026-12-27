$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes, System.Windows.Forms
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class DockWindow {
    [StructLayout(LayoutKind.Sequential)]
    public struct Rect { public int Left, Top, Right, Bottom; }
    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    public static extern IntPtr FindWindow(IntPtr className, string title);
    [DllImport("user32.dll")]
    public static extern bool IsWindowVisible(IntPtr hwnd);
    [DllImport("user32.dll")]
    public static extern bool GetWindowRect(IntPtr hwnd, out Rect rect);
    [DllImport("user32.dll")]
    public static extern bool GetClientRect(IntPtr hwnd, out Rect rect);
    [DllImport("user32.dll")]
    public static extern uint GetDpiForWindow(IntPtr hwnd);
    [DllImport("user32.dll")]
    public static extern bool SetCursorPos(int x, int y);
    [DllImport("user32.dll")]
    public static extern bool MoveWindow(IntPtr hwnd, int x, int y, int width, int height, bool repaint);
    [DllImport("user32.dll")]
    public static extern int GetWindowLong(IntPtr hwnd, int index);
}
'@

function Wait-Until($condition, [string] $failure) {
    $deadline = (Get-Date).AddSeconds(50)
    do {
        if (& $condition) { return }
        Start-Sleep -Milliseconds 150
    } while ((Get-Date) -lt $deadline)
    $current = [DockWindow]::FindWindow([IntPtr]::Zero, 'mprofile · 浏览器多开管理')
    $rect = [DockWindow+Rect]::new()
    [void][DockWindow]::GetWindowRect($current, [ref] $rect)
    Write-Host "Main window: $current, visible: $([DockWindow]::IsWindowVisible($current)), rect: $($rect.Left), $($rect.Top), $($rect.Right), $($rect.Bottom)"
    if (Test-Path $positionPath) { Write-Host (Get-Content $positionPath -Raw) }
    throw $failure
}

function Find-Control([IntPtr] $window, [string] $name, $type) {
    $element = [System.Windows.Automation.AutomationElement]
    $scope = [System.Windows.Automation.TreeScope]::Descendants
    $conditions = [System.Windows.Automation.Condition[]]@(
        [System.Windows.Automation.PropertyCondition]::new($element::NameProperty, $name),
        [System.Windows.Automation.PropertyCondition]::new($element::ControlTypeProperty, $type)
    )
    $predicate = [System.Windows.Automation.AndCondition]::new($conditions)
    $root = $element::FromHandle($window)
    $control = $root.FindFirst($scope, $predicate)
    if ($null -ne $control) { return $control }
}

$positionPath = Join-Path $env:APPDATA 'com.mprofile.app\dock-position.json'
$app = Start-Process src-tauri/target/release/mprofile.exe -PassThru
try {
    Wait-Until {
        $app.Refresh()
        if ($app.HasExited) { throw "mprofile exited with code $($app.ExitCode)." }
        $app.MainWindowHandle -ne [IntPtr]::Zero
    } 'Main window was not found.'
    $main = $app.MainWindowHandle
    $types = [System.Windows.Automation.ControlType]
    Wait-Until { $null -ne (Find-Control $main '设置' $types::Button) } 'Settings button was not found.'
    $dpi = [DockWindow]::GetDpiForWindow($main) / 96.0
    $before = [DockWindow+Rect]::new()
    $client = [DockWindow+Rect]::new()
    [void][DockWindow]::GetWindowRect($main, [ref] $before)
    [void][DockWindow]::GetClientRect($main, [ref] $client)
    $frame = $before.Right - $before.Left - $client.Right
    $available = [System.Windows.Forms.Screen]::FromHandle($main).WorkingArea.Width - $frame
    $profileWidth = [Math]::Round(420 * $dpi)
    $orderWidth = [Math]::Min([double]$available, [Math]::Round(1400 * $dpi))
    if ([Math]::Abs($client.Right - $profileWidth) -gt 1) { throw "Unexpected startup width: $($client.Right)" }
    function Select-Workspace([string] $name) {
        Wait-Until { $null -ne (Find-Control $main $name $types::Button) } "Workspace button not found: $name"
        $tab = Find-Control $main $name $types::Button
        $pattern = $null
        if ($tab.TryGetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern, [ref] $pattern)) {
            $pattern.Invoke()
        } else {
            $tab.GetCurrentPattern([System.Windows.Automation.TogglePattern]::Pattern).Toggle()
        }
    }
    Select-Workspace '订单查询'
    Wait-Until {
        $rect = [DockWindow+Rect]::new()
        [DockWindow]::GetClientRect($main, [ref] $rect) -and [Math]::Abs($rect.Right - $orderWidth) -le 1
    } "Order view did not resize to $orderWidth."
    Select-Workspace '浏览器配置'
    Wait-Until {
        $rect = [DockWindow+Rect]::new()
        $after = [DockWindow+Rect]::new()
        [DockWindow]::GetClientRect($main, [ref] $rect) -and [Math]::Abs($rect.Right - $profileWidth) -le 1 -and
            [DockWindow]::GetWindowRect($main, [ref] $after) -and $after.Left -eq $before.Left -and $after.Top -eq $before.Top
    } 'Returning to profiles did not restore the profile width and position.'
    Write-Host "Verified workspace widths: $profileWidth -> $orderWidth -> $profileWidth."
    $settings = Find-Control $main '设置' $types::Button
    $settings.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke()
    Wait-Until { $null -ne (Find-Control $main '贴边自动隐藏' $types::CheckBox) } 'Dock checkbox was not found.'
    if ($env:MPROFILE_DOCK_ONLY -ne '1') {
    $startup = Find-Control $main '开机自启' $types::CheckBox
    if ($null -eq $startup) { throw 'Startup checkbox was not found.' }
    $startupToggle = $startup.GetCurrentPattern([System.Windows.Automation.TogglePattern]::Pattern)
    $runKey = 'HKEY_CURRENT_USER\Software\Microsoft\Windows\CurrentVersion\Run'
    $expectedCommand = '"' + (Resolve-Path src-tauri/target/release/mprofile.exe).Path + '"'
    Wait-Until { $startup.Current.IsEnabled } 'Startup checkbox did not finish loading.'
    $startupToggle.Toggle()
    Wait-Until {
        ([Microsoft.Win32.Registry]::GetValue($runKey, 'mprofile', $null)) -eq $expectedCommand
    } 'Windows startup entry was not registered with the correct executable path.'
    Wait-Until { $startup.Current.IsEnabled } 'Startup checkbox stayed disabled.'
    $startupToggle.Toggle()
    Wait-Until {
        $null -eq ([Microsoft.Win32.Registry]::GetValue($runKey, 'mprofile', $null))
    } 'Windows startup entry was not removed.'

    }
    $originalPanel = [DockWindow+Rect]::new()
    [void][DockWindow]::GetWindowRect($main, [ref] $originalPanel)
    $workArea = [System.Windows.Forms.Screen]::PrimaryScreen.WorkingArea
    $restoredTop = [Math]::Min(24, [Math]::Max(0, $workArea.Bottom - ($originalPanel.Bottom - $originalPanel.Top)))

    $toggle = Find-Control $main '贴边自动隐藏' $types::CheckBox
    Wait-Until { $toggle.Current.IsEnabled } 'Dock settings did not finish loading.'
    [void][DockWindow]::SetCursorPos(1, 1)
    $toggle.GetCurrentPattern([System.Windows.Automation.TogglePattern]::Pattern).Toggle()

    $handle = [DockWindow]::FindWindow([IntPtr]::Zero, 'mprofile 贴边触发区')
    if ($handle -eq [IntPtr]::Zero) { throw 'Dock handle was not found.' }
    Start-Sleep -Milliseconds 1100
    $unchanged = [DockWindow+Rect]::new()
    [void][DockWindow]::GetWindowRect($main, [ref] $unchanged)
    if (-not [DockWindow]::IsWindowVisible($main) -or [DockWindow]::IsWindowVisible($handle) -or
        $unchanged.Left -ne $originalPanel.Left -or $unchanged.Top -ne $originalPanel.Top) {
        throw 'Checking the feature moved or hid the ordinary window.'
    }
    Write-Host 'Enabling snapping left the floating window untouched.'
    if (-not [DockWindow]::MoveWindow($main, ($workArea.Right - 620 + 120), 24, 620, 510, $true)) {
        throw 'Could not move the panel near the right edge.'
    }
    Wait-Until { [DockWindow]::IsWindowVisible($handle) -and -not [DockWindow]::IsWindowVisible($main) } 'Dock did not collapse after crossing the right edge by 120px.'
    for ($cycle = 1; $cycle -le 2; $cycle++) {
        $bounds = [DockWindow+Rect]::new()
        if (-not [DockWindow]::GetWindowRect($handle, [ref] $bounds)) { throw 'Dock bounds are unavailable.' }
        [void][DockWindow]::SetCursorPos([int](($bounds.Left + $bounds.Right) / 2), [int](($bounds.Top + $bounds.Bottom) / 2))
        Wait-Until { [DockWindow]::IsWindowVisible($main) -and -not [DockWindow]::IsWindowVisible($handle) } "Dock did not open in cycle $cycle."
        [void][DockWindow]::SetCursorPos(1, 1)
        Wait-Until { [DockWindow]::IsWindowVisible($handle) -and -not [DockWindow]::IsWindowVisible($main) } "Dock did not collapse in cycle $cycle."
    }
    Write-Host 'Dock opened and collapsed twice.'

    [void][DockWindow]::GetWindowRect($handle, [ref] $bounds)
    [void][DockWindow]::SetCursorPos([int](($bounds.Left + $bounds.Right) / 2), [int](($bounds.Top + $bounds.Bottom) / 2))
    Wait-Until { [DockWindow]::IsWindowVisible($main) } 'Dock did not reopen for the snap test.'
    if (([DockWindow]::GetWindowLong($main, -20) -band 8) -eq 0) { throw 'Expanded panel is not topmost.' }
    $panel = [DockWindow+Rect]::new()
    [void][DockWindow]::GetWindowRect($main, [ref] $panel)
    if (-not [DockWindow]::MoveWindow($main, ($workArea.Left - 120), 24, ($panel.Right - $panel.Left), 510, $true)) {
        throw 'Could not move dock to the left edge.'
    }
    [void][DockWindow]::SetCursorPos(1, 1)
    Wait-Until {
        $edge = [DockWindow+Rect]::new()
        [DockWindow]::IsWindowVisible($handle) -and
            [DockWindow]::GetWindowRect($handle, [ref] $edge) -and $edge.Left -eq 0
    } 'Dock did not snap after crossing the left edge by 120px.'
    [void][DockWindow]::GetWindowRect($handle, [ref] $bounds)
    [void][DockWindow]::SetCursorPos([int](($bounds.Left + $bounds.Right) / 2), [int](($bounds.Top + $bounds.Bottom) / 2))
    Wait-Until {
        $actual = [DockWindow+Rect]::new()
        [DockWindow]::IsWindowVisible($main) -and
            [DockWindow]::GetWindowRect($main, [ref] $actual) -and $actual.Left -eq 0 -and $actual.Top -eq 24
    } 'Dock did not reopen at the chosen height on the left.'
    Write-Host 'Expanded dock is topmost and reopens at the chosen left-edge position.'

    if (Test-Path $positionPath) { Write-Host (Get-Content $positionPath -Raw) }
    Stop-Process -Id $app.Id
    $app.WaitForExit()
    Start-Sleep -Milliseconds 1500
    [void][DockWindow]::SetCursorPos(($workArea.Right - 1), ($workArea.Bottom - 1))
    $app = Start-Process src-tauri/target/release/mprofile.exe -PassThru
    Wait-Until {
        $handle = [DockWindow]::FindWindow([IntPtr]::Zero, 'mprofile 贴边触发区')
        $edge = [DockWindow+Rect]::new()
        [DockWindow]::IsWindowVisible($handle) -and
            [DockWindow]::GetWindowRect($handle, [ref] $edge) -and $edge.Left -eq 0
    } 'Dock did not restore the saved left edge after restarting.'
    $handle = [DockWindow]::FindWindow([IntPtr]::Zero, 'mprofile 贴边触发区')
    $main = [DockWindow]::FindWindow([IntPtr]::Zero, 'mprofile · 浏览器多开管理')
    [void][DockWindow]::GetWindowRect($handle, [ref] $bounds)
    [void][DockWindow]::SetCursorPos([int](($bounds.Left + $bounds.Right) / 2), [int](($bounds.Top + $bounds.Bottom) / 2))
    Wait-Until {
        $actual = [DockWindow+Rect]::new()
        [DockWindow]::IsWindowVisible($main) -and
            [DockWindow]::GetWindowRect($main, [ref] $actual) -and $actual.Left -eq 0 -and $actual.Top -eq $restoredTop
    } 'Dock did not restore the saved vertical position after restarting.'
    Write-Host 'Docked position restored.'
    $floatX = [int](($workArea.Width - ($originalPanel.Right - $originalPanel.Left)) / 2)
    $floatX = [Math]::Max(40, $floatX)
    if (-not [DockWindow]::MoveWindow($main, $floatX, 0, 620, 510, $true)) {
        throw 'Could not detach the panel.'
    }
    [void][DockWindow]::SetCursorPos(1, 1)
    Start-Sleep -Milliseconds 1350
    $floating = [DockWindow+Rect]::new()
    [void][DockWindow]::GetWindowRect($main, [ref] $floating)
    if (-not [DockWindow]::IsWindowVisible($main) -or [DockWindow]::IsWindowVisible($handle) -or
        $floating.Left -ne $floatX -or $floating.Top -ne 0 -or ([DockWindow]::GetWindowLong($main, -20) -band 8) -ne 0) {
        throw 'Detached panel was moved, hidden or left topmost.'
    }
    if (Test-Path $positionPath) { Write-Host (Get-Content $positionPath -Raw) }
    Stop-Process -Id $app.Id
    $app.WaitForExit()
    Start-Sleep -Milliseconds 1500
    $app = Start-Process src-tauri/target/release/mprofile.exe -PassThru
    Wait-Until {
        $main = [DockWindow]::FindWindow([IntPtr]::Zero, 'mprofile · 浏览器多开管理')
        $actual = [DockWindow+Rect]::new()
        [DockWindow]::IsWindowVisible($main) -and [DockWindow]::GetWindowRect($main, [ref] $actual) -and
            $actual.Left -eq $floatX -and $actual.Top -eq 0
    } 'Detached panel was not restored in its saved position.'
    Start-Sleep -Milliseconds 1150
    $main = [DockWindow]::FindWindow([IntPtr]::Zero, 'mprofile · 浏览器多开管理')
    $handle = [DockWindow]::FindWindow([IntPtr]::Zero, 'mprofile 贴边触发区')
    if (-not [DockWindow]::IsWindowVisible($main) -or [DockWindow]::IsWindowVisible($handle)) {
        throw 'Floating window collapsed after restarting.'
    }
    Write-Host 'Restored floating state after restart and remained visible away from edges.'
} finally {
    if (-not $app.HasExited) { Stop-Process -Id $app.Id }
}

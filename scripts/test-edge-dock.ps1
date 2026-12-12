$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes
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
    public static extern bool SetCursorPos(int x, int y);
}
'@

function Wait-Until($condition, [string] $failure) {
    $deadline = (Get-Date).AddSeconds(25)
    do {
        if (& $condition) { return }
        Start-Sleep -Milliseconds 150
    } while ((Get-Date) -lt $deadline)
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
    $settings = Find-Control $main '设置' $types::Button
    $settings.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke()
    Wait-Until { $null -ne (Find-Control $main '右侧贴边自动隐藏' $types::CheckBox) } 'Dock checkbox was not found.'
    $toggle = Find-Control $main '右侧贴边自动隐藏' $types::CheckBox
    [void][DockWindow]::SetCursorPos(1, 1)
    $toggle.GetCurrentPattern([System.Windows.Automation.TogglePattern]::Pattern).Toggle()

    $handle = [DockWindow]::FindWindow([IntPtr]::Zero, 'mprofile 贴边触发区')
    if ($handle -eq [IntPtr]::Zero) { throw 'Dock handle was not found.' }
    Wait-Until { [DockWindow]::IsWindowVisible($handle) -and -not [DockWindow]::IsWindowVisible($main) } 'Dock did not initially collapse.'
    for ($cycle = 1; $cycle -le 2; $cycle++) {
        $bounds = [DockWindow+Rect]::new()
        if (-not [DockWindow]::GetWindowRect($handle, [ref] $bounds)) { throw 'Dock bounds are unavailable.' }
        [void][DockWindow]::SetCursorPos([int](($bounds.Left + $bounds.Right) / 2), [int](($bounds.Top + $bounds.Bottom) / 2))
        Wait-Until { [DockWindow]::IsWindowVisible($main) -and -not [DockWindow]::IsWindowVisible($handle) } "Dock did not open in cycle $cycle."
        [void][DockWindow]::SetCursorPos(1, 1)
        Wait-Until { [DockWindow]::IsWindowVisible($handle) -and -not [DockWindow]::IsWindowVisible($main) } "Dock did not collapse in cycle $cycle."
    }
    Write-Host 'Dock opened and collapsed twice.'
} finally {
    if (-not $app.HasExited) { Stop-Process -Id $app.Id }
}

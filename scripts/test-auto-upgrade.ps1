# Run on an isolated Windows CI runner, never on the user's computer.
param(
    [Parameter(Mandatory = $true)][string]$Installer,
    [Parameter(Mandatory = $true)][string]$Version
)
$ErrorActionPreference = 'Stop'
$root = Join-Path $env:RUNNER_TEMP ("mprofile-upgrade-" + [guid]::NewGuid().ToString('N'))
$installDir = Join-Path $root 'installed'
$exe = Join-Path $installDir 'mprofile.exe'
$previousInstaller = Join-Path $root 'mprofile_0.1.24_x64-setup.exe'
$uninstallKey = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\mprofile'
$runKey = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run'
$marker = Join-Path $env:LOCALAPPDATA ('com.mprofile.app\upgrade-test-' + [guid]::NewGuid().ToString('N') + '.txt')
$oldRunValue = (Get-ItemProperty -LiteralPath $runKey -Name 'mprofile' -ErrorAction SilentlyContinue).mprofile
$setup = $null
$oldApp = $null
$ownsInstall = $false

function Wait-Setup([System.Diagnostics.Process]$process, [string]$description) {
    if (-not $process.WaitForExit(120000)) {
        Stop-Process -Id $process.Id -Force -ErrorAction SilentlyContinue
        throw "$description did not complete without user interaction."
    }
    $process.Refresh()
    if ($process.ExitCode -ne 0) { throw "$description exited with $($process.ExitCode)." }
}

if (Test-Path -LiteralPath $uninstallKey) {
    throw 'Upgrade test requires a clean CI runner with no installed mprofile.'
}
try {
    New-Item -ItemType Directory -Path $root -Force | Out-Null
    gh release download v0.1.24-zh --repo $env:GITHUB_REPOSITORY --pattern 'mprofile_0.1.24_x64-setup.exe' --dir $root
    if ($LASTEXITCODE -ne 0) { throw 'Unable to download the previous release.' }
    # /D must be the final argument. Exercise restoration of a non-default path.
    $setup = Start-Process -FilePath $previousInstaller -ArgumentList @('/S', '/NS', "/D=$installDir") -PassThru
    $ownsInstall = $true
    Wait-Setup $setup 'Previous version installation'
    if ((Get-ItemProperty -LiteralPath $uninstallKey).DisplayVersion -ne '0.1.24') {
        throw 'Expected previous version 0.1.24.'
    }
    if (-not (Test-Path -LiteralPath $exe -PathType Leaf)) { throw 'Previous executable not installed.' }

    $runValue = '"' + $exe + '"'
    if (-not (Test-Path -LiteralPath $runKey)) { New-Item -Path $runKey | Out-Null }
    Set-ItemProperty -LiteralPath $runKey -Name 'mprofile' -Value $runValue
    New-Item -ItemType Directory -Path (Split-Path -Parent $marker) -Force | Out-Null
    Set-Content -LiteralPath $marker -Value 'preserve existing application data'
    $oldApp = Start-Process -FilePath $exe -PassThru
    Start-Sleep -Seconds 4
    $oldApp.Refresh()
    if ($oldApp.HasExited) { throw 'Previous app did not stay running.' }

    # No command-line flags: equivalent to double-clicking the new installer.
    $setup = Start-Process -FilePath $Installer -PassThru
    Wait-Setup $setup 'Automatic in-place upgrade'

    $installed = Get-ItemProperty -LiteralPath $uninstallKey
    if ($installed.DisplayVersion -ne $Version) { throw 'Installed version did not change.' }
    if ($installed.InstallLocation.Trim('"') -ne $installDir) { throw 'Upgrade changed the install location.' }
    $builtExe = (Resolve-Path 'src-tauri/target/release/mprofile.exe').Path
    if ((Get-FileHash -LiteralPath $exe).Hash -ne (Get-FileHash -LiteralPath $builtExe).Hash) {
        throw 'The installed executable does not match the newly built version.'
    }
    if ((Get-ItemProperty -LiteralPath $runKey -Name 'mprofile').mprofile -ne $runValue) {
        throw 'Upgrade removed or changed the login startup entry.'
    }
    if ((Get-Content -LiteralPath $marker -Raw).Trim() -ne 'preserve existing application data') {
        throw 'Upgrade did not preserve application data.'
    }
    $oldApp.Refresh()
    if (-not $oldApp.HasExited) { throw 'The previous app was not closed before replacement.' }
    $deadline = (Get-Date).AddSeconds(45)
    do {
        $restarted = @(Get-Process -Name 'mprofile' -ErrorAction SilentlyContinue |
            Where-Object { $_.Id -ne $oldApp.Id -and $_.Path -eq $exe })
        if ($restarted.Count -gt 0) { break }
        Start-Sleep -Milliseconds 500
    } while ((Get-Date) -lt $deadline)
    if ($restarted.Count -eq 0) { throw 'Updated app did not automatically reopen.' }
    Write-Host 'Verified unattended upgrade, unchanged installation path, startup entry, data, executable and automatic relaunch.'
} finally {
    if ($setup -and -not $setup.HasExited) {
        Stop-Process -Id $setup.Id -Force -ErrorAction SilentlyContinue
    }
    Get-Process -Name 'mprofile' -ErrorAction SilentlyContinue |
        Where-Object { $_.Path -eq $exe } |
        Stop-Process -Force -ErrorAction SilentlyContinue
    if ($ownsInstall -and (Test-Path -LiteralPath (Join-Path $installDir 'uninstall.exe'))) {
        Start-Process -FilePath (Join-Path $installDir 'uninstall.exe') -ArgumentList '/S' -Wait
    }
    if ($null -ne $oldRunValue) {
        Set-ItemProperty -LiteralPath $runKey -Name 'mprofile' -Value $oldRunValue
    } else {
        Remove-ItemProperty -LiteralPath $runKey -Name 'mprofile' -ErrorAction SilentlyContinue
    }
    Remove-Item -LiteralPath $marker -Force -ErrorAction SilentlyContinue
    Remove-Item -LiteralPath $root -Recurse -Force -ErrorAction SilentlyContinue
}

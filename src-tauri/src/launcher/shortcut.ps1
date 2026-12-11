$ErrorActionPreference = 'Stop'

$folder = if ($env:MPROFILE_SHORTCUT_START_MENU -eq '1') {
    Join-Path ([Environment]::GetFolderPath('Programs')) 'mprofile'
} else {
    [Environment]::GetFolderPath('DesktopDirectory')
}
if (-not [IO.Path]::IsPathRooted($folder)) {
    throw 'Windows did not return a shortcut folder.'
}
[void][IO.Directory]::CreateDirectory($folder)

$exe = $env:MPROFILE_SHORTCUT_EXE
$arguments = '"--profile-directory=' + $env:MPROFILE_SHORTCUT_PROFILE + '"'
$name = $env:MPROFILE_SHORTCUT_NAME
foreach ($char in [IO.Path]::GetInvalidFileNameChars()) {
    $name = $name.Replace([string]$char, '_')
}
$name = $name.Trim().TrimEnd('.')
if ($name.Length -gt 70) { $name = $name.Substring(0, 70).TrimEnd('.') }

$shell = New-Object -ComObject WScript.Shell
$baseName = $env:MPROFILE_SHORTCUT_BROWSER + ' - ' + $name
for ($index = 1; ; $index++) {
    $suffix = if ($index -gt 1) { " ($index)" } else { '' }
    $path = Join-Path $folder ("$baseName$suffix.lnk")
    if (-not (Test-Path -LiteralPath $path)) {
        $link = $shell.CreateShortcut($path)
        $link.TargetPath = $exe
        $link.Arguments = $arguments
        $link.IconLocation = "$exe,0"
        $link.WorkingDirectory = [IO.Path]::GetDirectoryName($exe)
        $link.Save()
        break
    }
    if (Test-Path -LiteralPath $path -PathType Leaf) {
        $link = $shell.CreateShortcut($path)
        if ($link.TargetPath -ieq $exe -and $link.Arguments -ceq $arguments) { break }
    }
}

if ($env:MPROFILE_SHORTCUT_START_MENU -eq '1') {
    Start-Process explorer.exe -ArgumentList ('/select,"' + $path + '"')
}

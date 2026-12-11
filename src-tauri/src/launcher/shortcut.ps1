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

# Use the Unicode Shell Link interface. WScript.Shell can convert shortcut paths
# to the active ANSI code page when saving.
if (-not ('MprofileShortcuts' -as [type])) {
    Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Runtime.InteropServices.ComTypes;
using System.Text;

public static class MprofileShortcuts
{
    [ComImport, Guid("00021401-0000-0000-C000-000000000046")]
    private class ShellLink { }

    [ComImport, Guid("000214F9-0000-0000-C000-000000000046")]
    [InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IShellLinkW
    {
        void GetPath([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder path, int size, IntPtr data, uint flags);
        void GetIDList(out IntPtr item);
        void SetIDList(IntPtr item);
        void GetDescription(IntPtr text, int size);
        void SetDescription([MarshalAs(UnmanagedType.LPWStr)] string text);
        void GetWorkingDirectory(IntPtr path, int size);
        void SetWorkingDirectory([MarshalAs(UnmanagedType.LPWStr)] string path);
        void GetArguments([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder arguments, int size);
        void SetArguments([MarshalAs(UnmanagedType.LPWStr)] string arguments);
        void GetHotkey(out short hotkey);
        void SetHotkey(short hotkey);
        void GetShowCmd(out int command);
        void SetShowCmd(int command);
        void GetIconLocation(IntPtr path, int size, out int index);
        void SetIconLocation([MarshalAs(UnmanagedType.LPWStr)] string path, int index);
        void SetRelativePath([MarshalAs(UnmanagedType.LPWStr)] string path, uint reserved);
        void Resolve(IntPtr window, uint flags);
        void SetPath([MarshalAs(UnmanagedType.LPWStr)] string path);
    }

    public static bool Matches(string path, string executable, string arguments)
    {
        var link = (IShellLinkW)new ShellLink();
        try {
            ((IPersistFile)link).Load(path, 0);
            var target = new StringBuilder(32768);
            var args = new StringBuilder(32768);
            link.GetPath(target, target.Capacity, IntPtr.Zero, 4); // SLGP_RAWPATH
            link.GetArguments(args, args.Capacity);
            return String.Equals(target.ToString(), executable, StringComparison.OrdinalIgnoreCase)
                && String.Equals(args.ToString(), arguments, StringComparison.Ordinal);
        } catch (COMException) {
            return false;
        } finally {
            Marshal.FinalReleaseComObject(link);
        }
    }

    public static void Save(string path, string executable, string arguments)
    {
        var link = (IShellLinkW)new ShellLink();
        try {
            link.SetPath(executable);
            link.SetArguments(arguments);
            link.SetIconLocation(executable, 0);
            link.SetWorkingDirectory(System.IO.Path.GetDirectoryName(executable));
            ((IPersistFile)link).Save(path, true);
        } finally {
            Marshal.FinalReleaseComObject(link);
        }
    }
}
'@
}
$baseName = $env:MPROFILE_SHORTCUT_BROWSER + ' - ' + $name
for ($index = 1; ; $index++) {
    $suffix = if ($index -gt 1) { " ($index)" } else { '' }
    $path = Join-Path $folder ("$baseName$suffix.lnk")
    if (-not (Test-Path -LiteralPath $path)) {
        [MprofileShortcuts]::Save($path, $exe, $arguments)
        break
    }
    if ((Test-Path -LiteralPath $path -PathType Leaf) -and
        [MprofileShortcuts]::Matches($path, $exe, $arguments)) {
        break
    }
}

if ($env:MPROFILE_SHORTCUT_START_MENU -eq '1') {
    Start-Process explorer.exe -ArgumentList ('/select,"' + $path + '"')
}

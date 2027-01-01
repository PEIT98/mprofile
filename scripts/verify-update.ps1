# Read only public URLs, just as the desktop updater does. No GitHub token required.
param([Parameter(Mandatory)][string]$Version, [string]$Digest, [long]$Size)
$ErrorActionPreference = 'Stop'
$base = 'https://github.com/PEIT98/mprofile/releases'
$tag = "v$Version-zh"
$name = "mprofile_${Version}_x64-setup.exe"
$path = Join-Path $env:RUNNER_TEMP 'public-update.json'
$headers = Join-Path $env:RUNNER_TEMP 'update-response.txt'
function Read-ReleaseFile([string]$Url, [string]$File) {
  $code = curl.exe -sSL --proto '=https' --proto-redir '=https' -A 'mprofile-windows-updater' -H 'Cache-Control: no-cache' --max-time 20 -D $headers -o $File -w '%{http_code}' $Url
  $redirect = Get-Content $headers | Where-Object { $_ -match '^location: https://github.com/PEIT98/mprofile/releases/download/v[0-9.]+-zh/mprofile-update.json\s*$' }
  Write-Host "$Url HTTP $code $redirect"
  return ($LASTEXITCODE -eq 0 -and $code -eq '200')
}
function Test-Manifest([string]$Url) {
  if (!(Read-ReleaseFile $Url $path)) { return $false }
  $r = Get-Content $path -Raw | ConvertFrom-Json
  if ($r.tag_name -cne $tag -or $r.draft -or $r.prerelease) { return $false }
  $a = $r.assets[0]
  if ($a.name -cne $name -or $a.browser_download_url -cne "$base/download/$tag/$name" -or
      $a.digest -cnotmatch '^sha256:[a-f0-9]{64}$' -or $a.size -le 0) { throw 'Unexpected manifest contents' }
  if (!$Digest) {
    $binary = Join-Path $env:RUNNER_TEMP 'release-check.exe'
    if (!(Read-ReleaseFile $a.browser_download_url $binary)) { throw 'Cannot check public installer' }
    $Digest = 'sha256:' + (Get-FileHash -LiteralPath $binary -Algorithm SHA256).Hash.ToLowerInvariant()
    $Size = (Get-Item -LiteralPath $binary).Length
  }
  if ($a.digest -cne $Digest -or $a.size -ne $Size) { throw 'Published manifest does not match installer' }
  Write-Host "Verified $tag $Size bytes $Digest"
  return $true
}
if (Test-Manifest "$base/latest/download/mprofile-update.json") { exit 0 }
if (!(Test-Manifest "$base/download/$tag/mprofile-update.json")) { throw 'Versioned manifest unavailable' }
for ($i = 0; $i -lt 3; $i++) {
  Start-Sleep -Seconds 5
  if (Test-Manifest "$base/latest/download/mprofile-update.json") { exit 0 }
}
throw 'Latest manifest did not resolve to the current installer'

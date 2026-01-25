# bump-version.ps1
# Usage: .\scripts\bump-version.ps1 0.2.0
# Or:    .\scripts\bump-version.ps1 -Version 0.2.0 -Tag

param(
    [Parameter(Mandatory=$true, Position=0)]
    [string]$Version,

    [switch]$Tag  # Also create and push git tag
)

# Validate version format (semver)
if ($Version -notmatch '^\d+\.\d+\.\d+$') {
    Write-Error "Invalid version format. Use semver: X.Y.Z (e.g., 0.2.0)"
    exit 1
}

Write-Host "Updating version to $Version..." -ForegroundColor Cyan

# Update package.json
$packageJson = Get-Content -Path "package.json" -Raw
$packageJson = $packageJson -replace '"version": "[^"]*"', "`"version`": `"$Version`""
Set-Content -Path "package.json" -Value $packageJson -NoNewline
Write-Host "  Updated package.json" -ForegroundColor Green

# Update src-tauri/Cargo.toml (package version only, not dependencies)
$cargoToml = Get-Content -Path "src-tauri/Cargo.toml" -Raw
$cargoToml = $cargoToml -replace '(\[package\][\s\S]*?)version = "[^"]*"', "`$1version = `"$Version`""
Set-Content -Path "src-tauri/Cargo.toml" -Value $cargoToml -NoNewline
Write-Host "  Updated src-tauri/Cargo.toml" -ForegroundColor Green

# Update src-tauri/tauri.conf.json
$tauriConf = Get-Content -Path "src-tauri/tauri.conf.json" -Raw
$tauriConf = $tauriConf -replace '"version": "[^"]*"', "`"version`": `"$Version`""
Set-Content -Path "src-tauri/tauri.conf.json" -Value $tauriConf -NoNewline
Write-Host "  Updated src-tauri/tauri.conf.json" -ForegroundColor Green

# Update Cargo.lock by running cargo update
Push-Location src-tauri
cargo update -p mprofile --quiet 2>$null
Pop-Location
Write-Host "  Updated src-tauri/Cargo.lock" -ForegroundColor Green

Write-Host "`nVersion updated to $Version" -ForegroundColor Green

# Create git tag if requested
if ($Tag) {
    Write-Host "`nCreating git tag v$Version..." -ForegroundColor Cyan

    # Stage version files
    git add package.json src-tauri/Cargo.toml src-tauri/Cargo.lock src-tauri/tauri.conf.json

    # Commit
    git commit -m "chore: bump version to $Version"

    # Create tag
    git tag "v$Version"

    Write-Host "Tag v$Version created." -ForegroundColor Green
    Write-Host "`nTo release, run:" -ForegroundColor Yellow
    Write-Host "  git push && git push origin v$Version" -ForegroundColor White
} else {
    Write-Host "`nNext steps:" -ForegroundColor Yellow
    Write-Host "  git add ."
    Write-Host "  git commit -m 'chore: bump version to $Version'"
    Write-Host "  git tag v$Version"
    Write-Host "  git push && git push origin v$Version"
}

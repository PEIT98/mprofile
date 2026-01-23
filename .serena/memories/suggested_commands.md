# Suggested Commands

## Recent Changes (2026-01-23)
- Export All now supports browser-specific export (Chrome/Edge separately)
- Import All now registers profiles in Local State (shows name + email correctly)
- Export includes `mprofile-meta.json` for metadata preservation

## Development

```bash
# Install dependencies
pnpm install

# Run development server (frontend + backend)
pnpm tauri dev

# Build for production
pnpm tauri build

# Frontend only (for UI work)
pnpm dev

# Preview production build
pnpm preview
```

## Rust Backend

```bash
# Check Rust code
cd src-tauri && cargo check

# Build Rust only
cd src-tauri && cargo build

# Run Rust tests
cd src-tauri && cargo test

# Format Rust code
cd src-tauri && cargo fmt

# Lint Rust code
cd src-tauri && cargo clippy
```

## TypeScript Frontend

```bash
# Type check
npx tsc --noEmit

# No separate lint/format configured - use IDE
```

## Windows System Commands

```bash
# List files
dir
Get-ChildItem (PowerShell)

# Find files
dir /s /b filename
Get-ChildItem -Recurse -Filter "*.tsx"

# Search in files
findstr /s /i "pattern" *.tsx
Select-String -Path "*.tsx" -Pattern "pattern"

# Git commands (same as Unix)
git status
git diff
git log --oneline -10
```

## Release

```powershell
# Bump version only (update 3 files)
.\scripts\bump-version.ps1 0.2.0

# Bump version + create git tag
.\scripts\bump-version.ps1 0.2.0 -Tag

# Push to trigger GitHub Actions release
git push && git push origin v0.2.0
```

## Quick Development Workflow

1. `pnpm tauri dev` - Start dev server
2. Make changes (hot reload for frontend)
3. `cargo fmt && cargo clippy` - Format/lint Rust
4. `pnpm tauri build` - Build release

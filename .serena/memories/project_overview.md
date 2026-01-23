# mprofile - Project Overview

## Purpose
Browser Profile Manager - Desktop app for quickly launching and managing Chrome/Edge browser profiles.

## Tech Stack
- **Frontend**: React 19, TypeScript 5.9, TailwindCSS 4.x, Vite 7.x
- **Backend**: Rust (2021 edition), Tauri 2.0
- **Package Manager**: pnpm
- **Build**: Vite (frontend), Cargo (backend)

$1- Quick profile launch with one click
- Auto-detection of Chrome/Edge profiles
- Browser-specific tabs filtering
- Incognito/private mode support
- Profile export/import (single + bulk per browser)
- Export All / Import All with metadata preservation (mprofile-meta.json)
- System tray integration

$3
```
mprofile/
├── src/                    # React frontend
│   ├── components/         # React components
│   │   ├── BrowserTabs.tsx
│   │   ├── CreateProfileModal.tsx
│   │   ├── ProfileCard.tsx
│   │   ├── ProfileList.tsx
│   │   └── SearchBar.tsx
│   ├── hooks/              # Custom React hooks
│   │   └── useProfiles.ts
│   ├── lib/                # Utilities
│   │   └── tauri.ts
│   ├── types/              # TypeScript types
│   │   └── profile.ts
│   ├── App.tsx             # Main app component
│   ├── main.tsx            # Entry point
│   └── styles.css          # Global styles
├── src-tauri/              # Rust backend
│   └── src/
│       ├── browser/        # Browser detection
│       │   ├── chromium.rs
│       │   └── mod.rs
│       ├── launcher/       # Profile launching
│       │   └── mod.rs
│       ├── process/        # Process management
│       │   └── mod.rs
│       ├── commands.rs     # Tauri commands
│       ├── lib.rs          # Library root
│       ├── main.rs         # Entry point
│       └── tray.rs         # System tray
├── .claude/                # Claude Code config
├── plans/                  # Implementation plans
└── docs/                   # Documentation
```

## Platform
- Currently Windows only
- Future: macOS, Linux support planned

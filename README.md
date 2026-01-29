# mprofile

**Browser Profile Manager** - Quickly launch and manage browser profiles for Chrome and Edge.

![License](https://img.shields.io/badge/license-MIT-blue.svg)
![Platform](https://img.shields.io/badge/platform-Windows-lightgrey.svg)
![Tauri](https://img.shields.io/badge/built%20with-Tauri-yellow.svg)

## Features

- 🚀 **Quick Launch** - Launch browser profiles with one click
- 🔍 **Profile Detection** - Automatically detects Chrome and Edge profiles
- 🏷️ **Browser Tabs** - Filter profiles by browser type
- 👁️ **Incognito Mode** - Launch profiles in private/incognito mode
- 📦 **Export/Import** - Backup and restore profiles
- 🖥️ **System Tray** - Minimize to tray, always accessible

## Screenshots

![Main Window](docs/images/app-main-window.png)

## Installation

### Windows

Download the latest release from [Releases](https://github.com/ngxtm/mprofile/releases):

- **mprofile_x.x.x_x64-setup.exe** - Recommended installer
- **mprofile_x.x.x_x64_en-US.msi** - MSI installer

### Build from Source

```bash
# Prerequisites: Node.js, pnpm, Rust

# Clone repository
git clone https://github.com/ngxtm/mprofile.git
cd mprofile

# Install dependencies
pnpm install

# Development
pnpm tauri dev

# Build
pnpm tauri build
```

## Roadmap

- [x] Chrome & Edge support
- [ ] Brave, Opera, Vivaldi, Arc support
- [ ] Firefox-based browsers support
- [ ] macOS support
- [ ] Linux support

## Tech Stack

- **Frontend**: React, TypeScript, TailwindCSS
- **Backend**: Rust, Tauri 2.0
- **Build**: Vite, pnpm

## License

MIT License - see [LICENSE](LICENSE) for details.

## Contributing

Contributions are welcome! Please feel free to submit a Pull Request.

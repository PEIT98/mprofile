# Task Completion Checklist

## Before Marking Task Complete

### Frontend Changes
- [ ] TypeScript compiles without errors (`npx tsc --noEmit`)
- [ ] No unused imports/variables
- [ ] Component renders correctly in dev (`pnpm tauri dev`)
- [ ] Tauri commands invoked correctly via `@tauri-apps/api`

### Backend Changes
- [ ] Rust compiles (`cargo check` or `cargo build`)
- [ ] Code formatted (`cargo fmt`)
- [ ] Clippy passes (`cargo clippy`)
- [ ] Tauri commands registered in `lib.rs`

### Integration
- [ ] Full app runs (`pnpm tauri dev`)
- [ ] Features work as expected
- [ ] No console errors

### Documentation
- [ ] Update relevant docs in `docs/` if architecture changed
- [ ] Update plans if scope changed

## Common Issues

### Tauri Command Not Found
- Ensure command is in `commands.rs`
- Ensure command is registered in `lib.rs` invoke_handler

### Frontend Can't Call Backend
- Check command name matches exactly
- Verify parameter serialization (serde)
- Check Tauri permissions in `tauri.conf.json`

### Build Fails
- Run `pnpm install` for frontend deps
- Run `cargo build` in src-tauri for backend
- Check Rust toolchain version

# Code Style and Conventions

## TypeScript/React

### Configuration
- **Target**: ES2022
- **Strict mode**: Enabled
- **Module**: ESNext with bundler resolution
- **Path alias**: `@/*` maps to `src/*`

### Conventions
- Function components only (no classes)
- Named exports preferred
- PascalCase for components
- camelCase for functions/variables
- Custom hooks in `hooks/` with `use` prefix
- Types in `types/` directory
- Utilities in `lib/`

### Linting Rules (tsconfig.json)
- `noUnusedLocals`: true
- `noUnusedParameters`: true
- `noFallthroughCasesInSwitch`: true
- `strict`: true

## Rust

### Configuration
- Edition: 2021
- Rust version: 1.77.2+

### Conventions
- Snake_case for functions/variables
- PascalCase for types/structs
- Modules organized by feature (browser/, launcher/, process/)
- Use `serde` for serialization
- Use `log` crate for logging

### Release Profile
- LTO enabled
- Single codegen unit
- Stripped binaries
- Panic = abort

## Project Conventions

### File Organization
- Components: One per file, filename matches component name
- Hooks: One per file, prefix with `use`
- Types: Group related types in single file

### Documentation
- Plans in `plans/` directory
- Docs in `docs/` directory
- Follow CLAUDE.md for Claude Code workflows

### Principles
- YAGNI (You Aren't Gonna Need It)
- KISS (Keep It Simple, Stupid)
- DRY (Don't Repeat Yourself)

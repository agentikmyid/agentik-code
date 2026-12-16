# Changelog

All notable changes to **agentikcode** (`acode`) will be documented in this file.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [1.3.0] - 2026-12-17

### Added
- `acode update` CLI subcommand and `/update` TUI command to update `agentikcode` directly.
- Cross-platform CI testing on both `ubuntu-latest` and `windows-latest`, plus automated GitHub Release + npm publish workflow.
- `.gitattributes`, `.editorconfig`, and `jsconfig.json` for consistent cross-platform formatting and editor diagnostics.

### Changed
- Read `VERSION` dynamically from `package.json` as the single source of truth.
- Modularized `src/tui/app.js` into focused TUI modules and split test suite into per-domain test files.

## [1.2.0] - 2026-12-17

### Added
- Non-blocking npm update notifier (`src/update.js`) with 12-hour cache, `AGENTIK_NO_UPDATE_NOTIFIER` opt-out, and TUI header badge.

### Changed
- Simplified slash command popup to show `/model` while keeping `/models` working as an alias.

## [1.1.0] - 2026-12-16

### Added
- Full-screen Command Center TUI with sidebar, workspace switcher, `@file` mentions, `/undo`, `/compact`, session persistence, and onboarding.
- Published npm package `agentikcode` with `agentikcode`, `agentik-code`, and `acode` binaries.

## [1.0.0] - 2026-12-16

### Added
- Initial release of `agentik-code` autonomous AI coding agent CLI powered by Agentik.my.id.

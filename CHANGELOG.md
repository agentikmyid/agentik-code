# Changelog

All notable changes to **agentikcode** (`acode`) will be documented in this file.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [2.2.57] - 2027-01-02

### Improvements (HTTP Client)
- Added standard client identity headers (`User-Agent: agentik-code/<version>`, `X-Title: AgentikCode`, and `HTTP-Referer: https://agentik.my.id`) to `/chat/completions` and `/models` requests in `src/client.js` so gateways, analytics, and OpenRouter-compatible proxies identify `acode` cleanly instead of generic `node`.

## [2.2.56] - 2027-01-02

### Features & Fixes (Media / TUI / Session)
- Added `src/media.js` (`createStreamImageFilter`, `extractAndSaveInlineImages`, `stripInlineBase64Images`, `ensureGitExcludeEntry`, `findLatestGeneratedImage`, `openFileInOsViewer`) to prevent raw base64 image payloads from flooding the terminal or bloating chat context when a model generates inline images.
- Automatically decodes and saves generated inline images into `<workspace>/generated-images/img-YYYYMMDD-HHMMSS.<ext>`, adds `generated-images/` to local `.git/info/exclude` (without touching `.gitignore`), and replaces raw base64 blobs in both the TUI timeline and `messages[]` history with concise file path references.
- Added `/open [path]` slash command in the Ink TUI (`src/tui/constants.js`, `src/tui/ink/App.js`) to open the latest generated image (or any local file) in the OS default viewer.
- Hardened `sanitizeMessagesForPersistence` in `src/session.js` to strip any stray inline base64 image blobs inside string messages before saving session JSON files.
- Added unit tests in `test/media.test.js` covering streaming base64 suppression across chunk boundaries, PNG decoding/saving, `.git/info/exclude` updates, `/open` OS viewer launch, and session sanitization.

## [2.2.55] - 2027-01-02

### Features & Fixes (TUI / Agent Loop)
- Eliminated post-turn render delay for assistant token/duration telemetry by flushing the final Ink frame immediately on turn completion and deferring session persistence, workspace scans, and async `git` status/branch refreshes (`readGitBranchAsync`, `readGitChangedFilesAsync`) off the critical render path (with synchronous flush on `quit()`).
- Added mid-turn soft steering (`consumeSteerPrompts` / `user_steer`) in `src/agent.js` and `src/tui/ink/App.js` so queued prompts are automatically injected right after the active step's tool calls finish.
- Added `Alt+Enter` hard-interrupt force-send shortcut when the agent is busy with queued prompts (aborting the current step safely and immediately running the first queued prompt) and updated the queue preview strip in `src/tui/ink/InputBar.js`.
- Added unit tests in `test/agent.test.js` and `test/tui.test.js` covering async git helpers, mid-turn prompt steering, and forced-steer queue resolution.

## [2.2.54] - 2027-01-02

### Fixes (Agent Loop / TUI)
- Aligned emergency mid-turn auto-compaction threshold in `src/agent.js` with `getEffectiveAutoCompactCap(config.model, config.autoCompactTokenLimit)` instead of a hardcoded `200_000` cap so custom `/context` limits and model context caps are respected.
- Anchored Timeline scroll viewport in `src/tui/ink/Timeline.js` and `src/tui/ink/App.js` when scrolled up during live streaming output (and stopped `pushSystem` from resetting `scrollOffset` while busy), preventing the viewport from being pulled back down while reading.
- Improved inline markdown link deduplication in `src/tui/text.js` to handle protocol-less domains inside labels, escaped markdown characters, optional link titles, and duplicate parenthetical `(url)` suffixes.
- Added unit tests in `test/agent.test.js` and `test/tui.test.js` covering custom emergency caps, streaming scroll anchoring, and extended link deduplication cases.

## [2.2.53] - 2027-01-02

### Improvements (Agent Loop / CLI)
- Raised `DEFAULT_MAX_STEPS` from `50` to `100` (`src/config.js`, `src/agent.js`, `src/cli.js`) so multi-file refactors and debugging runs have more headroom per turn.
- Added unlimited step support (`0` / `unlimited` / `off` / `none`) via `--max-steps 0`, `AGENTIK_MAX_STEPS=0`, or `maxSteps: 0` in saved config, treated as `Infinity` in `runAgentTurn`.
- Added unit tests in `test/config-cli.test.js` and `test/agent.test.js` covering the new default and unlimited `maxSteps: 0` execution.

## [2.2.52] - 2027-01-02

### Improvements (TUI / Sidebar)
- Added a compact 1-line persistent memory status indicator (`Memory: N proj · M global`, `Memory: ON (0)`, or `Memory: OFF`) to the `WORKSPACE` section in `src/tui/ink/Sidebar.js`.
- Cached `memoryCounts` in `src/tui/ink/App.js` state and wired it into `sidebarRenderKey` so the sidebar refreshes live on startup, workspace switches, session resume, `/remember`, `/memory`, and `memory_updated` events without reading disk on every render frame.
- Added a unit test in `test/tui.test.js` covering empty, populated, and OFF sidebar memory indicator states.

## [2.2.51] - 2027-01-02

### Features (Persistent Auto-Memory)
- Added local persistent memory storage (`src/memory.js`) under `~/.agentik-code/memory/` with isolated per-workspace project memory and cross-repo global user preferences, automatic deduplication, entry/prompt size caps, and a built-in secret guard blocking API keys, tokens, passwords, private keys, and credentialed database URLs.
- Added `save_memory` and `delete_memory` AI tools (`src/tools.js`, `src/agent.js`) with automatic system prompt injection and TUI toast notifications (`memory_updated`), enabled by default and configurable via `--no-memory`, `AGENTIK_AUTO_MEMORY`, or `/memory on|off` (`src/config.js`).
- Added `/memory` (`list|on|off|add|del|clear`) and `/remember [global] <note>` slash commands in both the Ink TUI (`src/tui/ink/App.js`, `src/tui/constants.js`) and classic REPL (`src/cli.js`).
- Added unit and Ink TUI integration tests in `test/memory.test.js` and `test/tui.test.js`.

### Bug Fixes (TUI)
- Deduplicated inline markdown link rendering (`renderInlineMarkdown`) when the link label matches the target URL.

## [2.2.50] - 2027-01-01

### Improvements (Onboarding / Login Wizard)
- Updated `verifyApiKey` (`src/cli.js`) to parse live `/v1/models` responses and merge them with catalog metadata via `mergeLiveModelsWithCatalog` in the same verification request.
- Updated `runOnboardingWizard` (`src/cli.js`) to populate initial model choices `[1]..[N]` directly from the API key's live `/v1/models` list (falling back to static presets only when offline/unavailable), so users only see models included in their active package.
- Added unit tests in `test/config-cli.test.js` covering live `/v1/models` model selection during onboarding.

## [2.2.49] - 2027-01-01

### Bug Fixes (TUI / Workspace Picker)
- Fixed `/workspace` modal scrolling by replacing the static 14-item slice with a dynamic sliding window, position counter (`idx/total`), mouse wheel support, and `PgUp`/`PgDn` navigation (`src/tui/ink/Modals.js`, `src/tui/ink/App.js`).
- Added Windows drive listing (`listWindowsDrives`) to `listWorkspaceBrowserEntries` (`src/session.js`, raising the subfolder limit from 30 to 200) so drives like `C:\` and `D:\` appear as `[DRIVE]` entries and open directly on `Enter` or `→`.
- Added regression tests in `test/tui.test.js` covering workspace modal scrolling past 14 entries and Windows drive entries.

## [2.2.48] - 2027-01-01

### Bug Fixes (Linux / POSIX)
- Enabled 24-bit TrueColor (`FORCE_COLOR=3`) in `bin/agentik-code.js` before loading `ink`/`chalk` on modern Linux/POSIX TTYs when `COLORTERM` is unset (e.g. SSH, tmux, `xterm-256color`), preventing pastel themes like Kanagawa from being downgraded to muddy 256/16-color palettes.
- Added OSC 52 terminal clipboard fallback (including `tmux` DCS passthrough) and WSL `clip.exe` support to `copyToClipboard` (`src/tui/console.js`) so `/copy` and `[salin]` work on Linux even when `wl-copy`/`xclip`/`xsel` are not installed.
- Added unit tests in `test/tui.test.js` covering Linux OSC 52 fallback, tmux passthrough, and WSL `clip.exe`.

## [2.2.47] - 2027-01-01

### Bug Fixes (Linux / POSIX)
- Fixed Linux clipboard copying (`copyToClipboard` in `src/tui/console.js`) potentially hanging until the 3-second timeout when `xclip` or `wl-copy` forks in the background by setting `stdio: ["pipe", "ignore", "ignore"]` and preferring `wl-copy` on Wayland (`WAYLAND_DISPLAY`) vs `xclip`/`xsel` on X11.
- Escalated aborted commands in `runCommandTool` (`src/tools.js`) to `SIGKILL` on the POSIX process group (`-child.pid`) after the 1500 ms grace period, preventing orphan processes when a child ignores `SIGTERM`.
- Spawned stdio MCP servers with `detached: true` on non-Windows platforms and updated `killProcessTree` (`src/mcp.js`) to terminate the entire POSIX process group (`-child.pid`) on shutdown.

## [2.2.46] - 2026-12-31

### Features
- Added interactive onboarding for **AI Lokal / Custom Endpoint** (`runLocalOnboardingWizard` in `src/cli.js`), accessible directly via `acode local`, `acode login --local`, or by choosing option `[2]` during first-run onboarding / `acode login`.
- Supports quick presets (Ollama, LM Studio, llama.cpp, vLLM), adding a custom OpenAI-compatible endpoint URL, **optional API Key** (press Enter to skip without sending an `Authorization` header), and automatic `/models` probing with manual fallback.
- Added unit tests in `test/config-cli.test.js` covering custom local onboarding with and without API key, offline fallback, and switching back to Agentik Cloud.

## [2.2.45] - 2026-12-30

### UI & Branding
- Changed the 3D shadow color of the 6-line `AGENTIK` Welcome Screen crest (`src/tui/ink/Timeline.js`) from Indigo (`#6366F1`) to warm ivory / off-white (`#E8E2D5`, non-bold) with `palette.text || palette.muted` fallback on 16-color terminals so it blends cleanly with the Gold-to-Amber gradient across all themes.

## [2.2.44] - 2026-12-30

### Bug Fixes & UI Polish
- Prevented the full 6-line `AGENTIK` Welcome Screen crest from clipping at the top when the sidebar is open or the latest-session resume card is shown (`src/tui/ink/Timeline.js`).
- Added responsive shortcut/tip/session hint labels with `truncate-end` wrapping and automatic `flex-start` vertical alignment when height is tight so Welcome Screen cards no longer wrap into extra rows and push the crest off-screen.
- Added a regression test in `test/tui.test.js` covering `sidebarOpen: true` with `latestWorkspaceSession` on compact terminals.

## [2.2.43] - 2026-12-30

### Bug Fixes & UI Polish
- Locked the 6-line `AGENTIK` Welcome Screen crest in truecolor mode to a 6-stop Champagne Gold-to-Amber gradient (`#FEF08A` -> `#D97706`) with Indigo 3D shadow (`#6366F1`) so brand colors and gradient depth remain consistent across all `/theme` presets.
- Added adaptive compact vertical spacing (`compactLayout`) and accurate `welcomeHeight` calculation (`src/tui/ink/App.js`, `src/tui/ink/Timeline.js`) so the large crest no longer shrinks to 2 lines or clips when opening slash popups (e.g. `/theme`) or displaying the resume-session card on 24-row terminals.

## [2.2.42] - 2026-12-30

### UI & Branding
- Upgraded the Welcome Screen `AGENTIK` crest (`CREST_LARGE` in `src/tui/constants.js` and `WelcomeScreen` in `src/tui/ink/Timeline.js`) to a larger 6-line 3D Shadow Bold logo with theme-aware Gold-to-Amber vertical gradient blocks, Indigo 3D shadow depth, Cyan `C O D E` subtitle accent, and automatic fallback to the compact 2-line crest on narrow or short terminals.

## [2.2.41] - 2026-12-30

### Performance
- Lazily initialized `undoManagerRef`, `sessionIdRef`, and `messagesRef` in `AgentikTuiApp` (`src/tui/ink/App.js`) so `buildSystemPrompt()` (directory scan, instruction file reads, and synchronous `git status`) runs once on startup instead of on every keystroke, scroll, or TUI re-render.

## [2.2.40] - 2026-12-29

### Bug Fixes
- Included `state.config?.planMode` in `headerRenderKey` (`src/tui/ink/App.js`) so the `PLAN` badge in `Header` refreshes immediately when toggling `/plan`.
- Fixed `timelineRenderKey` (`src/tui/ink/App.js`) referencing `state.latestSession?.id` instead of `state.latestWorkspaceSession?.id`, ensuring the welcome screen's `Ctrl+R` resume banner updates after switching workspaces or deleting sessions.
- Incremented `st.timelineVersion` on `tool_output_delta` and `tool_end` (`src/tui/ink/App.js`) to prevent stale Timeline cache when parallel tool calls finish out of order.
- Preserved CRLF (`\r\n`) line endings in `applySingleEditToContent` (`src/tools.js`) on direct single-line target matches with multi-line LF replacements (single edit and `replace_all: true`).

## [2.2.39] - 2026-12-28

### Performance & Polish
- Switched Timeline scrolling (`scrollTimelineBy` in `src/tui/ink/App.js`) from multi-frame ease-out interpolation to instant 1-frame direct jumps, eliminating trailing scroll lag/delay on mouse wheel, `PgUp`/`PgDn`, and `Shift+↑↓` while preserving 16ms wheel coalescing and DEC 2026 synchronized output.

## [2.2.38] - 2026-12-27

### Polish & Tooling
- Added `sanitizeCommandOutput` in `src/tools.js` and applied it across `runCommandTool` (normal exit and timeout) and `Timeline` (`liveOutput`, `preview`, `fullPreview` in `src/tui/ink/Timeline.js`) to strip ANSI escape sequences/control characters and collapse carriage-return (`\r`) progress bar frames.
- Hardened `stripHtmlToText` and `webFetchTool` in `src/tools.js` to strip HTML comments, `<svg>`, `<template>`, and truncated/unclosed `<script>`/`<style>`/`<noscript>` tags, decode numeric & common named HTML entities, pretty-print valid JSON responses, and condense the `web_fetch` header to a single line for cleaner Timeline previews.
- Updated `.github/workflows/release.yml` to automatically extract versioned release notes from `CHANGELOG.md` for GitHub Releases.

## [2.2.37] - 2026-12-27

### Performance & Polish
- Eliminated post-response delay in `parseSseStream` (`src/client.js`) by resolving immediately upon receiving `data: [DONE]` (including trailing single-newline `[DONE]` chunks) and cancelling the stream reader non-blockingly instead of waiting for slow proxy/server socket close.
- Switched `Timeline` Thinking/Compacting card timers (`src/tui/ink/Timeline.js`, `src/tui/ink/App.js`) to track per-step elapsed seconds (`stepStartedAt` / `entry.startedAt`) while keeping total turn elapsed time (`busyStartedAt`) in the `InputBar` footer.

## [2.2.36] - 2026-12-27

### Security
- Prevented `OPENAI_API_KEY` from ever being forwarded to the default Agentik gateway (`api.agentik.my.id` / `*.agentik.my.id`) or saved local providers by adding `isAgentikBaseUrl` guard in `resolveRuntimeConfig` (`src/config.js`) and restricting `env.OPENAI_API_KEY` solely to explicit non-Agentik `--base-url` / `OPENAI_BASE_URL` endpoints.
- Removed `process.env.OPENAI_API_KEY` fallback when switching back to Agentik Cloud via `/local off` in `src/cli.js` and `src/tui/ink/App.js`.

## [2.2.35] - 2026-12-27

### Performance & Polish
- Added DEC 2026 Synchronized Output (`createSynchronizedStdout`, `\x1b[?2026h`...`\x1b[?2026l`) around Ink TTY frame writes in `src/tui/app.js` (with safe `\x1b[?2026l` reset in `restoreTerminal`) to eliminate tearing and flicker during rapid scrolling and live redraws.
- Aligned smooth Timeline scrolling to 60 FPS (`SMOOTH_SCROLL_FRAME_MS = 16`) matching Ink's `maxFps: 60`.
- Added responsive mouse wheel acceleration (`computeWheelScrollDelta`, `WHEEL_STREAK_WINDOW_MS = 140`) that preserves crisp `±3`-line precision on single notches and smoothly ramps up to `±8` lines on rapid consecutive scrolls.

## [2.2.34] - 2026-12-26

### Polish
- Upgraded the busy footer animation (`InputBar` + 12 FPS Direct ANSI overlay) to a 5-cell Chevron Flow / Warp animation (`getFooterChevronFlow`, `››···` → `·››··` → `··››·` → `···››` → `›···›`) with true-color Gold/Cyan/Indigo highlights while keeping ~0% CPU usage.
- Redesigned `Thinking` and `Compacting` blocks in `Timeline` into a clean Subtle Frame Card (`pushThinkingCard`) across waiting, streaming reasoning, collapsed/expanded, and compacting states, deduplicating verbose step lines and aligning the 12 FPS `liveSpinner` (`colOffset: 5`).

## [2.2.33] - 2026-12-26

### Performance & Polish
- Added smooth ease-out Timeline scrolling (`scrollTimelineBy`, `computeSmoothScrollStep`, `SMOOTH_SCROLL_FRAME_MS = 24`) on real TTYs for mouse wheel and `PgUp`/`PgDn`/`Shift+↑↓` with zero idle wakeups.
- Memoized `InputBar` with `React.memo` and `inputBarRenderKey` so scrolling the Timeline skips unnecessary InputBar React/Yoga re-renders.
- Stabilized Timeline `displayHeight` and `maxScroll` when overflowing (`reserveBannerRow`) to eliminate the 1-row jump on initial scroll-up, and enabled `timelineBuildCache` while `busy` for O(1) scrolling during streaming.

## [2.2.32] - 2026-12-26

### Polish & Fixed
- Updated the AI assistant response marker in `Timeline` from `●` to Cyan `✧` for sharper visual contrast against the user `❯` prompt.
- Upgraded the busy footer animation (`InputBar` + 12 FPS Direct ANSI overlay) to a Hybrid Sparkle (`✧ ✦ ✶ ✦`) + 5-bar true-color gradient sine wave (`▁▂▃▄▅▆▇`) while preserving ~0% CPU usage.
- Fixed delayed `(Xs)` elapsed timer updates during thinking in `Timeline` by tracking `lastTimelineElapsedSecRef` to sync React re-renders right on each `busyStartedAt` second boundary (`TIMELINE_PHASE_SYNC_MS = 1000`).

## [2.2.31] - 2026-12-26

### Performance & Polish
- Added a zero-Yoga 1-cell Direct ANSI spinner overlay for active Timeline indicators (`formatTimelineSpinnersAnsi` + `liveSpinner` coordinates via `onLayout`) running smoothly at ~12 FPS (`85ms`) alongside the busy footer without erasing rows or disturbing the Sidebar/scrollbar.
- Added lightweight periodic Timeline phase/timer React sync (`TIMELINE_PHASE_SYNC_MS = 2000`) so elapsed `(Xs)` counters and thinking phase rotations stay live while keeping CPU usage near zero.

## [2.2.30] - 2026-12-26

### Fixed
- Fixed `/help` modal scrolling getting stuck at the bottom by unifying scroll bounds with `getHelpScrollMetrics` / `onHelpView`, clamping current scroll offset, and scoping Timeline `PgUp`/`PgDn`/`Shift+↑↓`/`Ctrl+↑↓` shortcuts to when no modal is open.
- Fixed Windows update progress bar rendering duplicate/stale blocks caused by Node.js `DEP0190` warning (`shell: true` with args) by spawning `npm.cmd` via `buildNpmInstallSpawnSpec` (`cmd.exe /d /s /c` with `shell: false`).

## [2.2.29] - 2026-12-26

### Fixed
- Fixed `post_edit` hook test in `test/enhancements.test.js` to pass `{file}` as a positional CLI argument (`process.argv[1]`) instead of interpolating inside single quotes, resolving POSIX shell quoting failure on Ubuntu CI/Release runners.

## [2.2.28] - 2026-12-26

### Performance & Polish
- Added a zero-Yoga, zero-React 1-line Direct ANSI busy footer overlay (`formatBusyFooterAnsiLine`) running smoothly at ~12 FPS (`85ms`) on real TTYs with synchronized output (`\x1b[?2026h`…`\x1b[?2026l`), cosine-eased RGB shimmer (`renderShimmerText`), and gentle Amber ↔ Champagne Gold spinner breathing without triggering full-screen Ink rasterization.
- Separated `reasoning_delta` stream throttling (`REASONING_BUMP_INTERVAL_MS = 650`) from main `text_delta` streaming (`150ms`) and skipped React re-renders completely while `/thinking` is OFF.

## [2.2.27] - 2026-12-26

### Added
- Upgraded `/help` modal to a clean single-column layout with category tabs (`Semua`, `Shortcut`, `Utama`, `Git & File`, `Tampilan & Sistem`), live search filter (type directly to filter shortcuts/commands/categories), and full keyboard + mouse-wheel scrolling across all 31 slash commands.
- Added SHA-256 trust verification (`~/.agentik-code/trusted-mcp.json`) and `/mcp trust` command for workspace `.mcp.json` / `.agentik/mcp.json` configs to block untrusted project MCP auto-execution.

### Security & Fixed
- Blocked shell chaining (`&&`, `||`, `;`, `|`, redirections, command substitution, newlines) from bypassing SAFE `always_prefix` command pre-approval.
- Safely quoted `{file}` interpolation in `post_edit` hooks on both Windows and POSIX.
- Fixed `search_files` crashing with `ENOTDIR` when targeting a single file, added friendly error handling for `list_dir` on file paths, added `SIGKILL` force-resolve fallback on `run_command` timeout, raised Windows `git` helper timeout to `5000ms`, and sanitized `session.id` in `saveSession`.
- Hardened GitHub Actions workflows with `permissions: contents: read` in CI and `--provenance` on `npm publish` in Release.

## [2.2.24] - 2026-12-25

### Added
- Added a bounded 3-line rolling download activity window (`↓ <tarball> (<ms>)`) during the update download phase (`2/4 Mengunduh paket`) in `installLatestUpdateWithProgress`, with automatic collapse and dynamic ANSI line clearing when transitioning to install/completion.

## [2.2.23] - 2026-12-25

### Added
- Added dedicated animated `COMPACTING` indicator (`auto_compact_start` event, gold/cyan wave + `[COMPACT]` phase steps in `Timeline`, inline compacting status in `InputBar`, and terminal spinner for plain REPL `/compact`).
- Upgraded update installer progress (`installLatestUpdateWithProgress`) to a 3-line progress bar + 4-stage stepper (`↑ Update vX → vY`, `[████░░] % · stage`, and live spinner + package counter) with clean ANSI teardown.

### Changed
- Upgraded TUI animation smoothness: isolated 60fps (`16ms`) busy footer animation inside `InputBar` without re-rendering `Timeline`/`Sidebar`, and faster streaming/diff-reveal (`33ms` / ~30fps) & timeline spinner (`80ms`).

## [2.2.22] - 2026-12-25

### Added
- Added `/context [200k|85%|on|off|reset]` slash command (TUI & plain REPL), `--context-limit <n>` CLI flag, and `AGENTIK_CONTEXT_LIMIT` / `AGENTIK_COMPACT_THRESHOLD` env support to customize and persist context cap, threshold percentage, and auto-compact toggle.

### Changed
- Raised default auto-compact context cap (`DEFAULT_AUTO_COMPACT_TOKEN_CAP`) from `150K` to `200K` (auto-compact trigger at `160K` for ≥200K models) and synced the TUI Sidebar context gauge with custom limit, threshold, and ON/OFF settings.

## [2.2.21] - 2026-12-25

### Added
- Added structured LLM summarization for `/compact [focus]` and auto-compact (`compactConversationWithLlm`, `formatMessagesForCompaction`) with automatic fallback to heuristic compaction on timeout or error.
- Added actual API token anchoring (`recordContextTokenAnchor`, `getEffectiveContextTokens`) so auto-prune and auto-compact trigger on real `usage.prompt_tokens` + new-message delta instead of `chars / 4` estimates alone.
- Added reactive auto-compact + 1× automatic retry when the provider returns `context_length_exceeded` / HTTP 413 (`isContextLengthError`).

### Changed
- Upgraded auto-pruning (`pruneOldToolOutputs`) to cache-friendly batch/hysteresis mode (`DEFAULT_AUTO_PRUNE_MIN_TOKENS = 80_000`, `DEFAULT_PRUNE_BATCH_MIN_SAVED_CHARS = 12_000`) to preserve Prompt Prefix Cache hits across turns.

## [2.2.20] - 2026-12-25

### Changed
- Replaced raw npm HTTP logs during updates (`acode update`, startup auto-update, and `/update`) with a clean single-line animated progress spinner (`parseUpdateLogLine` + `installLatestUpdateWithProgress`) that shows concise package status and clears cleanly upon completion.

## [2.2.19] - 2026-12-25

### Changed
- Grouped Trajectory Inspector (`Ctrl+T` / `/trajectory`) into collapsible per-turn trees (Turn → Step → Detail), defaulting to collapsed turns focused on the latest turn, with step counts per turn, keyboard navigation over visible rows, and mouse click/toggle support.

## [2.2.18] - 2026-12-24

### Added
- Added per-step inline dropdowns in the Trajectory Inspector modal (`Ctrl+T` / `/trajectory`), allowing users to click or toggle individual steps to inspect their full details.
- Added a persistent 1-line update guidance strip below the chat timeline (`↑ Update vX.Y.Z tersedia · Keluar (/exit) lalu jalankan: acode update (atau npm i -g agentikcode@latest)`) whenever a newer version is available, with height-aware layout calculation.

## [2.2.17] - 2026-12-24

### Added
- Expanded `acode doctor` diagnostics: checks Node.js (`>=22`), Git availability, Local AI / Agentik.my.id endpoint connectivity with 5s timeout, static MCP server config validation, and npm update status.
- Added a compact 1-line queued prompt preview strip above `InputBar` (`⏳ Antrian (N): "..." · Esc tarik kembali`) with height-aware layout calculation.

### Fixed
- Hardened TUI prompt queue (`resolveQueuedPromptsAfterTurn`) so failed turns (API/network errors or `loop_detected`) restore the queued prompt to the input box instead of executing blindly.
- Fixed `acode doctor` false `[WARN] HTTP 200` on keyless `/local` AI endpoints.

## [2.2.16] - 2026-12-24

### Fixed
- On Windows, exit cleanly after startup auto-update instead of spawning a nested child TUI process over a shared `CONIN$` handle (preventing TUI keyboard input hang).

## [2.2.15] - 2026-12-24

### Changed
- Removed the in-TUI `/update` slash command while keeping the header update badge (`↑ vX.Y.Z`) and periodic background update toast notifications active.

### Fixed
- Supported workspace paths containing spaces and quotes (e.g. `acode -C D:\TEKSINI AGENTIK`, `acode "D:\TEKSINI AGENTIK"`, `--dir=...`, and `/workspace`).

## [2.2.14] - 2026-12-24

### Added
- Displayed elapsed seconds and token usage count below completed assistant replies in the TUI timeline.

## [2.2.11] - 2026-12-23

### Added
- `/local` command for keyless or custom local OpenAI-compatible AI providers (Ollama, LM Studio, vLLM, llama.cpp).
- Upgraded `/init` to OpenCode-style agentic codebase analysis and added automatic recovery for premature model stops.

## [2.2.1] - 2026-12-21

### Fixed
- Eliminated Windows full-screen flicker during heavy streaming and tool execution by keeping the root Ink frame 1 row below viewport height (`resolveRenderRows`) with `overflow="hidden"`, unlocking Ink v8 incremental line/char-diff rendering and `maxFps` throttling.
- Cleaned up TUI theme backgrounds (including OpenCode-style theme support) so text and panels no longer show mismatched dark background blocks.
- Hardened turn and session handling with expanded test coverage (`59/59` passing).

## [2.2.0] - 2026-12-21

### Added
- Built-in `/theme` command and interactive **Theme Picker** modal with live preview and 8 pre-cached presets (`obsidian-gold`, `github-dark`, `github-dimmed`, `tokyo-night`, `dracula`, `catppuccin-mocha`, `nord`, `gruvbox-dark`), persisted in config (`--theme` / `AGENTIK_THEME`).
- Optional `/icons [unicode|nerd]` mode supporting Nerd Fonts v3 glyphs across `Header`, `Sidebar`, and `Timeline` (with safe Unicode defaults), persisted in config (`--icons` / `AGENTIK_ICONS`).

### Changed
- Replaced `Undo siap: N` in the TUI sidebar with live session activity (`Turns: X · Tools: Y`) and combined `Files: N · AGENTS.md` into a single compact workspace row.
- Refined `ConfirmBar` into a vertical list with inline option descriptions and streamlined the `InputBar` busy footer to show the active model name and formatted elapsed timer (`⏱`).

## [2.1.2] - 2026-12-21

### Changed
- Refined the TUI `Sidebar` layout with a consistent 30-char inner width, 16-char context bar, clean section dividers, and height-aware dynamic modified files list.
- Added multi-agent coordination docs (`.ai/TASKS.md`, `.ai/HANDOFF.md`, `.ai/DECISIONS.md`) and updated `AGENTS.md` and `ARCHITECTURE.md`.

## [2.1.1] - 2026-12-21

### Added
- Project hooks SHA-256 trust verification store (auto-invalidates when modified), granular TUI `ConfirmBar` scope buttons with dangerous-command warnings, and SSE stream idle watchdog with `Retry-After` parsing.
- New `/plan` read-only mode (with `PLAN` header badge), `/init` `AGENTS.md` generator, and `/rewind` full-turn rollback.
- Automatic pre-turn context pruning for old tool outputs and old images (keeping the active user turn append-only to preserve prompt caching) plus a per-turn read-loop guard that warns on duplicate reads and stops runaway read loops automatically.

### Changed
- Capped automatic context compaction at `150K` tokens (`DEFAULT_AUTO_COMPACT_TOKEN_CAP`) and synced the TUI sidebar context gauge (`auto @120K`).
- Upgraded the TUI sidebar with dynamic height-aware trajectory sizing, `AGENTS.md` status indicator, active mode badges (`VERBOSE`, `AUTO`, `PLAN`, `IMG:N`), color-coded git status codes with start-clipped paths, and a shortcut footer.
- Reduced verbose timeline noise by hiding redundant args for `read_file`/`list_dir`/diff edits and capping `read_file` previews to 5 lines.

## [2.1.0] - 2026-12-21

### Added
- Parallel read-only tool execution, `.gitignore`-aware file listing/search, granular SAFE command permissions, automatic context compaction, and `post_edit` hooks.
- Delete and clear saved sessions directly from the TUI `/sessions` modal and CLI.
- External image attachments (`@path`, drag-and-drop, `/attach`), clipped tool summaries, and colored diff stats badges (`+added` emerald / `-removed` rose).
- Contextual thinking phases, animated thinking indicator, live streaming tool-call code preview, running tool timer, calm verbose mode, and welcome screen session resume box (`Ctrl+R`).

### Changed
- Updated sidebar session token labels to explicit `in`/`out` labels for clarity.
- Enabled default mouse mode, persisted selected model across sessions, and raised default `max-steps` to 50.

### Performance
- Throttled high-frequency streaming renders in `App.js` (`140 ms` leading/trailing cadence), cached per-line ANSI formatting in `Timeline.js`, and removed redundant Ink text re-wrapping — cutting active streaming CPU usage by ~71%.

## [2.0.5] - 2026-12-20

### Changed
- Disabled terminal mouse tracking by default so native drag-to-highlight text selection and right-click paste work out of the box (especially on Windows `cmd.exe`).

### Added
- Added `/mouse` slash command to toggle interactive mouse mode (scroll wheel + click-and-drag scrollbar slider) on demand, with dynamic footer hint status.

## [2.0.4] - 2026-12-20

### Fixed
- Fixed Windows classic `cmd.exe`/`conhost` stdin raw-mode race in `createMouseFilteringStdin` by deferring the TTY `data` listener until `setRawMode(true)` is enabled by Ink.
- Fixed streaming Markdown flag in `Timeline` (`state.busy`) and reserved 4 columns for `paddingX` + scrollbar gutter to prevent right-edge text clipping.
- Improved ANSI state preservation across wrapped lines and cleaned up Markdown bullet (`•`) and code block header (`┌─ <lang>`) rendering in `src/tui/text.js`.

## [2.0.3] - 2026-12-19

### Fixed
- Fixed `ConfirmBar` layout overflow on narrow terminals by collapsing multi-line tool summaries into a single `truncate-end` header line and locking confirmation pills with `flexShrink: 0`.
- Fixed TUI viewport height calculation while `ConfirmBar` is active and kept mouse wheel scrolling enabled during tool confirmation.
- Wrapped long/multi-line tool labels in `Timeline` and prevented `Header` badge overlap on 80-column terminals.

## [2.0.2] - 2026-12-19

### Added
- Transparent update download details (`formatUpdateDetails`): displays tarball URL, unpacked size, file count, dependencies, and shasum before updating, plus live `--loglevel=http` npm download logs.
- TUI mouse wheel scrolling (SGR mouse proxy in `runTuiApp`), right-edge visual scrollbar (`┃`/`│`), scroll-position status banner, `Ctrl+↑` step scroll, and `Home` jump-to-top when input is empty.

## [2.0.1] - 2026-12-19

### Added
- Startup auto-update (`maybeAutoUpdateOnStartup`) for interactive TTY sessions with 12-hour npm registry cache, automatic relaunch, local dev checkout skip, and anti-loop guard.
- Persistent auto-update toggle (`acode update --auto-on` / `--auto-off`), per-session flags (`--auto-update`, `--no-auto-update`), and `AGENTIK_AUTO_UPDATE=0` env opt-out.

## [2.0.0] - 2026-12-19

### Changed
- Migrated full-screen TUI from manual ANSI frame renderer to **Ink v8 + React 19** (`src/tui/ink/*`) with Flexbox layout, Obsidian Dark theme (`#08090A`), native `useWindowSize` resize handling, and native `usePaste` bracketed paste support.
- Simplified CLI binaries to `acode` and `agentikcode` (removed redundant `agentik-code` binary alias).
- Updated minimum Node.js engine requirement to `>=22.0.0` (matching Ink v8).

### Removed
- Removed legacy manual ANSI renderer `src/tui/render.js`.

## [1.4.0] - 2026-12-17

### Added
- Rich Markdown rendering in TUI (`src/tui/text.js`): aligned tables, numbered lists with hanging indent, blockquotes, horizontal dividers, italics, and links.
- Cross-platform clipboard copy via `/copy` (`/copy code`) and `Ctrl+Y`, plus `Shift+Drag` selection tips in welcome screen and `/help`.
- Trajectory Inspector modal (`/trajectory` / `Ctrl+T`) with chronological turn outline, `Space` detail peek, `Enter` jump-to-timeline, live mini-trajectory in right sidebar, and `/collapse` (`Ctrl+E` on empty input) to fold thinking & completed tool blocks.
- Fast scroll navigation (`End` / `Ctrl+Down`) and live unread banner (`↓ Ada pesan baru`) when scrolled up.
- Full diff expand toggle (`[D] DIFF PENUH` / `[D] RINGKAS DIFF`) during `SAFE` mode `edit_file`/`write_file` confirmations.
- Color-depth detection and 16-color / `NO_COLOR` fallback palette (`detectColorMode`, `createTheme`), plus narrow-screen sidebar auto-hide indicator.

### Changed
- Added `■ ASSISTANT · <model>` header bar for clearer visual hierarchy between conversation turns.
- Clarified sidebar token telemetry as `(↑in ↓out)`, added multiline prompt hints (`Shift+Enter / Ctrl+J`), and surfaced core shortcuts on the welcome screen.

### Fixed
- Normalized tab characters (`\t`) to spaces before width/wrapping calculations and audited Unicode status icons to prevent TUI border shifts on Windows.
- Fixed sidebar `Ctx` gauge prematurely hitting `100%` by computing active context from the latest `prompt_tokens` against the active model's context window (and recalculating after `/compact`).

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

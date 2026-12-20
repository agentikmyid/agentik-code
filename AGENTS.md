# AGENTS.md — Agentik Code

## Product Vision
**Agentik Code** (`agentikcode` / `acode`) is an autonomous AI coding agent CLI for Indonesia powered by **Agentik.my.id** (QRIS, zero credit card).

We build for **beginners through professionals** using **Progressive Disclosure**:
- **Beginners (Pemula):** Zero-friction first-run onboarding wizard, clear Indonesian guidance, safe defaults (`SAFE` mode asks before mutating files/commands), `/undo` rollback for peace of mind, and actionable human-friendly error messages.
- **Professionals (Pro):** Full-screen OpenCode-style TUI, fast keyboard workflows (`Ctrl+P` model picker, `@file` mentions + autocomplete, `Ctrl+J` multiline, bracketed paste, mouse/PgUp scroll), persistent sessions (`--resume`, `/sessions`), `/compact`, and scriptable one-shot mode (`-p`, stdin piping, `--auto`, `--plain`).

## Visual Identity
Match **AGENTIK Executive Command Center** (Obsidian Dark design system):
- Obsidian Dark background (`#08090A`), Surgical Indigo (`#6366F1`), Emerald (`#10B981`), Champagne Gold (`#FDE68A` / `#F5C56B` / `#D99B38`), Platinum (`#F8FAFC`), Muted (`#74849C`), Cyan (`#38BDF8`), Rose (`#FB7185`).
- 2-line Gold-to-Amber `AGENTIK` block crest + clean Ink Flexbox frames + pill badges.

## Engineering Guardrails
1. **Minimal runtime dependencies** — pure Node.js 22+ ESM without a build/compile step (only `ink` v8 + `react` v19 in `package.json`).
2. **Windows-first reliability** — CRLF-safe `edit_file`, process-tree termination on abort/timeout (`taskkill /T /F`), symlink-safe workspace path checks, and clean terminal restore on exit.
3. **Always verify with tests** — run `npm test` after every change and keep all tests passing.

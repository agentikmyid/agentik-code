# Agentik Code (`agentikcode`)

**Language:** [Bahasa Indonesia](README.md) · **English**

<p>
  <a href="https://www.npmjs.com/package/agentikcode"><img src="https://img.shields.io/npm/v/agentikcode?style=flat-square&color=10B981&label=npm" alt="npm" /></a>
  <a href="https://github.com/agentikmyid/agentik-code/actions/workflows/ci.yml"><img src="https://img.shields.io/github/actions/workflow/status/agentikmyid/agentik-code/ci.yml?style=flat-square&label=CI" alt="CI" /></a>
  <a href="https://agentik.my.id?utm_source=github&utm_medium=readme_en&utm_campaign=agentik-code"><img src="https://img.shields.io/badge/Gateway-agentik.my.id-6366F1?style=flat-square&logo=cloudflare&logoColor=white" alt="Gateway" /></a>
  <a href="https://agentik.my.id/models?utm_source=github&utm_medium=readme_en&utm_campaign=agentik-code"><img src="https://img.shields.io/badge/Models-Gemini%204%20%7C%20DeepSeek%20V4.1%20%7C%20GLM%205.3-10B981?style=flat-square" alt="Models" /></a>
  <a href="https://agentik.my.id/dashboard?utm_source=github&utm_medium=readme_en&utm_campaign=agentik-code"><img src="https://img.shields.io/badge/Prepaid%20QRIS-From%20Rp5K-E31E24?style=flat-square" alt="QRIS" /></a>
  <a href="package.json"><img src="https://img.shields.io/badge/Node.js-%3E%3D22-339933?style=flat-square&logo=node.js&logoColor=white" alt="Node.js" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-blue?style=flat-square" alt="License" /></a>
</p>

**Autonomous AI Coding Agent CLI** for the terminal (a lightweight alternative to Claude Code / OpenCode) powered by **[Agentik.my.id](https://agentik.my.id?utm_source=github&utm_medium=readme_en&utm_campaign=agentik-code)** — pay-as-you-go via **QRIS starting from Rp 5,000 (~$0.30)** with no USD credit card required.

*Pure JavaScript ESM on Node.js 22+ (Ink v8 + React 19, zero build step) with parallel read tools, SSE streaming, safe diff confirmation, external image attachments, trajectory inspection, 13 built-in TUI themes, and instant switching across Gemini 4, DeepSeek V4.1, and GLM 5.3.*

<p align="center">
  <img src="assets/tui-demo.gif" alt="Agentik Code Full-Screen TUI (Kanagawa) — Gemini 4, DeepSeek V4.1, GLM 5.3" width="100%" />
</p>

---

## Key Features

Built for **both beginners and power users** (*Progressive Disclosure* — zero-friction onboarding out of the box, full control for serious codebases):

- **Full-Screen TUI (Ink v8 + React 19):** 13 built-in color themes (including `obsidian-gold`, `kanagawa`, `tokyo-night`, `catppuccin-mocha`, `github-dark`), live sidebar (active model, `in`/`out` tokens, context gauge, `git status`, `/undo` stack, mini-trajectory), Markdown rendering, mouse wheel + draggable scrollbar (`/mouse`), and smooth 60 FPS synchronized rendering.
- **Safe by Default:** No config yet? Run `acode` to launch the **30-second Onboarding Wizard**. Granular `SAFE` confirmation mode with full colored diff preview (`[D]`, `+added` / `-removed` badges) and built-in **`/undo`** rollback without needing Git.
- **Pro Coding Workflow:**
  - **`@file` Mentions & Image Attachments:** Type `@src/...` to autocomplete project files, or attach screenshots/images from outside the workspace via `@path`, drag-and-drop, or `/attach`.
  - **Fast & Structured Execution:** Parallel read-only tools (`read_file`, `search_files`, `list_files`), automatic `.gitignore` filtering, `post_edit` hooks, 50-step default budget (`--max-steps`), auto-compaction for long sessions, and automatic HTTP 429/5xx retries.
  - **Observability & Navigation:** Live thinking cards, streaming tool previews, **Trajectory Inspector** (`Ctrl+T`), clipboard copy (`/copy` / `Ctrl+Y`), and `/collapse` (`Ctrl+E`).
  - **Persistent Sessions & Workspace Switcher:** Auto-saved sessions, quick resume on Welcome Screen (`Ctrl+R`), session management (`/sessions`), on-the-fly folder switching (`Ctrl+O` / `/cd` / `-C`), and **stdin piping** in one-shot mode (`git diff | acode -p "review this diff"`)
- **Auto-Update & Windows-First Reliability:** `acode update` with transparent tarball/shasum verification, CRLF-safe `edit_file`, symlink & path-traversal protection, non-blocking `run_command` with `Ctrl+C` turn abort, and automatic `AGENTS.md` / `CLAUDE.md` loading.

---

## Installation & Quickstart

**Requirement:** Node.js `>=22.0.0` (only 2 lightweight runtime dependencies: `ink` v8 and `react` v19, pure ESM with no compile step).

### 1. Install Globally via npm
```bash
npm install -g agentikcode
```
Or try instantly without installing:
```bash
npx agentikcode
```
Once installed, both **`agentikcode`** and **`acode`** are available in any project directory.

*(From source: `git clone https://github.com/agentikmyid/agentik-code.git && cd agentik-code && npm install && npm link`.)*

### 2. Start Coding
```bash
cd /path/to/your-project
acode
```
If no API key is configured yet, **Agentik Code** launches a **30-second Setup Wizard**. Create a prepaid QRIS API key (starting from **Rp 5,000**) at the **[Agentik.my.id Client Portal](https://agentik.my.id/dashboard?utm_source=github&utm_medium=readme_en&utm_campaign=agentik-code)** (we recommend using a **[Virtual Child Key + Spend Limit](https://agentik.my.id/artikel/kontrol-api-key-mandiri-roll-key-spend-limit?utm_source=github&utm_medium=readme_en&utm_campaign=agentik-code)**).

You can also sign in anytime with `acode login` (stored in `~/.agentik-code/config.json`, or via `AGENTIK_API_KEY`).

---

## Usage Examples

### Interactive Full-Screen TUI (Default)
```bash
# Cost-efficient default with gemini-4-hydrogen (1M context)
acode

# Start in a specific project folder or resume your last session
acode -C ./another-project
acode --resume
acode -c

# Switch model directly or enable verbose diagnostics
acode -m neon
acode -m deepseek --verbose

# Autopilot mode (no confirmation prompts) or classic plain-text mode
acode --auto
acode --plain
```

### One-Shot Mode (`-p`) & Stdin Pipe
```bash
# Inspect a file via @file mention
acode -p "Explain the architecture of @src/cli.js and highlight the biggest risk"

# Pipe git diff directly for code review
git diff | acode -p "Review this diff and point out potential bugs"

# Run tests, fix failures, and re-verify
acode --auto -m neon -p "Run npm test, fix any failing tests, and verify again"
```

### Built-In Utilities
```bash
acode login                     # Configure Agentik API Key & default model
acode models                    # List all 8 verified models & quick aliases
acode doctor                    # Check connectivity to api.agentik.my.id
acode update                    # Update to latest npm release (--check | -y | --auto-on | --auto-off)
acode help                      # Show full CLI options
```

---

## Shortcuts & Slash Commands

### TUI Keyboard Shortcuts
| Shortcut | Action |
| :--- | :--- |
| `Ctrl+P` | Open interactive **Model Picker** (8 AI models) |
| `Ctrl+O` | Open **Workspace Picker** (browse folders & recent workspaces) |
| `Ctrl+R` | Resume last workspace session (from Welcome Screen) |
| `Ctrl+T` | Open **Trajectory Inspector** (turn overview & jump to step) |
| `Ctrl+B` | Toggle right **Sidebar** |
| `Ctrl+Y` | Copy last response to clipboard (`/copy`) |
| `Ctrl+E` | Collapse / expand thinking & tool blocks (when input is empty) |
| `Ctrl+J` / `Shift+Enter` | Insert newline (multiline input; bracketed paste safe) |
| `PgUp` / `PgDn` / Mouse Wheel | Scroll conversation history (`End` / `Ctrl+↓` to bottom) |
| `Ctrl+C` | Abort active turn (keeps session alive) · 2× on empty prompt to exit |
| `↑/↓` / `←/→` + `Enter` | Select `SAFE MODE` confirmation option (`Y` / `N` / `A` / `Esc` / `D` full diff) |

### Slash Commands
| Command | Action |
| :--- | :--- |
| `/model [id|alias]` | Open Model Picker or switch immediately (`fast`, `think`, `neon`, `deep`, `deepseek`, `glm`) |
| `/theme [name]` | Open Theme Picker with live preview (`obsidian-gold`, `kanagawa`, `opencode`, `vesper`, `github-dark`, `tokyo-night`, `catppuccin-mocha`, `dracula`, `one-dark`, `rose-pine`, `nord`, `gruvbox-dark`) |
| `/icons [unicode|nerd]` | Switch icon mode (`unicode` universal default, or `nerd` for [Nerd Fonts](https://github.com/ryanoasis/nerd-fonts)) |
| `/workspace [path]` / `/cd <path>` | Open Workspace Picker or switch directory (`..`, `~`, relative/absolute path) |
| `/sessions [delete <id>|clear]` | Resume, delete, or clear saved sessions |
| `/attach <path|clear>` | Attach image/screenshot (supports paths outside workspace) or clear attachments |
| `/undo` | Roll back the last file edit made by the agent |
| `/compact` | Summarize long conversation history to save tokens |
| `/copy [code]` | Copy last response (or last code block) to clipboard |
| `/trajectory` | Open Trajectory Inspector (`Ctrl+T`) |
| `/collapse` | Collapse / expand thinking & tool outputs |
| `/verbose` | Toggle detailed telemetry (latency ms, per-step tokens, tool args/output) |
| `/sidebar` | Toggle right sidebar (`Ctrl+B`) |
| `/mouse` | Toggle mouse wheel & scrollbar dragging vs native terminal selection |
| `/thinking` | Toggle model reasoning/thinking display |
| `/auto` | Toggle `SAFE` vs `AUTO-APPROVE` mode |
| `/tokens` | Show total session token usage (`in`/`out`) |
| `/diff` | Show `git diff --stat` summary of agent edits |
| `/clear` / `/new` | Clear screen (keep context) / start fresh session |
| `/help` / `/exit` | Show help / exit session |

---

## Supported Models & Quick Aliases

See the full catalog & real-time status at **[agentik.my.id/models](https://agentik.my.id/models?utm_source=github&utm_medium=readme_en&utm_campaign=agentik-code)**:

| Alias | Model ID | Context | Best For |
| :--- | :--- | :---: | :--- |
| `fast` | `gemini-4-hydrogen` | 1M | Daily coding default, codebase exploration, fast iteration |
| `think` | `gemini-4-hydrogen-thinking` | 1M | Medium debugging & code reviews |
| `neon` / `pro` | `gemini-4-neon` | 1M | Multi-file refactoring & architecture |
| `deep` | `gemini-4-neon-thinking` | 1M | Complex bugs & critical system design |
| `deepseek` | `deepseek-v4.1-flash` | 1M | Fast coding, algorithms & backend |
| `glm-flash` | `glm-5.3-flash` | 1M | High-throughput lightweight tasks |
| `glm-flashx` | `glm-5.3-flashx` | 1M | Fast agent workflows |
| `glm` | `glm-5.3` | 1M | Deep & strategic reasoning |

---

## Development & Testing

```bash
npm test
```

- Internal architecture: **[ARCHITECTURE.md](ARCHITECTURE.md)**
- Full release history: **[CHANGELOG.md](CHANGELOG.md)**

---

## Agentik Open-Source Ecosystem

- **[agentik-cli](https://github.com/agentikmyid/agentik-cli)** — Zero-dependency CLI for gateway health checks, latency benchmarks, and auto-configuring Cursor, Claude Code CLI, Codex, OpenCode, & n8n.
- **[cara-pakai-claude-cursor-tanpa-kartu-kredit](https://github.com/agentikmyid/cara-pakai-claude-cursor-tanpa-kartu-kredit)** — Ready-to-use configs & Indonesian setup guides for AI coding tools via QRIS.
- **[financial-ai-agent-architectures](https://github.com/agentikmyid/financial-ai-agent-architectures)** — 12-chapter production blueprints & Python code for Multi-Agent Trading Systems and Agentic RAG.
- **[Official @agentikmyid Profile](https://github.com/agentikmyid)** — Ecosystem overview & official links.

---

Get started without a credit card (QRIS from Rp 5,000): **[Sign up at Agentik.my.id](https://agentik.my.id/login#register?utm_source=github&utm_medium=readme_en&utm_campaign=agentik-code)** · Service Status: **[agentik.my.id/status](https://agentik.my.id/status?utm_source=github&utm_medium=readme_en&utm_campaign=agentik-code)** · Telegram: **[@agentikmyid](https://t.me/agentikmyid)**.

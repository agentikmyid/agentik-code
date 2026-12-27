# Agentik Code (`agentikcode`)

**Bahasa:** **Indonesia** · [English](README.en.md)

<p>
  <a href="https://www.npmjs.com/package/agentikcode"><img src="https://img.shields.io/npm/v/agentikcode?style=flat-square&color=10B981&label=npm" alt="npm" /></a>
  <a href="https://github.com/agentikmyid/agentik-code/actions/workflows/ci.yml"><img src="https://img.shields.io/github/actions/workflow/status/agentikmyid/agentik-code/ci.yml?style=flat-square&label=CI" alt="CI" /></a>
  <a href="https://agentik.my.id?utm_source=github&utm_medium=readme&utm_campaign=agentik-code"><img src="https://img.shields.io/badge/Gateway-agentik.my.id-6366F1?style=flat-square&logo=cloudflare&logoColor=white" alt="Gateway" /></a>
  <a href="https://agentik.my.id/models?utm_source=github&utm_medium=readme&utm_campaign=agentik-code"><img src="https://img.shields.io/badge/Models-Gemini%204%20%7C%20DeepSeek%20V4.1%20%7C%20GLM%205.3-10B981?style=flat-square" alt="Models" /></a>
  <a href="https://agentik.my.id/dashboard?utm_source=github&utm_medium=readme&utm_campaign=agentik-code"><img src="https://img.shields.io/badge/QRIS-Mulai%20Rp5K-E31E24?style=flat-square" alt="QRIS" /></a>
  <a href="package.json"><img src="https://img.shields.io/badge/Node.js-%3E%3D22-339933?style=flat-square&logo=node.js&logoColor=white" alt="Node.js" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-blue?style=flat-square" alt="License" /></a>
</p>

**Autonomous AI Coding Agent CLI** berbasis terminal (alternatif ringan mirip Claude Code / OpenCode) yang langsung terhubung ke **[Agentik.my.id](https://agentik.my.id?utm_source=github&utm_medium=readme&utm_campaign=agentik-code)** — bayar prabayar pakai **QRIS mulai Rp 5.000** tanpa kartu kredit USD.

*Lightweight Node.js 22+ terminal coding agent (Ink v8 + React 19, pure ESM without build step) with parallel read tools, SSE streaming, safe diff confirmation, external image attachments, trajectory inspection, and instant model switching across Gemini 4, DeepSeek V4.1, and GLM 5.3.*

<p align="center">
  <img src="assets/tui-demo.gif" alt="Agentik Code Full-Screen TUI (Kanagawa) — Gemini 4, DeepSeek V4.1, GLM 5.3" width="100%" />
</p>

---

## Fitur Utama

Dirancang untuk **pemula sampai profesional** (*Progressive Disclosure* — langsung jalan tanpa konfigurasi rumit, lengkap untuk workflow serius):

- **Full-Screen TUI (Ink v8 + React 19):** Tampilan **Obsidian Dark (`#08090A`)** dengan sidebar real-time (model aktif, token `in`/`out`, context gauge, `git status`, status `/undo`, dan mini-trajectory), Markdown rendering, mouse wheel + draggable scrollbar (`/mouse`), serta throttle render streaming `140 ms` + ANSI line caching agar CPU tetap rendah saat streaming panjang.
- **Ramah Pemula & Aman Secara Default:** Belum punya config? Jalankan `acode` untuk masuk **Onboarding Wizard 30 detik**, pesan error berbahasa Indonesia dengan solusi jelas, mode `SAFE` granular dengan preview diff penuh (`[D]`) & badge diff berwarna (`+added` / `-removed`), serta **`/undo`** untuk membatalkan edit file terakhir tanpa harus paham Git.
- **Workflow Coding Profesional:**
  - **`@file` Mention & Lampiran Gambar:** Ketik `@src/...` untuk autocomplete file proyek, atau lampirkan screenshot/gambar dari luar workspace via `@path`, drag-and-drop, atau `/attach`.
  - **Eksekusi Cepat & Terstruktur:** Parallel read-only tools (`read_file`, `search_files`, `list_files`), filter `.gitignore` otomatis, `post_edit` hooks, batas default **50 langkah** (`--max-steps`), auto-compact riwayat panjang, dan auto-retry 429/5xx.
  - **Observabilitas & Navigasi:** Fase thinking kontekstual, live preview kode saat tool-call berjalan, **Trajectory Inspector** (`Ctrl+T`), salin jawaban/kode ke clipboard (`/copy` / `Ctrl+Y`), dan `/collapse` (`Ctrl+E`).
  - **Sesi Persistent & Workspace Switcher:** Auto-save sesi, kotak resume cepat di Welcome Screen (`Ctrl+R`), kelola/hapus sesi (`/sessions`), pindah folder on-the-fly (`Ctrl+O` / `/cd` / `-C`), dan **pipe stdin** di one-shot mode (`git diff | acode -p "review diff ini"`).
- **Auto-Update & Windows-First Reliability:** Perintah `acode update` dengan detail tarball/shasum transparan & startup auto-update opsional; CRLF-safe `edit_file`, proteksi symlink & path traversal, non-blocking `run_command` dengan `Ctrl+C` turn-abort, dan otomatis membaca `AGENTS.md` / `CLAUDE.md`.

---

## Instalasi & Quickstart

**Prasyarat:** Node.js `>=22.0.0` (hanya 2 runtime dependency ringan: `ink` v8 & `react` v19, pure JavaScript ESM tanpa langkah compile).

### 1. Install Global via npm
```bash
npm install -g agentikcode
```
Atau langsung coba tanpa install:
```bash
npx agentikcode
```
Setelah terpasang, perintah **`agentikcode`** dan **`acode`** bisa dipanggil dari folder project mana saja.

*(Untuk development dari source: `git clone https://github.com/agentikmyid/agentik-code.git && cd agentik-code && npm install && npm link`.)*

### 2. Mulai Coding (Auto Onboarding Wizard)
Jalankan di folder project kamu:
```bash
cd /path/ke/project-kamu
acode
```
Jika belum punya API Key, **Agentik Code** otomatis membuka **Setup Wizard 30 detik** (buat API Key prabayar QRIS mulai **Rp 5.000** di **[Client Portal Agentik.my.id](https://agentik.my.id/dashboard)** — disarankan pakai **[Virtual Child Key + Spend Limit](https://agentik.my.id/artikel/kontrol-api-key-mandiri-roll-key-spend-limit)**).

Kamu juga bisa login manual kapan saja lewat `acode login` (tersimpan di `~/.agentik-code/config.json`, atau via env `AGENTIK_API_KEY`).

---

## Contoh Penggunaan

### Sesi Interaktif Full-Screen TUI (Default)
```bash
# Default hemat pakai gemini-4-hydrogen (konteks 1M) — otomatis wizard jika belum login
acode

# Langsung mulai di folder project tertentu atau lanjutkan sesi terakhir
acode -C ./project-lain
acode --resume
acode -c

# Langsung pakai Gemini 4 Neon, DeepSeek V4.1, atau mode detail (--verbose)
acode -m neon
acode -m deepseek --verbose

# Mode autopilot tanpa konfirmasi atau mode teks klasik (--plain)
acode --auto
acode --plain
```

### Mode One-Shot (`-p`) & Pipe Stdin
```bash
# Audit struktur repo atau lampirkan file spesifik via @file
acode -p "Jelaskan arsitektur @src/cli.js dan sebutkan potensi bug terbesar"

# Review git diff langsung lewat pipe stdin
git diff | acode -p "Review diff ini dan soroti potensi bug"

# Fix bug & jalankan test otomatis
acode --auto -m neon -p "Jalankan npm test, perbaiki test yang gagal, lalu verifikasi lagi"
```

### Utilitas Bawaan
```bash
acode login                     # Setup / ubah API Key Agentik & model default
acode models                    # Tampilkan 8 model terverifikasi & alias cepat
acode doctor                    # Cek konektivitas ke api.agentik.my.id
acode update                    # Update ke versi terbaru di npm (--check | -y | --auto-on | --auto-off)
acode help                      # Bantuan lengkap semua opsi CLI
```

---

## Shortcut & Slash Commands di Dalam Sesi

### Shortcut Keyboard TUI
| Shortcut | Fungsi |
| :--- | :--- |
| `Ctrl+P` | Buka **Model Picker** interaktif (8 model AI Agentik) |
| `Ctrl+O` | Buka **Workspace Picker** (jelajah folder & recent workspaces) |
| `Ctrl+R` | Lanjutkan sesi terakhir workspace (dari Welcome Screen) |
| `Ctrl+T` | Buka **Trajectory Inspector** (ringkasan turn & lompat langkah) |
| `Ctrl+B` | Tampilkan / sembunyikan **Sidebar kanan** |
| `Ctrl+Y` | Salin jawaban terakhir ke clipboard (`/copy`) |
| `Ctrl+E` | Ringkas / buka blok thinking & tool (saat input kosong) |
| `Ctrl+J` / `Shift+Enter` | Baris baru (input multiline; bracketed paste otomatis aman) |
| `PgUp` / `PgDn` / Mouse Wheel | Scroll riwayat percakapan (`End` / `Ctrl+↓` ke bawah) |
| `Ctrl+C` | Batalkan giliran aktif (tanpa keluar sesi) · 2× di prompt kosong untuk keluar |
| `↑/↓` / `←/→` + `Enter` | Pilih opsi konfirmasi `SAFE MODE` (`Y` / `N` / `A` / `Esc` / `D` diff penuh) |

### Slash Commands
| Perintah | Fungsi |
| :--- | :--- |
| `/model [id\|alias]` | Buka Model Picker atau ganti model langsung (`fast`, `think`, `neon`, `deep`, `deepseek`, `glm`) |
| `/theme [nama]` | Buka Theme Picker (live preview + full surface background) atau ganti tema warna TUI (`obsidian-gold`, `opencode`, `vesper`, `github-dark`, `github-dimmed`, `tokyo-night`, `catppuccin-mocha`, `dracula`, `one-dark`, `rose-pine`, `kanagawa`, `nord`, `gruvbox-dark`) |
| `/icons [unicode\|nerd]` | Toggle / ganti mode ikon TUI (`unicode` default aman semua terminal, atau `nerd` jika terminal memakai [Nerd Fonts](https://github.com/ryanoasis/nerd-fonts)) |
| `/workspace [path]` / `/cd <path>` | Buka Workspace Picker atau pindah langsung ke folder lain (`..`, `~`, path relatif/absolut) |
| `/sessions [delete <id>\|clear]` | Lanjutkan, hapus satu sesi, atau bersihkan semua sesi tersimpan |
| `/attach <path\|clear>` | Lampirkan foto/gambar (mendukung path di luar workspace) atau bersihkan lampiran |
| `/undo` | Batalkan perubahan file terakhir yang dilakukan agent |
| `/compact` | Ringkas riwayat percakapan panjang agar hemat token |
| `/copy [code]` | Salin jawaban terakhir (atau blok kode terakhir) ke clipboard |
| `/trajectory` | Buka Trajectory Inspector & lompat ke langkah tertentu (`Ctrl+T`) |
| `/collapse` | Ringkas / buka blok thinking & output tool |
| `/verbose` | Toggle mode detail (latency ms, token per step, argumen & output tool) |
| `/sidebar` | Toggle sidebar kanan (`Ctrl+B`) |
| `/mouse` | Toggle scroll mouse & drag slider vs select/paste native terminal |
| `/thinking` | Toggle tampilan reasoning/thinking model |
| `/auto` | Toggle mode `SAFE` vs `AUTO-APPROVE` |
| `/tokens` | Cek total pemakaian token sesi (`in`/`out`) |
| `/diff` | Lihat ringkasan `git diff --stat` hasil edit agent |
| `/clear` | Bersihkan layar chat (konteks percakapan tetap aktif) |
| `/new` | Mulai sesi baru & reset konteks percakapan |
| `/help` | Tampilkan panduan shortcut & perintah |
| `/exit` | Keluar dari sesi |

---

## Daftar Model & Alias Cepat

Lihat katalog lengkap & status real-time di **[agentik.my.id/models](https://agentik.my.id/models)**:

| Alias | Model ID | Konteks | Cocok Untuk |
| :--- | :--- | :---: | :--- |
| `fast` | `gemini-4-hydrogen` | 1M | Default harian, eksplorasi codebase, iterasi cepat |
| `think` | `gemini-4-hydrogen-thinking` | 1M | Debugging menengah & code review |
| `neon` / `pro` | `gemini-4-neon` | 1M | Refactoring multi-file & arsitektur |
| `deep` | `gemini-4-neon-thinking` | 1M | Bug rumit & desain sistem kritis |
| `deepseek` | `deepseek-v4.1-flash` | 1M | Coding cepat, algoritma & backend |
| `glm-flash` | `glm-5.3-flash` | 1M | Tugas ringan throughput tinggi |
| `glm-flashx` | `glm-5.3-flashx` | 1M | Workflow agent cepat |
| `glm` | `glm-5.3` | 1M | Penalaran mendalam & strategis |

---

## Pengembangan, Arsitektur & Pengujian

```bash
npm test
```

Suite test (**45 test**, Node built-in `node:test`) mencakup proteksi path traversal & symlink, `.gitignore` filtering, CRLF-safe `edit_file`, async `run_command` + `AbortSignal`, parallel read-only tools, granular SAFE permissions, `post_edit` hooks, SSE streaming + `reasoning_content` + `<think>` parser, retry HTTP 429, `/undo`, `@file` & lampiran gambar eksternal, session save/resume/delete, `/compact`, `/verbose`, auto-update, dan TUI Ink v8 (keyboard, mouse proxy, scrollbar, diff badge berwarna, serta Welcome Screen).

- Dokumentasi arsitektur internal: **[ARCHITECTURE.md](ARCHITECTURE.md)**
- Riwayat rilis lengkap: **[CHANGELOG.md](CHANGELOG.md)**

---

## Ekosistem Repositori Agentik Lainnya

- **[agentik-cli](https://github.com/agentikmyid/agentik-cli)** — CLI utilitas untuk cek gateway, benchmark latency, dan auto-generate config Cursor, Claude Code CLI, Codex, OpenCode, & n8n.
- **[cara-pakai-claude-cursor-tanpa-kartu-kredit](https://github.com/agentikmyid/cara-pakai-claude-cursor-tanpa-kartu-kredit)** — Panduan lengkap & folder `configs/` siap pakai untuk IDE, CLI, dan workflow AI.
- **[financial-ai-agent-architectures](https://github.com/agentikmyid/financial-ai-agent-architectures)** — 12 bab arsitektur & kode Python Multi-Agent Trading System dan Agentic RAG Keuangan.
- **[Profil Resmi @agentikmyid](https://github.com/agentikmyid)** — Ringkasan ekosistem dan tautan resmi.

---

Mulai tanpa kartu kredit (QRIS mulai Rp 5.000): **[Daftar di Agentik.my.id](https://agentik.my.id/login#register)** · Status Layanan: **[agentik.my.id/status](https://agentik.my.id/status)** · Telegram: **[@agentikmyid](https://t.me/agentikmyid)**.

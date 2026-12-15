# ⚡ Agentik Code (`agentikcode`)

[![Website](https://img.shields.io/badge/Gateway-agentik.my.id-0070f3?style=flat-square&logo=cloudflare&logoColor=white)](https://agentik.my.id)
[![Models](https://img.shields.io/badge/Models-Gemini%204%20%7C%20DeepSeek%20V4.1%20%7C%20GLM%205.3-00A67E?style=flat-square)](https://agentik.my.id/models)
[![Payment](https://img.shields.io/badge/Pembayaran-QRIS%20Mulai%20Rp10K-E31E24?style=flat-square)](https://agentik.my.id/dashboard)
[![Node](https://img.shields.io/badge/Node.js-%3E%3D18%20Zero--Deps-339933?style=flat-square&logo=node.js&logoColor=white)](package.json)
[![License](https://img.shields.io/badge/License-MIT-blue?style=flat-square)](LICENSE)

**Autonomous AI Coding Agent CLI** berbasis terminal (alternatif ringan mirip Claude Code / OpenCode) yang langsung terhubung ke **[Agentik.my.id](https://agentik.my.id)** — bayar prabayar pakai **QRIS mulai Rp 10.000** tanpa kartu kredit USD.

*Zero-dependency Node.js 18+ terminal coding agent with multi-step tool calling, SSE streaming, safe diff confirmation, and instant model switching across Gemini 4, DeepSeek V4.1, and GLM 5.3.*

---

## ✨ Kenapa Pakai Agentik Code?

Dirancang untuk **pemula sampai profesional** (*Progressive Disclosure* — ramah di permukaan, dalam & cepat untuk workflow serius):

- **Full-Screen TUI Bergaya OpenCode + Sidebar Kanan:** Begitu menjalankan `acode`, terminal berubah menjadi aplikasi coding agent khusus bernuansa **Obsidian + Champagne Gold** lengkap dengan sidebar real-time (model, token, context bar, file termodifikasi `git status`, dan status `/undo`), Markdown rendering, dan mouse-wheel / `PgUp`/`PgDn` scroll.
- **Ramah Pemula Sejak Detik Pertama:** Belum punya config? Jalankan `acode` langsung masuk **Onboarding Wizard 30 detik**, pesan error berbahasa Indonesia dengan solusi jelas, mode `SAFE` dengan pilihan navigasi panah (`↑/↓` + `Enter` atau shortcut `Y/N/A/Esc`), serta **`/undo`** untuk membatalkan edit file terakhir tanpa harus paham Git.
- **Workflow Profesional Cepat:**
  - **`@file` Mention + Autocomplete:** Ketik `@src/...` untuk langsung melampirkan konteks file ke prompt.
  - **Pindah Workspace On-the-Fly (`Ctrl+O` / `/cd` / `-C`):** Jelajahi folder atau lompat ke recent workspace tanpa keluar sesi.
  - **Model Picker Interaktif (`Ctrl+P` / `/model`):** Ganti seketika antara 8 model AI (`fast`, `think`, `neon`, `deep`, `deepseek`, `glm`) lengkap dengan dukungan streaming `reasoning_content`.
  - **Sesi Persistent & Hemat Token:** Auto-save sesi (`/sessions`, `--resume`), riwayat panah `↑/↓` tersimpan, `/compact`, `/verbose`, auto-retry 429/5xx, dan **pipe stdin** di one-shot mode (`git diff | acode -p "review diff ini"`).
- **Zero Dependencies & Windows-First Reliability:** Cukup Node.js 18+ tanpa install ratusan paket; CRLF-safe `edit_file`, proteksi symlink & path traversal, non-blocking `run_command` dengan `Ctrl+C` turn-abort, dan otomatis membaca `AGENTS.md` / `CLAUDE.md`.

---

## 🚀 Instalasi & Quickstart

### 1. Install Global via npm (Paling Cepat)
```bash
npm install -g agentikcode
```
Atau langsung coba tanpa install:
```bash
npx agentikcode
```
Setelah terpasang, perintah **`agentikcode`**, **`acode`**, dan **`agentik-code`** bisa dipanggil dari folder project mana saja.

*(Untuk kontributor / development dari source: `git clone https://github.com/agentikmyid/agentik-code.git && cd agentik-code && npm link`.)*

### 2. Mulai Coding (Auto Onboarding Wizard)
Cukup jalankan di folder project kamu:
```bash
cd /path/ke/project-kamu
agentikcode
```
Jika belum punya API Key, **Agentik Code** otomatis membuka **Setup Wizard 30 detik** (buat API Key prabayar QRIS mulai Rp 10.000 di **[Client Portal Agentik.my.id](https://agentik.my.id/dashboard)** — disarankan pakai **[Virtual Child Key + Spend Limit](https://agentik.my.id/artikel/kontrol-api-key-mandiri-roll-key-spend-limit)**).

Kamu juga bisa login manual kapan saja lewat `agentikcode login` (tersimpan di `~/.agentik-code/config.json`, atau via env `AGENTIK_API_KEY`).

---

## 💻 Contoh Penggunaan

### Sesi Interaktif Full-Screen TUI (Default)
```bash
# Default hemat pakai gemini-4-hydrogen (konteks 1M) — otomatis wizard jika belum login
acode

# Langsung mulai di folder project tertentu atau lanjutkan sesi terakhir
acode -C ./project-lain
acode --resume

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
acode login    # Setup / ubah API Key Agentik & model default
acode models   # Tampilkan 8 model terverifikasi & alias cepat
acode doctor   # Cek konektivitas ke api.agentik.my.id
acode help     # Bantuan lengkap
```

---

## ⌨️ Shortcut & Slash Commands di Dalam Sesi

### Shortcut Keyboard TUI
| Shortcut | Fungsi |
| :--- | :--- |
| `Ctrl+P` | Buka **Model Picker** interaktif (8 model AI Agentik) |
| `Ctrl+O` | Buka **Workspace Picker** (jelajah folder & recent workspaces) |
| `Ctrl+B` | Tampilkan / sembunyikan **Sidebar kanan** |
| `Ctrl+J` / `Shift+Enter` | Baris baru (input multiline; paste panjang otomatis aman) |
| `PgUp` / `PgDn` / Mouse Wheel | Scroll riwayat percakapan |
| `Ctrl+C` | Batalkan giliran aktif (tanpa keluar sesi) · 2x di prompt kosong untuk keluar |
| `↑/↓` / `←/→` + `Enter` | Pilih opsi konfirmasi `SAFE MODE` (`Y` / `N` / `Always` / `Esc`) |

### Slash Commands
| Perintah | Fungsi |
| :--- | :--- |
| `/model [id\|alias]` | Buka Model Picker atau ganti model langsung (`fast`, `think`, `neon`, `deep`, `deepseek`, `glm`) |
| `/models` | Buka interactive Model Picker (`Ctrl+P`) |
| `/workspace [path]` / `/cd <path>` | Buka Workspace Picker atau pindah langsung ke folder lain (`..`, `~`, path relatif/absolut) |
| `/sessions` | Pilih & lanjutkan sesi percakapan tersimpan |
| `/undo` | Batalkan perubahan file terakhir yang dilakukan agent (rollback aman tanpa perlu paham Git) |
| `/compact` | Ringkas riwayat percakapan panjang agar hemat token |
| `/verbose` | Toggle mode detail (latency ms, token per step, argumen & output tool lengkap) |
| `/sidebar` | Toggle sidebar kanan (`Ctrl+B`) |
| `/thinking` | Toggle tampilan reasoning/thinking model |
| `/auto` | Toggle mode `SAFE` vs `AUTO-APPROVE` |
| `/tokens` | Cek total pemakaian token sesi |
| `/diff` | Lihat ringkasan `git diff --stat` hasil edit agent |
| `/clear` | Reset riwayat percakapan (mulai sesi baru) |
| `/exit` | Keluar dari sesi |

---

## 🧠 Daftar Model & Alias Cepat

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

## 🧪 Pengembangan & Pengujian

```bash
npm test
```

Suite test (18 test) mencakup proteksi path traversal & symlink, CRLF-safe `edit_file`, async `run_command` + `AbortSignal`, SSE streaming + `reasoning_content`, retry HTTP 429, `/undo`, `@file` mention, session save/resume, `/compact`, `/verbose`, workspace switcher, dan renderer TUI full-screen + sidebar.

---

## 🌐 Ekosistem Repositori Agentik Lainnya

- 🛠️ **[agentik-cli](https://github.com/agentikmyid/agentik-cli)** — CLI utilitas untuk cek gateway, benchmark latency, dan auto-generate config Cursor, Claude Code CLI, Codex, OpenCode, & n8n.
- ⚡ **[cara-pakai-claude-cursor-tanpa-kartu-kredit](https://github.com/agentikmyid/cara-pakai-claude-cursor-tanpa-kartu-kredit)** — Panduan lengkap & folder `configs/` siap pakai untuk IDE, CLI, dan workflow AI.
- 🏛️ **[financial-ai-agent-architectures](https://github.com/agentikmyid/financial-ai-agent-architectures)** — 12 bab arsitektur & kode Python Multi-Agent Trading System dan Agentic RAG Keuangan.
- 🏠 **[Profil Resmi @agentikmyid](https://github.com/agentikmyid)** — Ringkasan ekosistem dan tautan resmi.

---

Mulai tanpa kartu kredit (QRIS mulai Rp 10.000): **[Daftar di Agentik.my.id](https://agentik.my.id/login#register)** · Status Layanan: **[agentik.my.id/status](https://agentik.my.id/status)** · Telegram: **[@agentikmyid](https://t.me/agentikmyid)**.

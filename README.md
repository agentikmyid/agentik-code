# ⚡ Agentik Code (`agentik-code`)

[![Website](https://img.shields.io/badge/Gateway-agentik.my.id-0070f3?style=flat-square&logo=cloudflare&logoColor=white)](https://agentik.my.id)
[![Models](https://img.shields.io/badge/Models-Gemini%204%20%7C%20DeepSeek%20V4.1%20%7C%20GLM%205.3-00A67E?style=flat-square)](https://agentik.my.id/models)
[![Payment](https://img.shields.io/badge/Pembayaran-QRIS%20Mulai%20Rp10K-E31E24?style=flat-square)](https://agentik.my.id/dashboard)
[![Node](https://img.shields.io/badge/Node.js-%3E%3D18%20Zero--Deps-339933?style=flat-square&logo=node.js&logoColor=white)](package.json)
[![License](https://img.shields.io/badge/License-MIT-blue?style=flat-square)](LICENSE)

**Autonomous AI Coding Agent CLI** berbasis terminal (alternatif ringan mirip Claude Code / OpenCode) yang langsung terhubung ke **[Agentik.my.id](https://agentik.my.id)** — bayar prabayar pakai **QRIS mulai Rp 10.000** tanpa kartu kredit USD.

*Zero-dependency Node.js 18+ terminal coding agent with multi-step tool calling, SSE streaming, safe diff confirmation, and instant model switching across Gemini 4, DeepSeek V4.1, and GLM 5.3.*

---

## ✨ Kenapa Pakai Agentik Code?

- **Agentic Tool-Calling Nyata:** Bisa membaca codebase (`list_dir`, `search_files`, `read_file`), mengedit kode dengan preview diff (`edit_file`, `write_file`), hingga menjalankan test/build (`run_command`).
- **Aman Secara Default (Safe Mode):** Setiap edit file dan eksekusi perintah shell meminta konfirmasi `[y/N]` lengkap dengan proteksi *path traversal* agar agent tidak bisa keluar dari folder workspace. Aktifkan `--auto` atau `/auto` jika ingin mode autopilot.
- **Ganti Model di Tengah Sesi (`/model`):** Mulai hemat pakai `gemini-4-hydrogen` (`fast`), lalu pindah seketika ke `gemini-4-neon` (`neon`), `gemini-4-neon-thinking` (`deep`), `deepseek-v4.1-flash` (`deepseek`), atau `glm-5.3` (`glm`) saat menghadapi bug berat.
- **Zero Dependencies & Project-Aware:** Cukup Node.js 18+ tanpa install ratusan paket; otomatis membaca `AGENTS.md` / `CLAUDE.md` jika ada di root project.
- **Mode Interaktif & One-Shot (`-p`):** Bisa dipakai ngobrol interaktif di terminal maupun dijalankan satu kali untuk otomasi/skrip CI.

---

## 🚀 Instalasi & Quickstart

### 1. Clone & Pasang Perintah Global
```bash
git clone https://github.com/agentikmyid/agentik-code.git
cd agentik-code
npm link
```

Setelah `npm link`, perintah `agentik-code` (dan shortcut `acode`) bisa dipanggil dari folder project mana saja.

### 2. Login dengan API Key Agentik (QRIS)
Buat API Key di **[Client Portal Agentik.my.id](https://agentik.my.id/dashboard)** (disarankan pakai **[Virtual Child Key + Spend Limit](https://agentik.my.id/artikel/kontrol-api-key-mandiri-roll-key-spend-limit)**), lalu jalankan:

```bash
agentik-code login
```
*(API Key tersimpan lokal di `~/.agentik-code/config.json`, atau bisa juga lewat environment variable `AGENTIK_API_KEY`.)*

### 3. Mulai Coding di Folder Project Anda
```bash
cd /path/ke/project-kamu
agentik-code
```

---

## 💻 Contoh Penggunaan

### Sesi Interaktif (Default)
```bash
# Default hemat pakai gemini-4-hydrogen (konteks 1M)
agentik-code

# Langsung mulai dengan Gemini 4 Neon atau DeepSeek V4.1
agentik-code -m neon
agentik-code -m deepseek

# Mode autopilot tanpa prompt konfirmasi [y/N]
agentik-code --auto
```

### Mode One-Shot (`-p`)
```bash
# Audit struktur repo (read-only)
agentik-code -p "Jelaskan arsitektur project ini dan sebutkan potensi bug terbesar"

# Fix bug & jalankan test otomatis
agentik-code --auto -m neon -p "Jalankan npm test, perbaiki test yang gagal, lalu verifikasi lagi"
```

### Utilitas Bawaan
```bash
agentik-code models   # Tampilkan 8 model terverifikasi & alias cepat
agentik-code doctor   # Cek konektivitas ke api.agentik.my.id
agentik-code help     # Bantuan lengkap
```

---

## ⌨️ Slash Commands di Dalam Sesi

| Perintah | Fungsi |
| :--- | :--- |
| `/model <id\|alias>` | Ganti model on-the-fly (`fast`, `think`, `neon`, `deep`, `deepseek`, `glm`) |
| `/models` | Tampilkan katalog 8 model AI Agentik |
| `/auto` | Toggle mode konfirmasi `[y/N]` vs autopilot |
| `/tokens` | Cek total pemakaian token sesi |
| `/diff` | Lihat ringkasan `git diff --stat` hasil edit agent |
| `/clear` | Reset riwayat percakapan |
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

Suite test mencakup proteksi path traversal, eksekusi workspace tools, SSE streaming tool-calling loop end-to-end, dan uji penolakan konfirmasi safety.

---

## 🌐 Ekosistem Repositori Agentik Lainnya

- 🛠️ **[agentik-cli](https://github.com/agentikmyid/agentik-cli)** — CLI utilitas untuk cek gateway, benchmark latency, dan auto-generate config Cursor, Claude Code CLI, Codex, OpenCode, & n8n.
- ⚡ **[cara-pakai-claude-cursor-tanpa-kartu-kredit](https://github.com/agentikmyid/cara-pakai-claude-cursor-tanpa-kartu-kredit)** — Panduan lengkap & folder `configs/` siap pakai untuk IDE, CLI, dan workflow AI.
- 🏛️ **[financial-ai-agent-architectures](https://github.com/agentikmyid/financial-ai-agent-architectures)** — 12 bab arsitektur & kode Python Multi-Agent Trading System dan Agentic RAG Keuangan.
- 🏠 **[Profil Resmi @agentikmyid](https://github.com/agentikmyid)** — Ringkasan ekosistem dan tautan resmi.

---

Mulai tanpa kartu kredit (QRIS mulai Rp 10.000): **[Daftar di Agentik.my.id](https://agentik.my.id/login#register)** · Status Layanan: **[agentik.my.id/status](https://agentik.my.id/status)** · Telegram: **[@agentikmyid](https://t.me/agentikmyid)**.

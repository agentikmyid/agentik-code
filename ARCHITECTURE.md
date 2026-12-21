# Arsitektur, Fungsi, dan Istilah — Agentik Code (`agentikcode`)

Dokumen ini merangkum peta visual arsitektur, daftar modul dan fungsi utama, serta glosarium istilah pada **Agentik Code** (`agentikcode` / `acode` v2.1.1).

## 1. Bagan Visual Arsitektur & Alur Kerja

```mermaid
flowchart TD
    BIN["Entry Point (bin/agentik-code.js)"] --> CLI["CLI Orchestrator (src/cli.js)"]
    CLI --> CFG["Config & Auth (src/config.js)"]
    CLI --> UPD["Update Checker (src/update.js)"]
    CLI --> MODE{"Mode Eksekusi"}

    MODE -->|"Interaktif (Default)"| TUI["TUI Runner (src/tui/app.js)"]
    MODE -->|"One-shot / --plain"| PLAIN["Plain UI (src/ui.js)"]

    subgraph TUI_LAYER["Lapisan TUI berbasis Ink + React (src/tui/)"]
        TUI --> INK["App Shell (ink/App.js)"]
        INK --> HDR["Header & Sidebar (Header.js, Sidebar.js)"]
        INK --> TL["Timeline & Trajectory (Timeline.js)"]
        INK --> INP["Input & Autocomplete (InputBar.js, input.js)"]
        INK --> CNF["Konfirmasi SAFE (ConfirmBar.js, Modals.js)"]
    end

    TUI --> AGENT["Agent Loop (src/agent.js)"]
    PLAIN --> AGENT

    AGENT --> CLIENT["API Client & SSE Watchdog (src/client.js)"]
    AGENT --> TOOLS["Workspace Tools (src/tools.js)"]
    AGENT --> HOOKS["Post-Edit Hooks & Trust (src/hooks.js)"]
    AGENT --> SESS["Session, Undo, Prune & Compact (src/session.js)"]
    CLI --> INIT["AGENTS.md Generator (src/init.js)"]
    TUI --> INIT

    CLIENT <-->|"Chat Completion + Stream"| GW["Agentik.my.id API Gateway"]
    TOOLS <-->|"Read / Write / Edit / Exec"| WS["Local Workspace & Shell"]
    HOOKS <-->|"Trusted post_edit Commands"| WS
```

## 2. Struktur Modul & Fungsi Utama

| Modul / Folder | Fungsi Kunci | Peran Utama |
| :--- | :--- | :--- |
| `bin/agentik-code.js` | Binary launcher | Titik masuk perintah `agentikcode` dan `acode`. |
| `src/cli.js` | `parseCliArgs`, `runCli`, `promptMaskedSecret`, `maskApiKey` | Parsing argumen CLI (`-p`, `--resume`, `--auto`, `--plain`), onboarding API key, dan memilih mode TUI atau plain. |
| `src/config.js` | `resolveRuntimeConfig`, `loadSavedConfig`, `saveConfig`, `resolveModelAlias` | Mengelola konfigurasi lokal, endpoint, daftar `VERIFIED_MODELS`, alias model, serta `DEFAULT_MODEL` dan batas langkah (`DEFAULT_MAX_STEPS`). |
| `src/agent.js` | `runAgentTurn`, `buildSystemPrompt`, `summarizeToolCall`, `isToolPreApproved`, `readGitBranch`, `readGitChangedFiles` | Otak utama agent: menyusun system prompt beserta konteks Git, menjalankan loop berpikir-panggil-tool, penegakan Mode PLAN (read-only), granular pre-approval, auto-pruning antar-giliran, dan read-loop guard otomatis. |
| `src/client.js` | `createChatCompletion`, `parseSseStream`, `parseRetryAfterMs`, `formatApiError` | Komunikasi HTTP ke API Gateway, parsing streaming SSE real-time (`<think>` & tool call delta), stream idle watchdog (`idleTimeoutMs`), auto-retry HTTP 429/disconnect prematur, dan terjemahan error ramah pengguna. |
| `src/tools.js` | `executeTool`, `resolveInsideWorkspace`, `listDirTool`, `searchFilesTool`, `readFileTool`, `writeFileTool`, `editFileTool`, `runCommandTool` | Menyediakan 6 tool lokal lengkap dengan validasi keamanan path/symlink workspace, `.gitignore` filtering, eksekusi paralel read-only, CRLF-safe editing, dan daftar `MUTATING_TOOLS`. |
| `src/hooks.js` | `loadProjectHooks`, `getProjectHooksHash`, `isProjectHooksTrusted`, `trustProjectHooks`, `getMatchingPostEditCommands`, `runPostEditHooks` | Menjalankan hook otomatis `post_edit` (linter/formatter/test) setelah edit file, lengkap dengan verifikasi SHA-256 trust store agar `.agentik-hooks.json` tidak dieksekusi tanpa izin eksplisit. |
| `src/init.js` | `generateAgentsMdContent`, `initAgentsMd` | Memindai stack/script/struktur workspace untuk membuat file `AGENTS.md` otomatis melalui perintah `/init` (dan `/init --force`). |
| `src/session.js` | `saveSession`, `loadSession`, `listSessions`, `deleteSession`, `clearAllSessions`, `createUndoManager`, `expandFileMentions`, `compactConversation`, `pruneOldToolOutputs`, `pruneOldImages`, `shouldAutoCompact`, `listWorkspaceBrowserEntries` | Persistensi sesi chat, snapshot rollback multi-turn (`/undo` & `/rewind`), ekspansi `@file` & lampiran gambar, kompresi konteks (`/compact`), auto-pruning output tool/gambar lama (dengan `protectCurrentUserTurn`), dan perpindahan workspace. |
| `src/tui/` & `src/tui/ink/` | `runTuiApp`, `AgentikTuiApp`, `Header`, `Sidebar`, `Timeline`, `InputBar`, `ConfirmBar`, `Modals`, `createInputParser`, `copyToClipboard` | Antarmuka layar penuh (React + Ink): animasi berpikir, streaming preview argumen tool, granular `ConfirmBar` (izinkan sekali / edit / prefix / selalu), dynamic `Sidebar` (konteks, token, status PLAN/SAFE/AUTO), slash command (`/plan`, `/init`, `/rewind`), mouse scroll, dan clipboard. |
| `src/ui.js` | `style` | Utilitas styling ANSI untuk mode non-TUI (`--plain`) dan output CLI standar. |
| `src/update.js` | `compareSemver`, `isNewerVersion`, `readUpdateCache`, `writeUpdateCache` | Mengecek versi terbaru paket `agentikcode` di npm registry secara berkala dengan cache lokal. |

## 3. Istilah Penting di Agentik Code

- **TUI (Terminal User Interface):** Antarmuka layar penuh di terminal yang dibangun dengan **Ink** dan **React** (`src/tui/ink/`), terdiri dari Header, Timeline, Sidebar, InputBar, dan ConfirmBar.
- **Agent Turn:** Satu siklus penuh di `runAgentTurn()` sejak user mengirim prompt, AI melakukan penalaran, memanggil satu atau beberapa tool secara berulang (maksimal `DEFAULT_MAX_STEPS = 50`), hingga menghasilkan jawaban akhir.
- **SSE (Server-Sent Events) Streaming:** Mekanisme di `parseSseStream()` untuk menampilkan teks jawaban, proses berpikir (*thinking/reasoning*), dan pratinjau argumen tool secara langsung sebelum respons selesai.
- **SAFE Mode vs AUTO Mode (`--auto`):** Pada mode default (**SAFE**), `ConfirmBar` akan meminta izin user setiap kali agent hendak menjalankan tool yang mengubah sistem. Pada mode **AUTO**, eksekusi berjalan otomatis tanpa konfirmasi per langkah.
- **Mutating Tools:** Kelompok tool berisiko mengubah file atau sistem (`write_file`, `edit_file`, `run_command`), dibedakan dari tool baca-saja (`list_dir`, `search_files`, `read_file`).
- **Workspace Sandbox Check (`resolveInsideWorkspace`):** Pengaman path agar seluruh operasi file dan symlink tetap berada di dalam folder workspace aktif.
- **Undo Manager & Rewind (`/undo` / `/rewind`):** Pencatat snapshot file sebelum dimodifikasi oleh agent sehingga perubahan bisa dikembalikan (*rollback*) satu langkah (`/undo`) atau mundur multi-turn (`/rewind`) dengan aman.
- **Mode PLAN (`/plan`):** Mode baca-saja (*read-only*) di `runAgentTurn()` yang memblokir seluruh `MUTATING_TOOLS` agar agent menyusun rencana analisis dulu tanpa mengubah file atau menjalankan perintah shell.
- **Project Init (`/init`):** Generator otomatis file `AGENTS.md` lewat `initAgentsMd()` di `src/init.js` berdasarkan deteksi stack (`package.json`, `pyproject.toml`, `Cargo.toml`, `go.mod`) dan struktur direktori workspace.
- **Hook Trust Verification (`src/hooks.js`):** Penyimpanan hash SHA-256 `.agentik-hooks.json` (`trustProjectHooks()`) sehingga hook `post_edit` wajib disetujui user terlebih dahulu dan otomatis meminta konfirmasi ulang jika isi file hook berubah.
- **Context Auto-Pruning (`pruneOldToolOutputs`, `pruneOldImages`):** Meringkas output tool dan lampiran gambar pada giliran lama secara otomatis saat estimasi token melewati `DEFAULT_AUTO_PRUNE_MIN_TOKENS` (`40.000`), dijalankan hanya sebelum loop step dan menjaga giliran aktif tetap utuh (`protectCurrentUserTurn: true`) demi cache hit upstream.
- **Read-Loop Guard (`src/agent.js`):** Penjaga otomatis per giliran yang memberi peringatan pada pembacaan duplikat ke-2 dan menghentikan loop pada pengulangan identik ke-3 / baca ulang file sama ke-5 tanpa edit (reset otomatis setelah `edit_file`/`write_file`).
- **Stream Idle Watchdog (`src/client.js`):** Pemantau `idleTimeoutMs` pada aliran SSE dan retry terukur (`parseRetryAfterMs`) untuk mencegah sesi macet saat koneksi upstream terputus di tengah stream.
- **Dynamic Sidebar (`src/tui/ink/Sidebar.js`):** Panel samping adaptif di TUI yang menampilkan ringkasan sesi, penggunaan token, gauge batas konteks model, dan indikator mode (`SAFE`/`AUTO`/`PLAN`) sesuai ukuran layar terminal.
- **Trajectory:** Ringkasan visual langkah-langkah eksekusi tool dan status berpikir agent di dalam Timeline (`buildTrajectoryItems()`).
- **`@file` Mention:** Fitur penyebutan file dengan autocomplete (`getAtMentionContext`, `expandFileMentions`) untuk menyisipkan isi file workspace langsung ke prompt.
- **Context Compaction (`/compact`):** Meringkas riwayat percakapan lama lewat `compactConversation()` agar penggunaan token tetap hemat dan tidak melewati batas konteks model.
- **Session Resume (`--resume` / `/sessions`):** Penyimpanan dan pemuatan ulang histori percakapan per workspace di direktori lokal `~/.agentik-code/`.

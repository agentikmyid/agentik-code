# Arsitektur, Fungsi, dan Istilah — Agentik Code (`agentikcode`)

Dokumen ini merangkum peta visual arsitektur, daftar modul dan fungsi utama, serta glosarium istilah pada **Agentik Code** (`agentikcode` / `acode` v2.1.0).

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

    AGENT --> CLIENT["API Client & SSE Stream (src/client.js)"]
    AGENT --> TOOLS["Workspace Tools (src/tools.js)"]
    AGENT --> SESS["Session, Undo & Compact (src/session.js)"]

    CLIENT <-->|"Chat Completion + Stream"| GW["Agentik.my.id API Gateway"]
    TOOLS <-->|"Read / Write / Edit / Exec"| WS["Local Workspace & Shell"]
```

## 2. Struktur Modul & Fungsi Utama

| Modul / Folder | Fungsi Kunci | Peran Utama |
| :--- | :--- | :--- |
| `bin/agentik-code.js` | Binary launcher | Titik masuk perintah `agentikcode` dan `acode`. |
| `src/cli.js` | `parseCliArgs`, `runCli`, `promptMaskedSecret`, `maskApiKey` | Parsing argumen CLI (`-p`, `--resume`, `--auto`, `--plain`), onboarding API key, dan memilih mode TUI atau plain. |
| `src/config.js` | `resolveRuntimeConfig`, `loadSavedConfig`, `saveConfig`, `resolveModelAlias` | Mengelola konfigurasi lokal, endpoint, daftar `VERIFIED_MODELS`, alias model, serta `DEFAULT_MODEL` dan batas langkah (`DEFAULT_MAX_STEPS`). |
| `src/agent.js` | `runAgentTurn`, `buildSystemPrompt`, `readGitBranch`, `readGitChangedFiles` | Otak utama agent: menyusun system prompt beserta konteks Git, menjalankan loop berpikir-panggil-tool hingga jawaban selesai. |
| `src/client.js` | `createChatCompletion`, `parseSseStream`, `formatApiError` | Komunikasi HTTP ke API Gateway, parsing respons streaming SSE secara real-time, dan menerjemahkan error API agar mudah dipahami. |
| `src/tools.js` | `executeTool`, `resolveInsideWorkspace`, `listDirTool`, `searchFilesTool`, `readFileTool`, `writeFileTool`, `editFileTool`, `runCommandTool` | Menyediakan 6 tool lokal lengkap dengan validasi keamanan path workspace, `.gitignore` filtering, eksekusi paralel read-only, dan daftar `MUTATING_TOOLS`. |
| `src/hooks.js` | `runPostEditHooks` | Menjalankan hook otomatis `post_edit` (linter/formatter/test) setelah agent selesai mengedit file. |
| `src/session.js` | `saveSession`, `loadSession`, `listSessions`, `createUndoManager`, `expandFileMentions`, `compactConversation`, `listWorkspaceBrowserEntries` | Persistensi sesi chat, riwayat prompt, snapshot rollback (`/undo`), ekspansi `@file`, kompresi konteks (`/compact`), dan perpindahan workspace. |
| `src/tui/` & `src/tui/ink/` | `runTuiApp`, `AgentikTuiApp`, `Header`, `Sidebar`, `Timeline`, `InputBar`, `ConfirmBar`, `Modals`, `createInputParser`, `copyToClipboard` | Antarmuka layar penuh (React + Ink): animasi berpikir, streaming preview argumen tool, mouse scroll, slash command, dan clipboard. |
| `src/ui.js` | `style` | Utilitas styling ANSI untuk mode non-TUI (`--plain`) dan output CLI standar. |
| `src/update.js` | `compareSemver`, `isNewerVersion`, `readUpdateCache`, `writeUpdateCache` | Mengecek versi terbaru paket `agentikcode` di npm registry secara berkala dengan cache lokal. |

## 3. Istilah Penting di Agentik Code

- **TUI (Terminal User Interface):** Antarmuka layar penuh di terminal yang dibangun dengan **Ink** dan **React** (`src/tui/ink/`), terdiri dari Header, Timeline, Sidebar, InputBar, dan ConfirmBar.
- **Agent Turn:** Satu siklus penuh di `runAgentTurn()` sejak user mengirim prompt, AI melakukan penalaran, memanggil satu atau beberapa tool secara berulang (maksimal `DEFAULT_MAX_STEPS = 50`), hingga menghasilkan jawaban akhir.
- **SSE (Server-Sent Events) Streaming:** Mekanisme di `parseSseStream()` untuk menampilkan teks jawaban, proses berpikir (*thinking/reasoning*), dan pratinjau argumen tool secara langsung sebelum respons selesai.
- **SAFE Mode vs AUTO Mode (`--auto`):** Pada mode default (**SAFE**), `ConfirmBar` akan meminta izin user setiap kali agent hendak menjalankan tool yang mengubah sistem. Pada mode **AUTO**, eksekusi berjalan otomatis tanpa konfirmasi per langkah.
- **Mutating Tools:** Kelompok tool berisiko mengubah file atau sistem (`write_file`, `edit_file`, `run_command`), dibedakan dari tool baca-saja (`list_dir`, `search_files`, `read_file`).
- **Workspace Sandbox Check (`resolveInsideWorkspace`):** Pengaman path agar seluruh operasi file dan symlink tetap berada di dalam folder workspace aktif.
- **Undo Manager (`/undo`):** Pencatat snapshot file sebelum dimodifikasi oleh agent sehingga perubahan bisa dikembalikan (*rollback*) dengan aman.
- **Trajectory:** Ringkasan visual langkah-langkah eksekusi tool dan status berpikir agent di dalam Timeline (`buildTrajectoryItems()`).
- **`@file` Mention:** Fitur penyebutan file dengan autocomplete (`getAtMentionContext`, `expandFileMentions`) untuk menyisipkan isi file workspace langsung ke prompt.
- **Context Compaction (`/compact`):** Meringkas riwayat percakapan lama lewat `compactConversation()` agar penggunaan token tetap hemat dan tidak melewati batas konteks model.
- **Session Resume (`--resume` / `/sessions`):** Penyimpanan dan pemuatan ulang histori percakapan per workspace di direktori lokal `~/.agentik-code/`.

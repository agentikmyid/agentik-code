# TASKS.md - Multi-Agent Task Board

Aturan status:
- `[ ]` Unclaimed (siap dikerjakan)
- `[/]` In Progress (wajib isi `owner` + `files` sebelum mulai edit)
- `[x]` Done (wajib isi `done by` + commit hash/verifikasi `npm test`)

## Active / Next
### Fase 1 — Quick Wins (TUI & Speed)
- [x] Paralel eksekusi tool read-only (`read_file`, `search_files`, `list_dir`) dalam 1 turn via `runWithConcurrency` (default limit 4) (`done by: Agentik Code`, verified `npm test` 68/68 pass)
- [x] Klik header/badge `[salin]` blok kode di jawaban assistant untuk langsung copy ke clipboard (`done by: Agentik Code`, verified `npm test` 68/68 pass)
- [x] Quick Git slash commands `/diff` (clickable dropdown + `staged`/`file`) dan `/commit` (pesan langsung atau auto-generate Conventional Commits) (`done by: Agentik Code`, verified `npm test` 68/68 pass)

### Fase 2 — Core Capabilities (Zero-Deps)
- [x] Input gambar / screenshot di TUI (auto-deteksi path drag-drop via `usePaste` + `@gambar.png` -> multimodal vision base64) (`done by: Agentik Code`, verified `npm test` 73/73 pass)
- [x] Tambah tool `delete_file`, `move_file` (SAFE confirm + `/undo` rollback) dan `web_fetch` (built-in `fetch` Node 22 + HTML-to-text) (`done by: Agentik Code`, verified `npm test` 73/73 pass)
- [x] Search di Timeline (`Ctrl+F` / `/find`) dengan highlight hasil & navigasi lompat (`Enter`/`↓`/`↑`/`Esc`) (`done by: Agentik Code`, verified `npm test` 73/73 pass)

### Fase 3 — Pro Ecosystem & Diferensiasi
- [ ] Estimasi biaya sesi & penghematan Prompt Prefix Cache (`-75%`) dalam Rupiah (IDR) di Sidebar & `/tokens` (`src/tui/ink/Sidebar.js`, `src/tui/ink/App.js`, `src/cli.js`)
- [ ] Dukungan MCP (Model Context Protocol) client ringan berbasis config JSON (`src/mcp.js`, `src/tools.js`, `src/config.js`)

## In Progress
- (Belum ada task aktif)

## Recently Completed
- [x] Tampilkan `cached_tokens` (Prompt Prefix Cache -75%) di `acode` CLI/TUI Sidebar, telemetry, & `/tokens` (`done by: Antigravity`, verified `test/agent.test.js` + `test/tui.test.js` 35/35 pass)
- [x] Perbaiki false-positive Read-Loop Guard pada chunk non-overlapping file besar & parameter `query` di `search_files` (`done by: Antigravity`, verified `node --test test/agent.test.js` 12/12 pass; 1 test di `test/tui.test.js:638` berasal dari editan `Timeline.js` sesi `acode` yang belum selesai)
- [x] Sinkronkan Model Picker TUI (`Ctrl+P` / `/models`) dari live `GET /v1/models` sesuai API key paket user (`done by: Antigravity`, verified `npm test` 60/60 pass)
- [x] Cegah mid-turn `autoCompact` menghapus prompt user aktif & picu read-loop (`done by: Antigravity`, verified `npm test` 58/58 pass)
- [x] Sinkronkan `ARCHITECTURE.md` ke `v2.1.1` (tambah `src/init.js` & fitur terbaru) + catat guardrail anti-loop & hook trust di `.ai/DECISIONS.md` (`done by: Antigravity`, verified `npm test` 53/53 pass)
- [x] Setup protokol multi-agent (`AGENTS.md` + `.ai/`)
- [x] Release v2.1.1 - context auto-pruning, read-loop guard, dynamic sidebar (commit `3cdce96`)
- [x] Hook trust verification, granular TUI ConfirmBar, stream watchdog, `/plan`, `/init`, `/rewind` (commit `195f198`)

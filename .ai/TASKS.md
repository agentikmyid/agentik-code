# TASKS.md - Multi-Agent Task Board

Aturan status:
- `[ ]` Unclaimed (siap dikerjakan)
- `[/]` In Progress (wajib isi `owner` + `files` sebelum mulai edit)
- `[x]` Done (wajib isi `done by` + commit hash/verifikasi `npm test`)

## Active / Next
- (Tambahkan task berikutnya di sini sebelum mulai sesi)

## In Progress
- (Belum ada task aktif)

## Recently Completed
- [x] Cegah mid-turn `autoCompact` menghapus prompt user aktif & picu read-loop (`done by: Antigravity`, verified `npm test` 58/58 pass)
- [x] Sinkronkan `ARCHITECTURE.md` ke `v2.1.1` (tambah `src/init.js` & fitur terbaru) + catat guardrail anti-loop & hook trust di `.ai/DECISIONS.md` (`done by: Antigravity`, verified `npm test` 53/53 pass)
- [x] Setup protokol multi-agent (`AGENTS.md` + `.ai/`)
- [x] Release v2.1.1 - context auto-pruning, read-loop guard, dynamic sidebar (commit `3cdce96`)
- [x] Hook trust verification, granular TUI ConfirmBar, stream watchdog, `/plan`, `/init`, `/rewind` (commit `195f198`)

# DECISIONS.md - Architectural Decisions Log

Catat keputusan teknis penting di sini agar tidak diubah balik oleh agent lain.

## Active Decisions
1. **Zero Build Step & Minimal Runtime Dependencies**
   - Pure Node.js `>=22.0.0` ESM tanpa bundler/transpiler.
   - Dependency runtime hanya `ink` v8 + `react` v19 (jangan tambah library berat tanpa alasan kuat).
2. **Windows-First Reliability**
   - `edit_file` wajib CRLF-safe, abort/timeout proses wajib terminate process tree (`taskkill /T /F`), path check wajib symlink-safe (`resolveInsideWorkspace`), dan terminal state wajib bersih saat exit.
3. **Progressive Disclosure & SAFE Default**
   - Mode default adalah `SAFE` (konfirmasi via `ConfirmBar` untuk `write_file`, `edit_file`, `run_command`).
   - UI mengikuti tema **AGENTIK Executive Command Center (Obsidian Dark)**.
4. **npm Package Footprint**
   - `package.json` `files` hanya menyertakan `bin`, `src`, `README.md`, `LICENSE`. Folder `.ai/` aman di-commit ke Git tanpa ikut ter-publish ke npm.
5. **Append-Only Active Turn & Read-Loop Guard**
   - `autoPrune` (`pruneOldToolOutputs` / `pruneOldImages`) dan normal `autoCompact` (`compactConversation(..., { protectCurrentUserTurn: true })`) hanya boleh dijalankan di awal giliran (sebelum loop step). Mid-turn compact hanya diizinkan pada ambang darurat (`>= 200K` est. token) dan `compactConversation` wajib **selalu mempertahankan pesan `role: "user"` terakhir** agar model tidak kehilangan instruksi aktif atau baca ulang file.
   - Read-loop guard di `src/agent.js` (warn di duplikat ke-2, break di duplikat identik ke-3 / same-path ke-5 / cross-file ke-4; reset setelah `edit_file`/`write_file`) wajib dipertahankan.
6. **Hook Trust Verification & Granular Approvals**
   - `.agentik-hooks.json` tidak boleh dieksekusi otomatis tanpa verifikasi hash SHA-256 (`isProjectHooksTrusted` / `trustProjectHooks`) kecuali dikonfigurasi eksplisit (`trustHooks`).
   - Mode `SAFE` mendukung granular pre-approval (`always_edits`, `always_prefix`) melalui `ConfirmBar` tanpa melonggarkan guard `MUTATING_TOOLS` di mode `/plan`.

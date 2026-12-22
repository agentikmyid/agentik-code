import React from "react";
import { Box, Text } from "ink";
import { VERIFIED_MODELS, VERSION } from "../../config.js";
import { formatBytes, UPDATE_COMMAND } from "../../update.js";
import { buildTrajectoryItems, SLASH_COMMANDS } from "../constants.js";

const UPDATE_SPINNER = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];
import { DEFAULT_THEME, resolveThemeName, THEME_PRESETS } from "./theme.js";

const h = React.createElement;

function clip(str, max) {
  const s = String(str || "");
  if (s.length <= max) return s;
  return `${s.slice(0, Math.max(0, max - 1))}…`;
}

function formatSessionWorkspace(workspaceRoot) {
  const raw = String(workspaceRoot || "").trim().replace(/[\\/]+$/, "");
  if (!raw) return "-";
  const parts = raw.split(/[\\/]/).filter(Boolean);
  return parts.length > 0 ? parts[parts.length - 1] : raw;
}

export function ModalOverlay({ state, palette }) {
  if (!state.modal) return null;

  if (state.modal === "models") {
    const activeModel = state.config?.model;
    const modelList =
      Array.isArray(state.availableModels) && state.availableModels.length > 0
        ? state.availableModels
        : VERIFIED_MODELS;
    const subtitle = state.modelsSynced
      ? "↑/↓ pilih · Enter aktifkan · Esc tutup · Sinkron sesuai paket API Key"
      : state.modelsLoading
        ? "↑/↓ pilih · Enter aktifkan · Esc tutup · Menyinkronkan model paket..."
        : "↑/↓ pilih · Enter aktifkan · Esc tutup";
    return h(
      Box,
      {
        flexDirection: "column",
        borderStyle: "double",
        backgroundColor: palette.surface,
        borderBackgroundColor: palette.surface,
        borderColor: palette.goldBright,
        paddingX: 2,
        paddingY: 1,
        flexGrow: 1,
      },
      h(Text, { color: palette.goldBright, bold: true }, "■ MODEL PICKER — Pilih Model AI Agentik"),
      h(Text, { color: palette.subtle || palette.muted }, subtitle),
      h(Box, { flexDirection: "column", marginTop: 1 },
        ...modelList.map((m, idx) => {
          const isSel = idx === state.modalIdx % modelList.length;
          const isCur = m.id === activeModel;
          return h(
            Text,
            {
              key: m.id,
              color: isSel ? palette.goldBright : palette.text,
              bold: isSel,
              inverse: isSel,
            },
            `${isSel ? "▸ " : "  "}${m.id.padEnd(28)} ${String(m.context || "128K").padEnd(6)} ${clip(m.role, 36)}${isCur ? " [AKTIF]" : ""}`
          );
        })
      )
    );
  }

  if (state.modal === "themes") {
    const activeTheme = resolveThemeName(state.config?.theme) || DEFAULT_THEME;
    const selIdx = ((state.modalIdx % THEME_PRESETS.length) + THEME_PRESETS.length) % THEME_PRESETS.length;
    const windowSize = 11;
    const start = Math.max(0, Math.min(selIdx - Math.floor(windowSize / 2), Math.max(0, THEME_PRESETS.length - windowSize)));
    const shown = THEME_PRESETS.slice(start, start + windowSize);
    return h(
      Box,
      {
        flexDirection: "column",
        borderStyle: "double",
        backgroundColor: palette.surface,
        borderBackgroundColor: palette.surface,
        borderColor: palette.goldBright,
        paddingX: 2,
        paddingY: 0,
        flexGrow: 1,
      },
      h(Text, { color: palette.goldBright, bold: true }, `■ THEME PICKER (${selIdx + 1}/${THEME_PRESETS.length}) — Pilih Tema Warna TUI (Live Preview)`),
      h(Text, { color: palette.subtle || palette.muted }, "↑/↓ preview & pilih · Enter simpan · Esc batal"),
      h(
        Box,
        { flexDirection: "column", marginTop: 1 },
        ...shown.map((t, relIdx) => {
          const idx = start + relIdx;
          const isSel = idx === selIdx;
          const isCur = t.id === activeTheme;
          return h(
            Box,
            { key: t.id, flexDirection: "row" },
            h(
              Text,
              {
                color: isSel ? palette.goldBright : palette.text,
                bold: isSel,
                inverse: isSel,
                wrap: "truncate-end",
              },
              `${isSel ? "▸ " : "  "}${t.label.padEnd(18)} ${clip(t.desc, 40)}${isCur ? " [AKTIF]" : ""} `
            ),
            palette.mode === "truecolor"
              ? h(
                  Text,
                  null,
                  h(Text, { color: t.tokens.bg, backgroundColor: t.tokens.bg }, " "),
                  h(Text, { color: t.tokens.surface, backgroundColor: t.tokens.surface }, " "),
                  " ",
                  h(Text, { color: t.tokens.goldBright }, "●"),
                  h(Text, { color: t.tokens.cyan }, "●"),
                  h(Text, { color: t.tokens.emerald }, "●"),
                  h(Text, { color: t.tokens.indigo }, "●"),
                  h(Text, { color: t.tokens.rose }, "●")
                )
              : null
          );
        })
      )
    );
  }

  if (state.modal === "workspace") {
    const entries = state.workspaceBrowser || [];
    const shown = entries.slice(0, 14);
    return h(
      Box,
      {
        flexDirection: "column",
        borderStyle: "double",
        backgroundColor: palette.surface,
        borderBackgroundColor: palette.surface,
        borderColor: palette.cyan,
        paddingX: 2,
        paddingY: 1,
        flexGrow: 1,
      },
      h(Text, { color: palette.cyan, bold: true }, `■ PINDAH WORKSPACE · ${state.browseDir || state.workspaceRoot}`),
      h(Text, { color: palette.subtle || palette.muted }, "↑/↓ pilih · → buka folder · ←/Backspace naik · Enter pakai · Esc tutup"),
      h(
        Box,
        { flexDirection: "column", marginTop: 1 },
        shown.length === 0
          ? h(Text, { color: palette.subtle || palette.muted }, "(tidak ada subfolder)")
          : shown.map((entry, idx) => {
              const isSel = idx === state.modalIdx % entries.length;
              const badge = entry.kind === "recent" ? "[TERAKHIR] " : entry.kind === "parent" ? "[..] " : "";
              return h(
                Text,
                {
                  key: `${entry.path}-${idx}`,
                  color: isSel ? palette.goldBright : palette.text,
                  bold: isSel,
                  inverse: isSel,
                },
                `${isSel ? "▸ " : "  "}${badge}${entry.label || entry.path}`
              );
            })
      )
    );
  }

  if (state.modal === "sessions") {
    const list = (state.sessionList || []).slice(0, 10);
    return h(
      Box,
      {
        flexDirection: "column",
        borderStyle: "double",
        backgroundColor: palette.surface,
        borderBackgroundColor: palette.surface,
        borderColor: palette.indigo,
        paddingX: 2,
        paddingY: 1,
        flexGrow: 1,
      },
      h(Text, { color: palette.indigo, bold: true }, "■ DAFTAR SESI TERSIMPAN"),
      h(
        Text,
        { color: palette.subtle || palette.muted },
        "↑/↓ pilih · Enter lanjutkan · d/Del hapus · c hapus semua · Esc tutup"
      ),
      state.confirmDeleteAllSessions
        ? h(
            Box,
            { marginTop: 1 },
            h(
              Text,
              { color: palette.goldBright, bold: true },
              "⚠ Hapus SEMUA sesi tersimpan? Tekan [y] konfirmasi atau tombol lain untuk batal."
            )
          )
        : null,
      h(
        Box,
        { flexDirection: "column", marginTop: 1 },
        list.length === 0
          ? h(Text, { color: palette.subtle || palette.muted }, "Belum ada sesi tersimpan.")
          : list.map((s, idx) => {
              const isSel = idx === state.modalIdx % list.length;
              const wsLabel = clip(formatSessionWorkspace(s.workspaceRoot), 24);
              return h(
                Text,
                {
                  key: s.id,
                  color: isSel ? palette.goldBright : palette.text,
                  bold: isSel,
                  inverse: isSel,
                },
                `${isSel ? "▸ " : "  "}${clip(s.title || s.id, 42).padEnd(44)} (${wsLabel})`
              );
            })
      )
    );
  }

  if (state.modal === "trajectory") {
    const items = buildTrajectoryItems(state.timeline);
    const selIdx = items.length > 0 ? ((state.modalIdx % items.length) + items.length) % items.length : 0;
    const activeItem = items[selIdx] || null;
    const windowSize = state.trajectoryPeek ? 8 : 14;
    const start = Math.max(0, Math.min(selIdx - Math.floor(windowSize / 2), Math.max(0, items.length - windowSize)));
    const shown = items.slice(start, start + windowSize);

    return h(
      Box,
      {
        flexDirection: "column",
        borderStyle: "double",
        backgroundColor: palette.surface,
        borderBackgroundColor: palette.surface,
        borderColor: palette.indigo,
        paddingX: 2,
        paddingY: 1,
        flexGrow: 1,
      },
      h(
        Text,
        { color: palette.indigo, bold: true },
        `■ TRAJECTORY INSPECTOR · ${items.length} LANGKAH`
      ),
      h(
        Text,
        { color: palette.subtle || palette.muted },
        "↑/↓ pilih · Space lihat detail · Enter lompat ke timeline · Esc / Ctrl+T tutup"
      ),
      h(
        Box,
        { flexDirection: "column", marginTop: 1 },
        items.length === 0
          ? h(Text, { color: palette.subtle || palette.muted }, "Belum ada langkah pada sesi ini.")
          : shown.map((item, relIdx) => {
              const absIdx = start + relIdx;
              const isSel = absIdx === selIdx;
              const dur = typeof item.durationMs === "number" ? ` (${item.durationMs} ms)` : "";
              return h(
                Text,
                {
                  key: `traj-${absIdx}`,
                  color: isSel ? palette.goldBright : palette.text,
                  bold: isSel,
                  inverse: isSel,
                },
                `${isSel ? "▸ " : "  "}${item.icon} ${clip(item.label, 62)}${dur}`
              );
            })
      ),
      state.trajectoryPeek && activeItem
        ? h(
            Box,
            {
              flexDirection: "column",
              borderStyle: "single",
              borderColor: palette.border,
              backgroundColor: palette.bg,
              borderBackgroundColor: palette.surface,
              paddingX: 1,
              marginTop: 1,
            },
            h(Text, { color: palette.cyan, bold: true }, `■ DETAIL: ${activeItem.label}`),
            ...String(activeItem.detail || "")
              .split(/\r?\n/)
              .slice(0, 6)
              .map((line, i) => h(Text, { key: `det-${i}`, color: palette.muted }, clip(line, 88)))
          )
        : null
    );
  }

  if (state.modal === "help") {
    const leftCmds = SLASH_COMMANDS.slice(0, 6);
    const rightCmds = SLASH_COMMANDS.slice(6, 12);
    return h(
      Box,
      {
        flexDirection: "column",
        borderStyle: "double",
        backgroundColor: palette.surface,
        borderBackgroundColor: palette.surface,
        borderColor: palette.goldBright,
        paddingX: 2,
        paddingY: 0,
        flexGrow: 1,
      },
      h(Text, { color: palette.goldBright, bold: true }, "■ BANTUAN & SHORTCUT AGENTIK CODE"),
      h(Text, { color: palette.subtle || palette.muted }, "Tekan Esc, Enter, atau q untuk menutup"),
      h(
        Box,
        { flexDirection: "column", marginTop: 1 },
        h(Text, { color: palette.cyan, bold: true }, "Shortcut Keyboard:"),
        h(Text, { color: palette.text }, "  Ctrl+P Model · Ctrl+O Workspace · Ctrl+B Sidebar · Ctrl+T Trajectory"),
        h(Text, { color: palette.text }, "  Ctrl+Y Salin · Ctrl+E Collapse · Mouse/PgUp/PgDn/Shift+↑↓ Scroll · Home/End"),
        h(Text, { color: palette.text }, "  Shift+Enter / Ctrl+J Baris Baru · Shift+Drag Pilih Teks · Ctrl+C Batal"),
        h(Text, { color: palette.cyan, bold: true, marginTop: 1 }, "Slash Commands:"),
        ...leftCmds.map((l, idx) => {
          const r = rightCmds[idx];
          const leftText = `${l.cmd.padEnd(12)} ${clip(l.desc, 28)}`.padEnd(42);
          const rightText = r ? `${r.cmd.padEnd(12)} ${clip(r.desc, 28)}` : "";
          return h(Text, { key: l.cmd, color: palette.text }, `  ${leftText} ${rightText}`);
        })
      )
    );
  }

  if (state.modal === "update") {
    const u = state.updateModal || { phase: "checking", currentVersion: VERSION, info: null, logs: [], error: "" };
    const phase = u.phase || "checking";
    const info = u.info || state.updateInfo || null;
    const curVer = u.currentVersion || info?.currentVersion || VERSION;
    const latestVer = info?.latestVersion || "";
    const spin = UPDATE_SPINNER[(state.spinnerFrame || 0) % UPDATE_SPINNER.length];
    const sizeStr = info?.unpackedSize ? formatBytes(info.unpackedSize) : "";
    const logs = Array.isArray(u.logs) ? u.logs.slice(-6) : [];

    const borderColor =
      phase === "success"
        ? palette.emerald
        : phase === "error"
          ? palette.rose
          : phase === "available"
            ? palette.goldBright
            : palette.cyan;

    const subtitle =
      phase === "checking"
        ? "Menghubungi registry.npmjs.org · Esc tutup"
        : phase === "available"
          ? "Enter / y install sekarang · Esc tutup"
          : phase === "installing"
            ? "Sedang mengunduh & menginstall paket · Esc sembunyikan ke background"
            : phase === "success"
              ? "Enter restart otomatis ke versi baru · Esc tutup"
              : phase === "error"
                ? "r coba lagi · Esc tutup"
                : "Tekan Enter atau Esc untuk menutup";

    const metaRows = [];
    if (latestVer) {
      metaRows.push(
        h(
          Text,
          { key: "ver", color: palette.text },
          "Versi    : ",
          h(Text, { color: palette.muted }, `v${curVer}`),
          h(Text, { color: palette.goldBright, bold: true }, `  →  v${latestVer}`)
        )
      );
      if (sizeStr || info?.fileCount) {
        const parts = [];
        if (sizeStr) parts.push(`${sizeStr} unpacked`);
        if (info?.fileCount) parts.push(`${info.fileCount} file`);
        metaRows.push(
          h(Text, { key: "size", color: palette.muted }, `Paket    : ${parts.join(" · ")}`)
        );
      }
      metaRows.push(
        h(Text, { key: "cmd", color: palette.muted }, `Perintah : ${info?.command || UPDATE_COMMAND}`)
      );
    } else {
      metaRows.push(
        h(Text, { key: "cur", color: palette.text }, `Versi saat ini : v${curVer}`)
      );
    }

    let statusNode = null;
    if (phase === "checking") {
      statusNode = h(
        Text,
        { color: palette.cyan, bold: true },
        `${spin} Mengecek versi terbaru Agentik Code di npm...`
      );
    } else if (phase === "available") {
      statusNode = h(
        Text,
        { color: palette.goldBright, bold: true },
        `↑ Update baru tersedia (v${latestVer}). Tekan Enter untuk langsung install.`
      );
    } else if (phase === "installing") {
      statusNode = h(
        Text,
        { color: palette.cyan, bold: true },
        `${spin} Menginstall agentikcode@${latestVer || "latest"}...`
      );
    } else if (phase === "up-to-date") {
      statusNode = h(
        Text,
        { color: palette.emerald, bold: true },
        `✓ Agentik Code v${curVer} sudah versi terbaru.`
      );
    } else if (phase === "success") {
      statusNode = h(
        Box,
        { flexDirection: "column" },
        h(
          Text,
          { color: palette.emerald, bold: true },
          `✓ Berhasil update ke Agentik Code v${latestVer || "terbaru"}!`
        ),
        h(
          Text,
          { color: palette.text },
          "  Tekan Enter untuk langsung restart acode dan lanjutkan sesi ini."
        )
      );
    } else if (phase === "error") {
      statusNode = h(
        Box,
        { flexDirection: "column" },
        h(
          Text,
          { color: palette.rose, bold: true },
          `✗ Update gagal${u.status ? ` (exit ${u.status})` : ""}`
        ),
        u.error
          ? h(Text, { color: palette.text }, `  ${clip(u.error, 84)}`)
          : null,
        h(
          Text,
          { color: palette.muted },
          `  Coba jalankan manual: ${info?.command || UPDATE_COMMAND}`
        )
      );
    }

    return h(
      Box,
      { 
        flexDirection: "column",
        borderStyle: "double",
        backgroundColor: palette.surface,
        borderBackgroundColor: palette.surface,
        borderColor,
        paddingX: 2,
        paddingY: 1,
        flexGrow: 1,
      },
      h(Text, { color: borderColor, bold: true }, "■ AGENTIK CODE · UPDATE"),
      h(Text, { color: palette.subtle || palette.muted }, subtitle),
      h(Box, { flexDirection: "column", marginTop: 1 }, ...metaRows),
      h(Box, { flexDirection: "column", marginTop: 1 }, statusNode),
      (phase === "installing" || (phase === "error" && logs.length > 0))
        ? h(
            Box,
            {
              flexDirection: "column",
              borderStyle: "single",
              borderColor: palette.border,
              backgroundColor: palette.bg,
              borderBackgroundColor: palette.surface,
              paddingX: 1,
              marginTop: 1,
            },
            h(Text, { color: palette.subtle || palette.muted, bold: true }, "■ LOG NPM"),
            logs.length === 0
              ? h(Text, { color: palette.muted }, "Menunggu respons dari npm registry...")
              : logs.map((line, i) =>
                  h(Text, { key: `ulog-${i}`, color: palette.muted }, clip(line, 86))
                )
          )
        : null
    );
  }

  return null;
}

import React from "react";
import { Box, Text } from "ink";
import { VERIFIED_MODELS, VERSION } from "../../config.js";
import { buildTrajectoryItems, SLASH_COMMANDS } from "../constants.js";
import { DEFAULT_THEME, resolveThemeName, THEME_PRESETS } from "./theme.js";

const UPDATE_SPINNER = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];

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

  return null;
}

export function UpdatePopupBar({ state, palette }) {
  if (state.modal !== "update") return null;
  const u = state.updateModal || { phase: "checking", currentVersion: VERSION, info: null, error: "" };
  const phase = u.phase || "checking";
  const info = u.info || state.updateInfo || null;
  const curVer = u.currentVersion || info?.currentVersion || VERSION;
  const latestVer = info?.latestVersion || "";
  const spin = UPDATE_SPINNER[(state.spinnerFrame || 0) % UPDATE_SPINNER.length];

  const borderColor =
    phase === "success" || phase === "up-to-date"
      ? palette.emerald
      : phase === "error"
        ? palette.rose
        : phase === "available"
          ? palette.goldBright
          : palette.cyan;

  let headline = `${spin} Mengecek update...`;
  let hint = "Esc tutup";
  if (phase === "available") {
    headline = `↑ Update v${latestVer} tersedia`;
    hint = "Enter install · Esc tutup";
  } else if (phase === "installing") {
    headline = `${spin} Mengupdate ke v${latestVer || "latest"}...`;
    hint = "Esc sembunyikan";
  } else if (phase === "up-to-date") {
    headline = `✓ Sudah versi terbaru (v${curVer})`;
    hint = "Enter / Esc tutup";
  } else if (phase === "success") {
    headline = `✓ Update v${latestVer || "terbaru"} selesai`;
    hint = "Enter restart · Esc tutup";
  } else if (phase === "error") {
    headline = `✗ Update gagal${u.error ? `: ${clip(u.error, 42)}` : ""}`;
    hint = "r coba lagi · Esc tutup";
  }

  return h(
    Box,
    {
      flexDirection: "column",
      width: "100%",
      height: 4,
      flexShrink: 0,
      overflow: "hidden",
      borderStyle: "round",
      borderColor,
      backgroundColor: palette.surface,
      borderBackgroundColor: palette.surface,
      paddingX: 1,
      paddingY: 0,
    },
    h(Text, { color: borderColor, bold: true, wrap: "truncate-end" }, headline),
    h(Text, { color: palette.subtle || palette.muted, wrap: "truncate-end" }, hint)
  );
}


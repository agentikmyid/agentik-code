import React from "react";
import { Box, Text } from "ink";
import { VERIFIED_MODELS } from "../../config.js";
import { buildTrajectoryItems, SLASH_COMMANDS } from "../constants.js";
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

const MAX_TRAJECTORY_DETAIL_LINES = 10;

function normalizeExpandedSet(state, selIdx, itemCount) {
  const set = new Set();
  const raw = state?.trajectoryExpanded;
  if (raw instanceof Set) {
    for (const idx of raw) {
      if (Number.isInteger(idx) && idx >= 0 && idx < itemCount) set.add(idx);
    }
  } else if (Array.isArray(raw)) {
    for (const idx of raw) {
      if (Number.isInteger(idx) && idx >= 0 && idx < itemCount) set.add(idx);
    }
  }
  if (state?.trajectoryPeek && itemCount > 0) {
    set.add(selIdx);
  }
  return set;
}

export function toggleTrajectoryStep(expanded, stepIdx, { mode = "toggle", itemCount = Infinity } = {}) {
  const next = new Set();
  if (expanded instanceof Set || Array.isArray(expanded)) {
    for (const idx of expanded) {
      if (Number.isInteger(idx) && idx >= 0 && idx < itemCount) next.add(idx);
    }
  }
  if (!Number.isInteger(stepIdx) || stepIdx < 0 || stepIdx >= itemCount) {
    return [...next].sort((a, b) => a - b);
  }
  if (mode === "expand") {
    next.add(stepIdx);
  } else if (mode === "collapse") {
    next.delete(stepIdx);
  } else {
    if (next.has(stepIdx)) next.delete(stepIdx);
    else next.add(stepIdx);
  }
  return [...next].sort((a, b) => a - b);
}

export function buildTrajectoryView(state, { maxRows = 14, maxWidth = 86 } = {}) {
  const items = buildTrajectoryItems(state?.timeline);
  const selIdx = items.length > 0 ? ((Number(state?.modalIdx || 0) % items.length) + items.length) % items.length : 0;
  const expandedSet = normalizeExpandedSet(state, selIdx, items.length);
  const safeWidth = Math.max(30, Number(maxWidth) || 86);
  const labelMax = Math.max(20, safeWidth - 18);
  const detailMax = Math.max(20, safeWidth - 9);

  const rows = [];
  let selRowIdx = 0;
  let selEndRowIdx = 0;

  for (let stepIdx = 0; stepIdx < items.length; stepIdx++) {
    const item = items[stepIdx];
    const isSel = stepIdx === selIdx;
    const isExpanded = expandedSet.has(stepIdx);
    const dur = typeof item.durationMs === "number" ? ` (${item.durationMs} ms)` : "";
    const chevron = isExpanded ? "▾" : "▸";
    const rowIndex = rows.length;
    if (isSel) {
      selRowIdx = rowIndex;
      selEndRowIdx = rowIndex;
    }
    rows.push({
      kind: "step",
      stepIdx,
      isSel,
      isExpanded,
      text: `${isSel ? "› " : "  "}${chevron} ${item.icon} ${clip(item.label, labelMax)}${dur}`,
    });

    if (isExpanded) {
      const rawDetailLines = String(item.detail || "").split(/\r?\n/);
      const shownDetail = rawDetailLines.slice(0, MAX_TRAJECTORY_DETAIL_LINES);
      rows.push({
        kind: "detail_header",
        stepIdx,
        isSel,
        text: `     │ ■ DETAIL: ${clip(item.label, Math.max(16, safeWidth - 18))}`,
      });
      for (let j = 0; j < shownDetail.length; j++) {
        rows.push({
          kind: "detail_line",
          stepIdx,
          isSel,
          text: `     │ ${clip(shownDetail[j], detailMax)}`,
        });
      }
      if (rawDetailLines.length > MAX_TRAJECTORY_DETAIL_LINES) {
        rows.push({
          kind: "detail_more",
          stepIdx,
          isSel,
          text: `     └ … (+${rawDetailLines.length - MAX_TRAJECTORY_DETAIL_LINES} baris lagi · Enter lompat ke timeline)`,
        });
      }
      if (isSel) {
        selEndRowIdx = rows.length - 1;
      }
    }
  }

  const viewportRows = Math.max(3, Number(maxRows) || 14);
  const maxScroll = Math.max(0, rows.length - viewportRows);
  let start;
  if (typeof state?.trajectoryScroll === "number" && Number.isFinite(state.trajectoryScroll)) {
    start = Math.max(0, Math.min(Math.round(state.trajectoryScroll), maxScroll));
  } else {
    start = Math.max(0, Math.min(selRowIdx - Math.floor(viewportRows / 3), maxScroll));
    if (selEndRowIdx >= start + viewportRows) {
      start = Math.min(selRowIdx, Math.max(0, Math.min(maxScroll, selEndRowIdx - viewportRows + 1)));
    }
  }

  return {
    items,
    selIdx,
    expandedSet,
    rows,
    visibleRows: rows.slice(start, start + viewportRows),
    start,
    maxScroll,
    viewportRows,
    listTopRow: 9,
  };
}

export function ModalOverlay({ state, palette, modalHeight = 22, modalWidth = 92, onTrajectoryView = null }) {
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
    const view = buildTrajectoryView(state, {
      maxRows: Math.max(3, (Number(modalHeight) || 22) - 7),
      maxWidth: Math.max(30, (Number(modalWidth) || 92) - 6),
    });
    if (typeof onTrajectoryView === "function") {
      onTrajectoryView(view);
    }
    const { items, expandedSet, rows, visibleRows, start } = view;
    const scrollHint =
      rows.length > visibleRows.length
        ? ` · baris ${start + 1}-${start + visibleRows.length}/${rows.length}`
        : "";
    const expandedHint = expandedSet.size > 0 ? ` · ${expandedSet.size} terbuka` : "";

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
        { color: palette.indigo, bold: true, wrap: "truncate-end" },
        `■ TRAJECTORY INSPECTOR · ${items.length} LANGKAH${expandedHint}${scrollHint}`
      ),
      h(
        Text,
        { color: palette.subtle || palette.muted, wrap: "truncate-end" },
        "Klik / Space / →← buka-tutup isi step · ↑/↓ / Scroll · Enter lompat · Esc tutup"
      ),
      h(
        Box,
        { flexDirection: "column", marginTop: 1 },
        items.length === 0
          ? h(Text, { color: palette.subtle || palette.muted }, "Belum ada langkah pada sesi ini.")
          : visibleRows.map((row, relIdx) => {
              const key = `traj-${start + relIdx}-${row.kind}-${row.stepIdx}`;
              if (row.kind === "step") {
                return h(
                  Text,
                  {
                    key,
                    color: row.isSel ? palette.goldBright : row.isExpanded ? palette.cyan : palette.text,
                    bold: row.isSel || row.isExpanded,
                    inverse: row.isSel,
                    wrap: "truncate-end",
                  },
                  row.text
                );
              }
              if (row.kind === "detail_header") {
                return h(
                  Text,
                  { key, color: palette.cyan, bold: true, wrap: "truncate-end" },
                  row.text
                );
              }
              if (row.kind === "detail_more") {
                return h(
                  Text,
                  { key, color: palette.subtle || palette.muted, italic: true, wrap: "truncate-end" },
                  row.text
                );
              }
              return h(
                Text,
                { key, color: palette.muted, wrap: "truncate-end" },
                row.text
              );
            })
      )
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


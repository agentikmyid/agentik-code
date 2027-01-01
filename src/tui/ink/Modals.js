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

const HELP_SHORTCUTS = [
  { key: "Ctrl+P", desc: "Buka Model Picker (ganti model aktif)" },
  { key: "Ctrl+O", desc: "Buka Workspace Picker (pindah folder proyek)" },
  { key: "Ctrl+B", desc: "Tampilkan / sembunyikan Sidebar kanan" },
  { key: "Ctrl+T", desc: "Buka Trajectory Inspector (lompat langkah)" },
  { key: "Ctrl+F", desc: "Cari teks di timeline percakapan" },
  { key: "Ctrl+Y", desc: "Salin jawaban / kode terakhir ke clipboard" },
  { key: "Ctrl+E", desc: "Ringkas / buka blok thinking & output tool" },
  { key: "Shift+Enter / Ctrl+J", desc: "Sisipkan baris baru pada input" },
  { key: "PgUp / PgDn / Shift+↑↓", desc: "Scroll timeline (Home / End ke atas / bawah)" },
  { key: "Shift+Drag", desc: "Pilih teks native terminal saat /mouse ON" },
  { key: "Ctrl+C", desc: "Batalkan proses AI berjalan / bersihkan input" },
];

export const HELP_TABS = [
  { id: "all", label: "Semua" },
  { id: "shortcuts", label: "Shortcut" },
  { id: "core", label: "Utama" },
  { id: "workspace", label: "Git & File" },
  { id: "ui", label: "Tampilan & Sistem" },
];

const HELP_CORE_CMDS = new Set([
  "/model",
  "/sessions",
  "/new",
  "/plan",
  "/undo",
  "/rewind",
  "/compact",
  "/auto",
  "/help",
]);

const HELP_WORKSPACE_CMDS = new Set([
  "/diff",
  "/commit",
  "/workspace",
  "/cd",
  "/attach",
  "/init",
]);

function getCommandHelpCategory(cmd) {
  if (HELP_CORE_CMDS.has(cmd)) return "core";
  if (HELP_WORKSPACE_CMDS.has(cmd)) return "workspace";
  return "ui";
}

export function buildHelpRows({ tab = "all", filter = "" } = {}) {
  const query = String(filter || "").trim().toLowerCase();
  const activeTab = HELP_TABS.some((t) => t.id === tab) ? tab : "all";
  const rows = [];

  const matchText = (key, desc) => {
    if (!query) return true;
    return `${key} ${desc}`.toLowerCase().includes(query);
  };

  const includeShortcuts = Boolean(query) || activeTab === "all" || activeTab === "shortcuts";
  const matchedShortcuts = includeShortcuts
    ? HELP_SHORTCUTS.filter((s) => matchText(s.key, s.desc))
    : [];

  if (matchedShortcuts.length > 0) {
    rows.push({ kind: "section", label: `Shortcut Keyboard (${matchedShortcuts.length}):` });
    for (const s of matchedShortcuts) {
      rows.push({ kind: "shortcut", key: s.key, desc: s.desc });
    }
  }

  const includeCommands = Boolean(query) || activeTab !== "shortcuts";
  const matchedCommands = includeCommands
    ? SLASH_COMMANDS.filter((c) => {
        if (!query && activeTab !== "all" && getCommandHelpCategory(c.cmd) !== activeTab) {
          return false;
        }
        const catLabel = HELP_TABS.find((t) => t.id === getCommandHelpCategory(c.cmd))?.label || "";
        const fullDesc = c.args ? `${c.desc} ${c.args} ${catLabel}` : `${c.desc} ${catLabel}`;
        return matchText(c.cmd, fullDesc);
      })
    : [];

  if (matchedCommands.length > 0) {
    if (rows.length > 0) rows.push({ kind: "spacer" });
    const tabLabel =
      !query && activeTab !== "all"
        ? HELP_TABS.find((t) => t.id === activeTab)?.label || "Slash Commands"
        : "Slash Commands";
    rows.push({ kind: "section", label: `${tabLabel} (${matchedCommands.length}):` });
    for (const c of matchedCommands) {
      rows.push({
        kind: "command",
        key: c.cmd,
        desc: c.args ? `${c.desc}  ${c.args}` : c.desc,
      });
    }
  }

  if (rows.length === 0) {
    rows.push({
      kind: "empty",
      label: `Tidak ada shortcut atau perintah yang cocok dengan "${query}".`,
    });
  }
  return rows;
}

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

export function toggleTrajectoryStep(
  expanded,
  stepIdx,
  { mode = "toggle", itemCount = Infinity, childStepIdxs = null, parentTurnIdx = null } = {}
) {
  const next = new Set();
  if (expanded instanceof Set || Array.isArray(expanded)) {
    for (const idx of expanded) {
      if (Number.isInteger(idx) && idx >= 0 && idx < itemCount) next.add(idx);
    }
  }
  if (!Number.isInteger(stepIdx) || stepIdx < 0 || stepIdx >= itemCount) {
    return [...next].sort((a, b) => a - b);
  }
  const shouldExpand = mode === "expand" ? true : mode === "collapse" ? false : !next.has(stepIdx);
  if (shouldExpand) {
    next.add(stepIdx);
    if (Number.isInteger(parentTurnIdx) && parentTurnIdx >= 0 && parentTurnIdx < itemCount) {
      next.add(parentTurnIdx);
    }
  } else {
    next.delete(stepIdx);
    if (Array.isArray(childStepIdxs)) {
      for (const childIdx of childStepIdxs) {
        next.delete(childIdx);
      }
    }
  }
  return [...next].sort((a, b) => a - b);
}

function groupTrajectoryTurns(items) {
  const groups = [];
  let currentGroup = null;
  for (let stepIdx = 0; stepIdx < items.length; stepIdx++) {
    const item = items[stepIdx];
    if (item.kind === "turn") {
      currentGroup = {
        turnStepIdx: stepIdx,
        turn: item.turn,
        item,
        children: [],
      };
      groups.push(currentGroup);
    } else if (currentGroup && item.turn === currentGroup.turn) {
      currentGroup.children.push({ stepIdx, item });
    } else {
      groups.push({
        turnStepIdx: null,
        turn: item.turn || 0,
        item: null,
        children: [{ stepIdx, item }],
      });
    }
  }
  return groups;
}

export function buildTrajectoryView(state, { maxRows = 14, maxWidth = 86 } = {}) {
  const items = buildTrajectoryItems(state?.timeline);
  const selIdx = items.length > 0 ? ((Number(state?.modalIdx || 0) % items.length) + items.length) % items.length : 0;
  const expandedSet = normalizeExpandedSet(state, selIdx, items.length);
  const groups = groupTrajectoryTurns(items);
  const parentTurnByStep = new Map();
  const childrenByTurn = new Map();
  let turnCount = 0;

  for (const group of groups) {
    if (group.turnStepIdx !== null) {
      turnCount++;
      const childIdxs = group.children.map((c) => c.stepIdx);
      childrenByTurn.set(group.turnStepIdx, childIdxs);
      for (const c of group.children) {
        parentTurnByStep.set(c.stepIdx, group.turnStepIdx);
      }
    }
  }

  // Ensure parent turn is expanded whenever one of its children is expanded or selected.
  const expandedTurns = new Set();
  for (const group of groups) {
    if (group.turnStepIdx === null) continue;
    const hasExpandedChild = group.children.some((c) => expandedSet.has(c.stepIdx) || c.stepIdx === selIdx);
    if (expandedSet.has(group.turnStepIdx) || hasExpandedChild) {
      expandedTurns.add(group.turnStepIdx);
    }
  }

  const safeWidth = Math.max(30, Number(maxWidth) || 86);
  const rows = [];
  const selectableStepIdxs = [];
  let selRowIdx = 0;
  let selEndRowIdx = 0;

  const pushDetailRows = (stepIdx, item, isSel, indent) => {
    const detailMax = Math.max(18, safeWidth - indent.length - 4);
    const rawDetailLines = String(item.detail || "").split(/\r?\n/);
    const shownDetail = rawDetailLines.slice(0, MAX_TRAJECTORY_DETAIL_LINES);
    rows.push({
      kind: "detail_header",
      stepIdx,
      isSel,
      text: `${indent}│ ■ DETAIL: ${clip(item.label, Math.max(14, safeWidth - indent.length - 14))}`,
    });
    for (let j = 0; j < shownDetail.length; j++) {
      rows.push({
        kind: "detail_line",
        stepIdx,
        isSel,
        text: `${indent}│ ${clip(shownDetail[j], detailMax)}`,
      });
    }
    if (rawDetailLines.length > MAX_TRAJECTORY_DETAIL_LINES) {
      rows.push({
        kind: "detail_more",
        stepIdx,
        isSel,
        text: `${indent}└ … (+${rawDetailLines.length - MAX_TRAJECTORY_DETAIL_LINES} baris lagi · Enter lompat ke timeline)`,
      });
    }
  };

  for (const group of groups) {
    if (group.turnStepIdx !== null) {
      const stepIdx = group.turnStepIdx;
      const item = group.item;
      const isSel = stepIdx === selIdx;
      const isTurnExpanded = expandedTurns.has(stepIdx);
      const chevron = isTurnExpanded ? "▾" : "▸";
      const childCount = group.children.length;
      const countSuffix = childCount > 0 ? ` (${childCount} langkah)` : "";
      const labelMax = Math.max(18, safeWidth - 10 - countSuffix.length);
      const rowIndex = rows.length;
      if (isSel) {
        selRowIdx = rowIndex;
        selEndRowIdx = rowIndex;
      }
      selectableStepIdxs.push(stepIdx);
      rows.push({
        kind: "turn",
        stepIdx,
        isSel,
        isExpanded: isTurnExpanded,
        childCount,
        text: `${isSel ? "› " : "  "}${chevron} ${item.icon} ${clip(item.label, labelMax)}${countSuffix}`,
      });

      if (isTurnExpanded) {
        const rawPromptLines = String(item.detail || "").split(/\r?\n/).filter((l, idx) => idx > 0 && l.trim());
        if (childCount === 0) {
          pushDetailRows(stepIdx, item, isSel, "     ");
        } else if (rawPromptLines.length > 0) {
          const shownPrompt = rawPromptLines.slice(0, 3);
          for (const line of shownPrompt) {
            rows.push({
              kind: "detail_line",
              stepIdx,
              isSel,
              text: `     │ ${clip(line, Math.max(18, safeWidth - 9))}`,
            });
          }
          if (rawPromptLines.length > 3) {
            rows.push({
              kind: "detail_more",
              stepIdx,
              isSel,
              text: `     └ … (+${rawPromptLines.length - 3} baris prompt lagi)`,
            });
          }
        }
        if (isSel && childCount === 0) {
          selEndRowIdx = rows.length - 1;
        }

        for (const child of group.children) {
          const cIdx = child.stepIdx;
          const cItem = child.item;
          const cIsSel = cIdx === selIdx;
          const cIsExpanded = expandedSet.has(cIdx);
          const cChevron = cIsExpanded ? "▾" : "▸";
          const dur = typeof cItem.durationMs === "number" ? ` (${cItem.durationMs} ms)` : "";
          const cLabelMax = Math.max(16, safeWidth - 14 - dur.length);
          const cRowIndex = rows.length;
          if (cIsSel) {
            selRowIdx = cRowIndex;
            selEndRowIdx = cRowIndex;
          }
          selectableStepIdxs.push(cIdx);
          rows.push({
            kind: "step",
            stepIdx: cIdx,
            parentTurnIdx: stepIdx,
            isSel: cIsSel,
            isExpanded: cIsExpanded,
            text: `${cIsSel ? "›   " : "    "}${cChevron} ${cItem.icon} ${clip(cItem.label, cLabelMax)}${dur}`,
          });
          if (cIsExpanded) {
            pushDetailRows(cIdx, cItem, cIsSel, "       ");
            if (cIsSel) {
              selEndRowIdx = rows.length - 1;
            }
          }
        }
      }
    } else {
      for (const child of group.children) {
        const cIdx = child.stepIdx;
        const cItem = child.item;
        const cIsSel = cIdx === selIdx;
        const cIsExpanded = expandedSet.has(cIdx);
        const cChevron = cIsExpanded ? "▾" : "▸";
        const dur = typeof cItem.durationMs === "number" ? ` (${cItem.durationMs} ms)` : "";
        const cLabelMax = Math.max(18, safeWidth - 10 - dur.length);
        const cRowIndex = rows.length;
        if (cIsSel) {
          selRowIdx = cRowIndex;
          selEndRowIdx = cRowIndex;
        }
        selectableStepIdxs.push(cIdx);
        rows.push({
          kind: "step",
          stepIdx: cIdx,
          parentTurnIdx: null,
          isSel: cIsSel,
          isExpanded: cIsExpanded,
          text: `${cIsSel ? "› " : "  "}${cChevron} ${cItem.icon} ${clip(cItem.label, cLabelMax)}${dur}`,
        });
        if (cIsExpanded) {
          pushDetailRows(cIdx, cItem, cIsSel, "     ");
          if (cIsSel) {
            selEndRowIdx = rows.length - 1;
          }
        }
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
    turnCount,
    selIdx,
    expandedSet,
    expandedTurns,
    selectableStepIdxs,
    parentTurnByStep,
    childrenByTurn,
    rows,
    visibleRows: rows.slice(start, start + viewportRows),
    start,
    maxScroll,
    viewportRows,
    listTopRow: 9,
  };
}

export function getHelpScrollMetrics(modalHeight, totalRows) {
  // Inner usable height: border (2) + header (3: title + tabs + filter) + footer (1) = 6 reserved rows
  const innerRows = Math.max(6, (Number(modalHeight) || 16) - 2);
  const bodyRows = Math.max(2, innerRows - 4);
  const maxScroll = Math.max(0, (Number(totalRows) || 0) - bodyRows);
  return { innerRows, bodyRows, maxScroll };
}

export function ModalOverlay({ state, palette, modalHeight = 22, modalWidth = 92, onTrajectoryView = null, onHelpView = null }) {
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
    const total = entries.length;
    const selectedIdx = total > 0 ? ((state.modalIdx % total) + total) % total : 0;
    const windowSize = Math.max(5, Math.min(20, (Number(modalHeight) || 20) - 7));
    const maxStart = Math.max(0, total - windowSize);
    const start = Math.max(0, Math.min(selectedIdx - Math.floor(windowSize / 2), maxStart));
    const shown = entries.slice(start, start + windowSize);
    const scrollHint = total > windowSize ? ` · ${selectedIdx + 1}/${total}` : "";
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
      h(
        Text,
        { color: palette.cyan, bold: true },
        `■ PINDAH WORKSPACE · ${state.browseDir || state.workspaceRoot}${scrollHint}`
      ),
      h(
        Text,
        { color: palette.subtle || palette.muted },
        "↑/↓/Scroll pilih · → buka folder/drive · ←/Backspace naik · Enter pakai · Esc tutup"
      ),
      h(
        Box,
        { flexDirection: "column", marginTop: 1 },
        shown.length === 0
          ? h(Text, { color: palette.subtle || palette.muted }, "(tidak ada subfolder)")
          : shown.map((entry, offset) => {
              const actualIdx = start + offset;
              const isSel = actualIdx === selectedIdx;
              const badge =
                entry.kind === "drive"
                  ? "[DRIVE] "
                  : entry.kind === "recent"
                    ? "[TERAKHIR] "
                    : entry.kind === "parent"
                      ? "[..] "
                      : "";
              return h(
                Text,
                {
                  key: `${entry.path}-${actualIdx}`,
                  color: isSel ? palette.goldBright : entry.kind === "drive" ? palette.cyan : palette.text,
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
    const { items, turnCount, expandedSet, rows, visibleRows, start } = view;
    const scrollHint =
      rows.length > visibleRows.length
        ? ` · baris ${start + 1}-${start + visibleRows.length}/${rows.length}`
        : "";
    const expandedHint = expandedSet.size > 0 ? ` · ${expandedSet.size} terbuka` : "";
    const turnSummary = turnCount > 0 ? `${turnCount} TURN · ` : "";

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
        `■ TRAJECTORY INSPECTOR · ${turnSummary}${items.length} LANGKAH${expandedHint}${scrollHint}`
      ),
      h(
        Text,
        { color: palette.subtle || palette.muted, wrap: "truncate-end" },
        "Klik / Space / →← buka-tutup turn & step · ↑/↓ / Scroll · Enter lompat · Esc tutup"
      ),
      h(
        Box,
        { flexDirection: "column", marginTop: 1 },
        items.length === 0
          ? h(Text, { color: palette.subtle || palette.muted }, "Belum ada langkah pada sesi ini.")
          : visibleRows.map((row, relIdx) => {
              const key = `traj-${start + relIdx}-${row.kind}-${row.stepIdx}`;
              if (row.kind === "turn") {
                return h(
                  Text,
                  {
                    key,
                    color: row.isSel ? palette.goldBright : row.isExpanded ? palette.gold || palette.cyan : palette.text,
                    bold: true,
                    inverse: row.isSel,
                    wrap: "truncate-end",
                  },
                  row.text
                );
              }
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
    const activeTab = HELP_TABS.some((t) => t.id === state.helpTab) ? state.helpTab : "all";
    const filterText = String(state.helpFilter || "");
    const allRows = buildHelpRows({ tab: activeTab, filter: filterText });
    const { bodyRows, maxScroll } = getHelpScrollMetrics(modalHeight, allRows.length);
    const scrollTop = Math.max(0, Math.min(Number(state.helpScroll) || 0, maxScroll));
    if (typeof onHelpView === "function") {
      onHelpView({ modalHeight, bodyRows, maxScroll, scrollTop, totalRows: allRows.length });
    }
    const visible = allRows.slice(scrollTop, scrollTop + bodyRows);
    const innerWidth = Math.max(36, modalWidth - 6);
    const keyColWidth = 22;
    const cmdColWidth = 14;
    const shortcutDescMax = Math.max(12, innerWidth - keyColWidth - 3);
    const cmdDescMax = Math.max(12, innerWidth - cmdColWidth - 3);
    const endRow = Math.min(allRows.length, scrollTop + visible.length);
    const itemCount = allRows.filter((r) => r.kind === "shortcut" || r.kind === "command").length;
    const scrollHint =
      maxScroll > 0
        ? `Baris ${scrollTop + 1}-${endRow}/${allRows.length} · ${scrollTop > 0 ? "↑ " : ""}${scrollTop < maxScroll ? "↓ " : ""}Tab/←→ Kategori · Ketik Filter · ↑↓ Scroll · Esc Tutup`
        : "Tab/←→ Ganti Kategori · Ketik untuk Filter · Esc/Enter Tutup";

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
        overflow: "hidden",
      },
      h(
        Box,
        { flexDirection: "column", flexShrink: 0 },
        h(Text, { color: palette.goldBright, bold: true, wrap: "truncate-end" }, "■ BANTUAN & SHORTCUT AGENTIK CODE"),
        h(
          Box,
          { flexDirection: "row", gap: 1, overflow: "hidden" },
          ...HELP_TABS.map((t) => {
            const isActive = !filterText.trim() && t.id === activeTab;
            return h(
              Text,
              {
                key: t.id,
                color: isActive ? palette.goldBright : palette.subtle || palette.muted,
                bold: isActive,
                inverse: isActive,
              },
              isActive ? ` ${t.label} ` : ` ${t.label} `
            );
          })
        ),
        h(
          Box,
          { flexDirection: "row", overflow: "hidden" },
          h(Text, { color: palette.cyan, bold: true }, "Filter: "),
          filterText
            ? h(
                Text,
                { color: palette.text, wrap: "truncate-end" },
                `${filterText}█  (${itemCount} hasil · Backspace hapus · Esc bersihkan)`
              )
            : h(
                Text,
                { color: palette.subtle || palette.muted, wrap: "truncate-end" },
                "ketik kata kunci (cth: git, model, mouse, undo)..."
              )
        )
      ),
      h(
        Box,
        { flexDirection: "column", flexGrow: 1, flexShrink: 1, overflow: "hidden" },
        ...visible.map((row, idx) => {
          const rowKey = `${scrollTop + idx}-${row.kind}-${row.key || row.label || idx}`;
          if (row.kind === "spacer") {
            return h(Text, { key: rowKey }, " ");
          }
          if (row.kind === "section") {
            return h(Text, { key: rowKey, color: palette.cyan, bold: true, wrap: "truncate-end" }, row.label);
          }
          if (row.kind === "empty") {
            return h(Text, { key: rowKey, color: palette.subtle || palette.muted, wrap: "truncate-end" }, `  ${row.label}`);
          }
          if (row.kind === "shortcut") {
            return h(
              Box,
              { key: rowKey, flexDirection: "row" },
              h(Text, { color: palette.goldBright, bold: true }, `  ${row.key.padEnd(keyColWidth)}`),
              h(Text, { color: palette.text, wrap: "truncate-end" }, clip(row.desc, shortcutDescMax))
            );
          }
          return h(
            Box,
            { key: rowKey, flexDirection: "row" },
            h(Text, { color: palette.emerald || palette.cyan, bold: true }, `  ${row.key.padEnd(cmdColWidth)}`),
            h(Text, { color: palette.text, wrap: "truncate-end" }, clip(row.desc, cmdDescMax))
          );
        })
      ),
      h(
        Box,
        { flexShrink: 0 },
        h(Text, { color: palette.subtle || palette.muted, wrap: "truncate-end" }, scrollHint)
      )
    );
  }

  return null;
}


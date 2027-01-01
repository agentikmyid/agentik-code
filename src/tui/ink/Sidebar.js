import React from "react";
import { Box, Text } from "ink";
import {
  buildTrajectoryItems,
  formatTokens,
} from "../constants.js";
import { getAutoCompactTriggerTokens, getEffectiveAutoCompactCap } from "../../session.js";
import { getInkIcons } from "./theme.js";

const h = React.createElement;

function buildCtxBar(percent, width = 16) {
  const clamped = Math.max(0, Math.min(100, percent));
  const filled = Math.round((clamped / 100) * width);
  return "█".repeat(filled) + "░".repeat(Math.max(0, width - filled));
}

function clip(str, max) {
  const s = String(str || "");
  if (s.length <= max) return s;
  return `${s.slice(0, Math.max(0, max - 1))}…`;
}

function clipPathStart(str, max) {
  const s = String(str || "");
  if (s.length <= max) return s;
  const keep = Math.max(1, max - 1);
  const tail = s.slice(-keep);
  const slashIdx = tail.indexOf("/");
  if (slashIdx > 0 && slashIdx < keep - 4) {
    return `…${tail.slice(slashIdx)}`;
  }
  return `…${tail}`;
}

function parseChangedFile(entry) {
  if (typeof entry === "string") {
    const trimmed = entry.trim();
    const m = trimmed.match(/^([MADRCU?!]{1,2})\s+(.+)$/);
    if (m) return { code: m[1], file: m[2].trim() };
    return { code: "", file: trimmed };
  }
  if (entry && typeof entry === "object") {
    return {
      code: String(entry.code || "").trim(),
      file: String(entry.file || entry.path || "").trim(),
    };
  }
  return { code: "", file: String(entry || "") };
}

function getGitCodeColor(code, palette) {
  const c = String(code || "").trim().toUpperCase();
  if (c.includes("D")) return palette.rose;
  if (c.includes("A") || c.includes("?")) return palette.emerald;
  if (c.includes("M") || c.includes("R") || c.includes("C") || c.includes("U")) return palette.amber;
  return palette.muted;
}

const INNER_WIDTH = 30;
const DIVIDER = '─'.repeat(INNER_WIDTH);

const NAMED_FG = {
  black: '\x1b[30m',
  red: '\x1b[31m',
  green: '\x1b[32m',
  yellow: '\x1b[33m',
  blue: '\x1b[34m',
  magenta: '\x1b[35m',
  cyan: '\x1b[36m',
  white: '\x1b[37m',
  gray: '\x1b[90m',
  grey: '\x1b[90m',
  redBright: '\x1b[91m',
  greenBright: '\x1b[92m',
  yellowBright: '\x1b[93m',
  blueBright: '\x1b[94m',
  magentaBright: '\x1b[95m',
  cyanBright: '\x1b[96m',
  whiteBright: '\x1b[97m',
};

const fgAnsiCache = new Map();

function fgAnsi(colorVal) {
  if (!colorVal || typeof colorVal !== 'string') return '';
  const cached = fgAnsiCache.get(colorVal);
  if (cached !== undefined) return cached;
  let code = '';
  if (NAMED_FG[colorVal]) {
    code = NAMED_FG[colorVal];
  } else if (colorVal[0] === '#' && colorVal.length === 7) {
    const r = parseInt(colorVal.slice(1, 3), 16);
    const g = parseInt(colorVal.slice(3, 5), 16);
    const b = parseInt(colorVal.slice(5, 7), 16);
    if (Number.isFinite(r) && Number.isFinite(g) && Number.isFinite(b)) {
      code = `\x1b[38;2;${r};${g};${b}m`;
    }
  }
  fgAnsiCache.set(colorVal, code);
  return code;
}

function paint(text, colorVal, { bold = false, dim = false, mode = 'truecolor' } = {}) {
  const str = String(text ?? '');
  if (!str || mode === 'none') return str;
  let open = '';
  if (bold) open += '\x1b[1m';
  if (dim) open += '\x1b[2m';
  const fg = fgAnsi(colorVal);
  if (fg) open += fg;
  return open ? `${open}${str}\x1b[22m\x1b[39m` : str;
}

function SidebarBase({ state, palette, height = 24 }) {
  const mode = palette?.mode || 'truecolor';
  const icons = getInkIcons(state.config?.icons);
  const model = state.config?.model || 'gemini-4-hydrogen';
  const usage = state.usageTotals || { prompt: 0, completion: 0, total: 0 };
  const effectiveCtxLimit = getEffectiveAutoCompactCap(model, state.config?.autoCompactTokenLimit);
  const compactAt = getAutoCompactTriggerTokens(
    model,
    state.config?.autoCompactThreshold,
    state.config?.autoCompactTokenLimit
  );
  const autoCompactEnabled = state.config?.autoCompact !== false;
  const activeCtx = Math.max(0, Number(state.lastPromptTokens) || 0);
  const ctxPct = effectiveCtxLimit > 0 ? Math.min(100, Math.round((activeCtx / effectiveCtxLimit) * 100)) : 0;
  const ctxColor = ctxPct >= 80 ? palette.rose : ctxPct >= 50 ? palette.amber : palette.emerald;

  const workspaceFiles = Array.isArray(state.workspaceFiles) ? state.workspaceFiles : [];
  const hasAgentsMd =
    typeof state.hasAgentsMd === 'boolean'
      ? state.hasAgentsMd
      : workspaceFiles.some((f) => f === 'AGENTS.md' || f === 'CLAUDE.md');

  const modeBadges = [];
  if (state.config?.planMode) modeBadges.push({ label: 'PLAN', color: palette.indigo });
  const imgCount = Array.isArray(state.pendingAttachments) ? state.pendingAttachments.length : 0;
  if (imgCount > 0) modeBadges.push({ label: 'IMG:' + imgCount, color: palette.amber });

  const changed = Array.isArray(state.gitChangedFiles) ? state.gitChangedFiles : [];
  const timeline = Array.isArray(state.timeline) ? state.timeline : [];
  let turnCount = 0;
  let toolCount = 0;
  for (const entry of timeline) {
    if (entry?.kind === 'user') turnCount++;
    else if (entry?.kind === 'tool') toolCount++;
  }
  const trajCount = buildTrajectoryItems(timeline).length;

  const cachedTok = Math.max(0, Number(usage.cached) || 0);
  const savedTok = Math.round(cachedTok * 0.5);
  const cachePct = usage.prompt > 0 && cachedTok > 0 ? Math.min(99, Math.round((cachedTok / usage.prompt) * 100)) : 0;
  const safeHeight = Math.max(4, Number(height) || 24);
  const innerHeight = Math.max(2, safeHeight - 2);
  const sessionLines = 5 + (cachedTok > 0 ? 1 : 0) + (modeBadges.length > 0 ? 1 : 0);
  const workspaceLines = 4;
  const dividerLines = 2;
  const modifiedHeaderLines = 1;
  const footerLines = 2;
  const availableModRows = Math.max(
    0,
    innerHeight - sessionLines - workspaceLines - dividerLines - modifiedHeaderLines - footerLines
  );
  const hasOverflow = changed.length > availableModRows;
  const visibleModCount = availableModRows === 0 ? 0 : hasOverflow ? Math.max(1, availableModRows - 1) : changed.length;
  const visibleChanged = changed.slice(0, visibleModCount);
  const hiddenChangedCount = Math.max(0, changed.length - visibleModCount);

  const branchLabel = state.gitBranch ? clip(state.gitBranch, icons.branch ? 9 : 11) : '';
  const branchExtra = branchLabel ? branchLabel.length + icons.branch.length + 3 : 0;
  const wsNameMax = Math.max(8, INNER_WIDTH - branchExtra - icons.folder.length);
  const wsNameLabel = clip(state.workspaceName || '-', wsNameMax);

  const footerHint =
    trajCount > 0
      ? '^B hide · ^T traj (' + trajCount + ')'
      : '^B hide · ^T traj';

  // Pre-render Sidebar into a single ANSI Text block to avoid ~25 Yoga nodes per frame
  const rows = [];
  rows.push(paint(clip(icons.session + ' SESSION', INNER_WIDTH), palette.goldBright, { bold: true, mode }));
  rows.push(
    paint('Ctx ', palette.muted, { mode }) +
      paint(buildCtxBar(ctxPct, 16), ctxColor, { mode }) +
      paint(' ' + ctxPct + '%', ctxColor, { bold: true, mode })
  );
  const autoLabel = autoCompactEnabled ? ' · auto @' + formatTokens(compactAt) : ' · auto OFF';
  rows.push(
    paint(
      clip(formatTokens(activeCtx) + '/' + formatTokens(effectiveCtxLimit) + autoLabel, INNER_WIDTH),
      palette.subtle || palette.muted,
      { mode }
    )
  );
  rows.push(
    paint(
      clip(formatTokens(usage.total) + ' (in ' + formatTokens(usage.prompt) + ' out ' + formatTokens(usage.completion) + ')', INNER_WIDTH),
      palette.text,
      { mode }
    )
  );
  if (cachedTok > 0) {
    const cacheLabel =
      cachePct > 0
        ? 'Hemat: ' + formatTokens(savedTok) + ' (' + cachePct + '% cache)'
        : 'Hemat: ' + formatTokens(savedTok) + ' (cache -50%)';
    rows.push(
      paint(
        clip(cacheLabel, INNER_WIDTH),
        palette.emerald,
        { mode }
      )
    );
  }
  rows.push(paint(clip('Turns: ' + turnCount + ' · Tools: ' + toolCount, INNER_WIDTH), palette.muted, { mode }));
  if (modeBadges.length > 0) {
    rows.push(
      modeBadges
        .map((b, i) => (i > 0 ? paint(' · ', palette.muted, { mode }) : '') + paint(b.label, b.color, { bold: true, mode }))
        .join('')
    );
  }
  rows.push(paint(DIVIDER, palette.border, { dim: true, mode }));
  rows.push(paint(clip(icons.workspace + ' WORKSPACE', INNER_WIDTH), palette.goldBright, { bold: true, mode }));
  rows.push(
    paint(icons.folder + wsNameLabel, palette.text, { mode }) +
      (branchLabel ? paint(' (' + icons.branch + branchLabel + ')', palette.cyan, { mode }) : '')
  );
  rows.push(
    paint('Files: ' + workspaceFiles.length + ' · ', palette.muted, { mode }) +
      paint(
        hasAgentsMd ? 'AGENTS.md ' + icons.check : 'AGENTS.md —',
        hasAgentsMd ? palette.emerald : palette.muted,
        { mode }
      )
  );
  const autoMemoryEnabled = state.config?.autoMemory !== false;
  const memProj = Math.max(0, Number(state.memoryCounts?.project) || 0);
  const memGlob = Math.max(0, Number(state.memoryCounts?.global) || 0);
  const memStatus = !autoMemoryEnabled
    ? paint('OFF', palette.muted, { mode })
    : memProj + memGlob > 0
      ? paint(clip(memProj + ' proj · ' + memGlob + ' global', INNER_WIDTH - 8), palette.emerald, { mode })
      : paint('ON (0)', palette.emerald, { mode });
  rows.push(paint('Memory: ', palette.muted, { mode }) + memStatus);
  rows.push(paint(DIVIDER, palette.border, { dim: true, mode }));
  rows.push(
    paint(
      clip(icons.modified + ' MODIFIED (' + changed.length + ')', INNER_WIDTH),
      changed.length > 0 ? palette.amber : palette.muted,
      { bold: true, mode }
    )
  );
  if (changed.length === 0) {
    rows.push(paint(clip('Working tree bersih ' + icons.check, INNER_WIDTH), palette.subtle || palette.muted, { mode }));
  } else {
    for (const f of visibleChanged) {
      const { code, file } = parseChangedFile(f);
      const codeColor = getGitCodeColor(code, palette);
      const codeCol = code ? code.padEnd(2, ' ') + ' ' : '  ';
      const maxFileLen = Math.max(8, INNER_WIDTH - codeCol.length);
      rows.push(
        paint(codeCol, codeColor, { bold: true, mode }) +
          paint(clipPathStart(file, maxFileLen), palette.text, { mode })
      );
    }
    if (hiddenChangedCount > 0) {
      rows.push(paint('+' + hiddenChangedCount + ' lainnya', palette.subtle || palette.muted, { mode }));
    }
  }

  // Strictly cap content rows to innerHeight - 1 so Sidebar never overflows
  // when bottom overlays (e.g. UpdatePopupBar / ConfirmBar) shrink available height.
  if (rows.length > innerHeight - 1) {
    rows.length = Math.max(0, innerHeight - 1);
  }
  // Push footer hint to the bottom of the sidebar panel
  while (rows.length < innerHeight - 1) {
    rows.push('');
  }
  rows.push(paint(clip(footerHint, INNER_WIDTH), palette.subtle || palette.muted, { mode }));

  return h(
    Box,
    {
      width: 34,
      height: safeHeight,
      flexShrink: 0,
      flexDirection: 'column',
      borderStyle: 'single',
      borderColor: palette.border,
      backgroundColor: palette.surface,
      borderBackgroundColor: palette.surface,
      paddingX: 1,
      overflow: 'hidden',
    },
    h(Text, { wrap: 'none' }, rows.join('\n'))
  );
}

export const Sidebar = React.memo(
  SidebarBase,
  (prev, next) =>
    prev.renderKey !== undefined &&
    prev.renderKey === next.renderKey &&
    prev.height === next.height &&
    prev.palette === next.palette
);

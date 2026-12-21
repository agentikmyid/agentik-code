import React from "react";
import { Box, Text } from "ink";
import {
  buildTrajectoryItems,
  formatTokens,
  getModelContextLimit,
} from "../constants.js";
import { DEFAULT_AUTO_COMPACT_TOKEN_CAP } from "../../session.js";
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

function SidebarBase({ state, palette, height = 24 }) {
  const icons = getInkIcons(state.config?.icons);
  const model = state.config?.model || 'gemini-4-hydrogen';
  const usage = state.usageTotals || { prompt: 0, completion: 0, total: 0 };
  const rawCtxLimit = getModelContextLimit(model);
  const effectiveCtxLimit = Math.min(rawCtxLimit, DEFAULT_AUTO_COMPACT_TOKEN_CAP);
  const compactAt = Math.floor(effectiveCtxLimit * 0.8);
  const activeCtx = Math.max(0, Number(state.lastPromptTokens) || 0);
  const ctxPct = effectiveCtxLimit > 0 ? Math.min(100, Math.round((activeCtx / effectiveCtxLimit) * 100)) : 0;
  const ctxColor = ctxPct >= 80 ? palette.rose : ctxPct >= 50 ? palette.amber : palette.emerald;

  const workspaceFiles = Array.isArray(state.workspaceFiles) ? state.workspaceFiles : [];
  const hasAgentsMd =
    typeof state.hasAgentsMd === 'boolean'
      ? state.hasAgentsMd
      : workspaceFiles.some((f) => f === 'AGENTS.md' || f === 'CLAUDE.md');

  const modeBadges = [];
  if (state.config?.verbose) modeBadges.push({ label: 'VERBOSE', color: palette.cyan });
  if (state.config?.autoApprove) modeBadges.push({ label: 'AUTO', color: palette.emerald });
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

  const innerHeight = Math.max(12, (Number(height) || 24) - 2);
  const sessionLines = 5 + (modeBadges.length > 0 ? 1 : 0);
  const workspaceLines = 3;
  const dividerLines = 2;
  const modifiedHeaderLines = 1;
  const footerLines = 2;
  const availableModRows = Math.max(
    3,
    innerHeight - sessionLines - workspaceLines - dividerLines - modifiedHeaderLines - footerLines
  );
  const hasOverflow = changed.length > availableModRows;
  const visibleModCount = hasOverflow ? Math.max(1, availableModRows - 1) : changed.length;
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

  return h(
    Box,
    {
      width: 34,
      flexShrink: 0,
      flexDirection: 'column',
      borderStyle: 'single',
      borderColor: palette.border,
      backgroundColor: palette.surface,
      borderBackgroundColor: palette.surface,
      paddingX: 1,
      overflow: 'hidden',
    },
    h(
      Box,
      { flexDirection: 'column', flexShrink: 0 },
      h(Text, { color: palette.goldBright, bold: true }, icons.session + ' SESSION'),
      h(
        Box,
        { flexDirection: 'row' },
        h(Text, { color: palette.muted }, 'Ctx '),
        h(Text, { color: ctxColor }, buildCtxBar(ctxPct, 16)),
        h(Text, { color: ctxColor, bold: true }, ' ' + ctxPct + '%')
      ),
      h(
        Text,
        { color: palette.muted, dimColor: true, wrap: 'truncate-end' },
        formatTokens(activeCtx) + '/' + formatTokens(effectiveCtxLimit) + ' · auto @' + formatTokens(compactAt)
      ),
      h(
        Text,
        { color: palette.text, wrap: 'truncate-end' },
        formatTokens(usage.total) + ' (in ' + formatTokens(usage.prompt) + ' out ' + formatTokens(usage.completion) + ')'
      ),
      h(
        Text,
        { color: palette.muted, wrap: 'truncate-end' },
        'Turns: ' + turnCount + ' · Tools: ' + toolCount
      ),
      modeBadges.length > 0
        ? h(
            Text,
            { wrap: 'truncate-end' },
            ...modeBadges.flatMap((b, i) => [
              i > 0 ? h(Text, { key: 'sp-' + i, color: palette.muted }, ' · ') : null,
              h(Text, { key: 'bd-' + i, color: b.color, bold: true }, b.label),
            ])
          )
        : null
    ),
    h(Text, { color: palette.border, dimColor: true }, DIVIDER),
    h(
      Box,
      { flexDirection: 'column', flexShrink: 0 },
      h(Text, { color: palette.goldBright, bold: true }, icons.workspace + ' WORKSPACE'),
      h(
        Text,
        { color: palette.text, wrap: 'truncate-end' },
        icons.folder + wsNameLabel,
        branchLabel ? h(Text, { color: palette.cyan }, ' (' + icons.branch + branchLabel + ')') : null
      ),
      h(
        Text,
        { wrap: 'truncate-end' },
        h(Text, { color: palette.muted }, 'Files: ' + workspaceFiles.length + ' · '),
        h(
          Text,
          { color: hasAgentsMd ? palette.emerald : palette.muted, dimColor: !hasAgentsMd },
          hasAgentsMd ? 'AGENTS.md ' + icons.check : 'AGENTS.md —'
        )
      )
    ),
    h(Text, { color: palette.border, dimColor: true }, DIVIDER),
    h(
      Box,
      { flexDirection: 'column', flexGrow: 1, overflow: 'hidden' },
      h(
        Text,
        { color: changed.length > 0 ? palette.amber : palette.muted, bold: true },
        icons.modified + ' MODIFIED (' + changed.length + ')'
      ),
      changed.length === 0
        ? h(Text, { color: palette.muted, dimColor: true }, 'Working tree bersih ' + icons.check)
        : [
            ...visibleChanged.map((f, idx) => {
              const { code, file } = parseChangedFile(f);
              const codeColor = getGitCodeColor(code, palette);
              const codeCol = code ? code.padEnd(2, ' ') + ' ' : '  ';
              const maxFileLen = Math.max(8, INNER_WIDTH - codeCol.length);
              return h(
                Text,
                { key: 'chg-' + idx, color: palette.text, wrap: 'truncate-end' },
                h(Text, { color: codeColor, bold: true }, codeCol),
                clipPathStart(file, maxFileLen)
              );
            }),
            hiddenChangedCount > 0
              ? h(Text, { key: 'chg-more', color: palette.muted, dimColor: true }, '+' + hiddenChangedCount + ' lainnya')
              : null,
          ]
    ),
    h(
      Box,
      { flexShrink: 0, marginTop: 1 },
      h(Text, { color: palette.muted, dimColor: true, wrap: 'truncate-end' }, footerHint)
    )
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

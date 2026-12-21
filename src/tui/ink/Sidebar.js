import React from "react";
import { Box, Text } from "ink";
import {
  buildTrajectoryItems,
  formatTokens,
  getModelContextLimit,
} from "../constants.js";
import { DEFAULT_AUTO_COMPACT_TOKEN_CAP } from "../../session.js";

const h = React.createElement;

function buildCtxBar(percent, width = 12) {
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

function SidebarBase({ state, palette, height = 24 }) {
  const model = state.config?.model || "gemini-4-hydrogen";
  const usage = state.usageTotals || { prompt: 0, completion: 0, total: 0 };
  const rawCtxLimit = getModelContextLimit(model);
  const effectiveCtxLimit = Math.min(rawCtxLimit, DEFAULT_AUTO_COMPACT_TOKEN_CAP);
  const compactAt = Math.floor(effectiveCtxLimit * 0.8);
  const activeCtx = Math.max(0, Number(state.lastPromptTokens) || 0);
  const ctxPct =
    effectiveCtxLimit > 0 ? Math.min(100, Math.round((activeCtx / effectiveCtxLimit) * 100)) : 0;
  const ctxColor = ctxPct >= 80 ? palette.rose : ctxPct >= 50 ? palette.amber : palette.emerald;

  const workspaceFiles = Array.isArray(state.workspaceFiles) ? state.workspaceFiles : [];
  const hasAgentsMd =
    typeof state.hasAgentsMd === "boolean"
      ? state.hasAgentsMd
      : workspaceFiles.some((f) => f === "AGENTS.md" || f === "CLAUDE.md");

  const modeBadges = [];
  if (state.config?.verbose) modeBadges.push({ label: "VERBOSE", color: palette.cyan });
  if (state.config?.autoApprove) modeBadges.push({ label: "AUTO", color: palette.emerald });
  if (state.config?.planMode) modeBadges.push({ label: "PLAN", color: palette.indigo });
  const imgCount = Array.isArray(state.pendingAttachments) ? state.pendingAttachments.length : 0;
  if (imgCount > 0) modeBadges.push({ label: `IMG:${imgCount}`, color: palette.amber });

  const changed = Array.isArray(state.gitChangedFiles) ? state.gitChangedFiles : [];
  const trajItems = buildTrajectoryItems(state.timeline);

  const innerHeight = Math.max(12, (Number(height) || 24) - 2);
  const workspaceLines = 4;
  const modifiedLines =
    changed.length > 0 ? 2 + Math.min(changed.length, 3) + (changed.length > 3 ? 1 : 0) : 0;
  const sessionLines = 5 + (modeBadges.length > 0 ? 1 : 0);
  const trajHeaderLines = 2;
  const footerLines = 2;
  const maxTraj = Math.max(
    3,
    innerHeight - workspaceLines - modifiedLines - sessionLines - trajHeaderLines - footerLines
  );
  const recentTraj = trajItems.slice(-maxTraj);

  const wsLine = state.gitBranch
    ? `${clip(state.workspaceName || "-", 15)} (${clip(state.gitBranch, 11)})`
    : clip(state.workspaceName || "-", 29);

  return h(
    Box,
    {
      width: 34,
      flexShrink: 0,
      flexDirection: "column",
      borderStyle: "single",
      borderColor: palette.border,
      paddingX: 1,
      overflow: "hidden",
    },
    // Section 1: Workspace
    h(
      Box,
      { flexDirection: "column", flexShrink: 0 },
      h(Text, { color: palette.goldBright, bold: true }, "■ WORKSPACE"),
      h(Text, { color: palette.text, wrap: "truncate-end" }, wsLine),
      h(
        Text,
        { color: palette.muted, wrap: "truncate-end" },
        `Undo siap: ${state.undoCount || 0} · Files: ${workspaceFiles.length}`
      ),
      h(
        Text,
        { color: hasAgentsMd ? palette.emerald : palette.muted, dimColor: !hasAgentsMd, wrap: "truncate-end" },
        hasAgentsMd ? "AGENTS.md ✓" : "AGENTS.md — (/init)"
      )
    ),

    // Section 2: Modified Git Files
    changed.length > 0
      ? h(
          Box,
          { flexDirection: "column", marginTop: 1, flexShrink: 0 },
          h(Text, { color: palette.amber, bold: true }, `■ MODIFIED (${changed.length})`),
          ...changed.slice(0, 3).map((f, idx) => {
            const { code, file } = parseChangedFile(f);
            const codeColor = getGitCodeColor(code, palette);
            const codePrefix = code ? `${code} ` : "";
            const maxFileLen = Math.max(8, 28 - codePrefix.length);
            return h(
              Text,
              { key: `chg-${idx}`, color: palette.muted, wrap: "truncate-end" },
              "• ",
              code ? h(Text, { color: codeColor, bold: true }, codePrefix) : null,
              h(Text, { color: palette.text }, clipPathStart(file, maxFileLen))
            );
          }),
          changed.length > 3
            ? h(Text, { color: palette.muted, dimColor: true }, `+${changed.length - 3} lainnya`)
            : null
        )
      : null,

    // Section 3: Session Tokens & Context
    h(
      Box,
      { flexDirection: "column", marginTop: 1, flexShrink: 0 },
      h(Text, { color: palette.goldBright, bold: true }, "■ SESSION"),
      h(
        Text,
        { color: palette.text, wrap: "truncate-end" },
        `${formatTokens(usage.total)} (in ${formatTokens(usage.prompt)} out ${formatTokens(usage.completion)})`
      ),
      h(
        Box,
        { flexDirection: "row" },
        h(Text, { color: palette.muted }, "Ctx "),
        h(Text, { color: ctxColor }, buildCtxBar(ctxPct, 12)),
        h(Text, { color: ctxColor, bold: true }, ` ${ctxPct}%`)
      ),
      h(
        Text,
        { color: palette.muted, dimColor: true, wrap: "truncate-end" },
        `${formatTokens(activeCtx)}/${formatTokens(effectiveCtxLimit)} · auto @${formatTokens(compactAt)}`
      ),
      modeBadges.length > 0
        ? h(
            Text,
            { wrap: "truncate-end" },
            ...modeBadges.flatMap((b, i) => [
              i > 0 ? h(Text, { key: `sp-${i}`, color: palette.muted }, " · ") : null,
              h(Text, { key: `bd-${i}`, color: b.color, bold: true }, b.label),
            ])
          )
        : null
    ),

    // Section 4: Mini Trajectory
    h(
      Box,
      { flexDirection: "column", marginTop: 1, flexGrow: 1, overflow: "hidden" },
      h(
        Text,
        { color: palette.indigo, bold: true, wrap: "truncate-end" },
        `■ TRAJECTORY (${trajItems.length} · Ctrl+T)`
      ),
      recentTraj.length === 0
        ? h(Text, { color: palette.muted, dimColor: true }, "Belum ada aktivitas.")
        : recentTraj.map((item, idx) => {
            const iconColor =
              item.status === "error"
                ? palette.rose
                : item.status === "running"
                  ? palette.amber
                  : item.kind === "tool"
                    ? palette.emerald
                    : item.kind === "thinking"
                      ? palette.indigo
                      : palette.cyan;
            return h(
              Text,
              { key: `tr-${idx}`, color: palette.text, wrap: "truncate-end" },
              h(Text, { color: iconColor }, `${item.icon} `),
              clip(item.label, 27)
            );
          })
    ),

    // Section 5: Mini Shortcut Footer
    h(
      Box,
      { flexShrink: 0, marginTop: 1 },
      h(
        Text,
        { color: palette.muted, dimColor: true, wrap: "truncate-end" },
        "^B hide · ^P model · /compact"
      )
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

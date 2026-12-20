import React from "react";
import { Box, Text } from "ink";
import {
  buildTrajectoryItems,
  formatTokens,
  getModelContextLimit,
} from "../constants.js";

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

function formatChangedFile(entry) {
  if (typeof entry === "string") return entry;
  if (entry && typeof entry === "object") {
    const code = entry.code ? `${entry.code} ` : "";
    return `${code}${entry.file || entry.path || ""}`.trim();
  }
  return String(entry || "");
}

function SidebarBase({ state, palette }) {
  const model = state.config?.model || "gemini-4-hydrogen";
  const usage = state.usageTotals || { prompt: 0, completion: 0, total: 0 };
  const ctxLimit = getModelContextLimit(model);
  const activeCtx = Math.max(0, Number(state.lastPromptTokens) || 0);
  const ctxPct = ctxLimit > 0 ? Math.min(100, Math.round((activeCtx / ctxLimit) * 100)) : 0;
  const ctxColor = ctxPct >= 80 ? palette.rose : ctxPct >= 50 ? palette.amber : palette.emerald;

  const changed = Array.isArray(state.gitChangedFiles) ? state.gitChangedFiles : [];
  const trajItems = buildTrajectoryItems(state.timeline);
  const recentTraj = trajItems.slice(-4);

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
        `Undo siap: ${state.undoCount || 0} · Files: ${(state.workspaceFiles || []).length}`
      )
    ),

    // Section 2: Modified Git Files
    changed.length > 0
      ? h(
          Box,
          { flexDirection: "column", marginTop: 1, flexShrink: 0 },
          h(Text, { color: palette.amber, bold: true }, `■ MODIFIED (${changed.length})`),
          ...changed.slice(0, 3).map((f, idx) =>
            h(
              Text,
              { key: `chg-${idx}`, color: palette.muted, wrap: "truncate-end" },
              `• ${clip(formatChangedFile(f), 27)}`
            )
          ),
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
        `${formatTokens(activeCtx)} / ${formatTokens(ctxLimit)} aktif`
      )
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
    )
  );
}

export const Sidebar = React.memo(
  SidebarBase,
  (prev, next) =>
    prev.renderKey !== undefined &&
    prev.renderKey === next.renderKey &&
    prev.palette === next.palette
);

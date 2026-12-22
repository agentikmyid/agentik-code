import React from "react";
import { Box, Text } from "ink";
import { VERSION } from "../../config.js";
import { getInkIcons } from "./theme.js";

const h = React.createElement;

function HeaderBase({ state, palette, cols, showSidebar }) {
  const icons = getInkIcons(state.config?.icons);
  const model = state.config?.model || "gemini-4-hydrogen";
  const isAuto = Boolean(state.config?.autoApprove);
  const branch = state.gitBranch ? ` (${icons.branch}${state.gitBranch})` : "";
  const narrowHidden = state.sidebarOpen && !showSidebar;

  return h(
    Box,
    {
      width: "100%",
      flexShrink: 0,
      borderStyle: "single",
      borderColor: palette.border,
      backgroundColor: palette.surface,
      borderBackgroundColor: palette.surface,
      paddingX: 1,
      flexDirection: "row",
      alignItems: "center",
      justifyContent: "space-between",
    },
    h(
      Box,
      { flexShrink: 1, marginRight: 1 },
      h(
        Text,
        { wrap: "truncate-end" },
        h(Text, { color: palette.goldBright, bold: true }, `${icons.brand} AGENTIK CODE v${VERSION}`),
        h(Text, { color: palette.subtle || palette.muted }, " │ "),
        h(Text, { color: palette.cyan, bold: true }, `${icons.model}${model}`),
        h(Text, { color: palette.subtle || palette.muted }, " │ "),
        h(Text, { color: palette.text }, `${icons.folder}${state.workspaceName || "workspace"}${branch}`)
      )
    ),
    h(
      Box,
      { flexShrink: 0, flexDirection: "row" },
      narrowHidden
        ? h(Text, { color: palette.subtle || palette.muted, wrap: "truncate-end" }, "Sidebar auto-hide (<104 kol) │ ")
        : null,
      state.updateInfo
        ? h(Text, { color: palette.goldBright, bold: true }, `↑ v${state.updateInfo.latestVersion} │ `)
        : null,
      state.config?.planMode
        ? h(Text, { color: palette.cyan, bold: true }, "PLAN")
        : h(
            Text,
            {
              color: isAuto ? palette.amber : palette.emerald,
              bold: true,
            },
            isAuto ? "AUTO" : "SAFE"
          ),
      state.config?.verbose
        ? h(Text, { color: palette.indigo, bold: true }, " · VERBOSE")
        : null,
      state.collapsedBlocks
        ? h(Text, { color: palette.muted }, " · RINGKAS")
        : null
    )
  );
}

export const Header = React.memo(
  HeaderBase,
  (prev, next) =>
    prev.renderKey !== undefined &&
    prev.renderKey === next.renderKey &&
    prev.palette === next.palette &&
    prev.cols === next.cols &&
    prev.showSidebar === next.showSidebar
);

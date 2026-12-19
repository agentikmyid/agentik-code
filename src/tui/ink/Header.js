import React from "react";
import { Box, Spacer, Text } from "ink";
import { VERSION } from "../../config.js";

const h = React.createElement;

export function Header({ state, palette, cols, showSidebar }) {
  const model = state.config?.model || "gemini-4-hydrogen";
  const isAuto = Boolean(state.config?.autoApprove);
  const branch = state.gitBranch ? ` (${state.gitBranch})` : "";
  const narrowHidden = state.sidebarOpen && !showSidebar;

  return h(
    Box,
    {
      width: "100%",
      flexShrink: 0,
      borderStyle: "single",
      borderColor: palette.border,
      paddingX: 1,
      flexDirection: "row",
      alignItems: "center",
    },
    h(Text, { color: palette.goldBright, bold: true }, `■ AGENTIK CODE v${VERSION}`),
    h(Text, { color: palette.muted }, " │ "),
    h(Text, { color: palette.cyan, bold: true }, model),
    h(Text, { color: palette.muted }, " │ "),
    h(Text, { color: palette.text }, `${state.workspaceName || "workspace"}${branch}`),
    h(Spacer),
    narrowHidden
      ? h(Text, { color: palette.muted, dimColor: true }, "Sidebar auto-hide (<104 kol) │ ")
      : null,
    state.updateInfo
      ? h(Text, { color: palette.goldBright, bold: true }, `↑ v${state.updateInfo.latestVersion} │ `)
      : null,
    h(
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
  );
}

import React from "react";
import { Box, Text } from "ink";
import { getConfirmOptions } from "../constants.js";

const h = React.createElement;

export function ConfirmBar({ pendingConfirm, palette }) {
  if (!pendingConfirm) return null;
  const options = getConfirmOptions(pendingConfirm);
  const selectedIdx = (pendingConfirm.selectedIdx ?? 0) % options.length;
  const activeOpt = options[selectedIdx];
  const toolTitle = String(pendingConfirm.toolName || "TOOL").toUpperCase();

  return h(
    Box,
    {
      flexDirection: "column",
      borderStyle: "round",
      borderColor: palette.goldBright,
      paddingX: 1,
      width: "100%",
    },
    h(
      Box,
      { flexDirection: "row" },
      h(Text, { color: palette.goldBright, bold: true }, `■ KONFIRMASI: ${toolTitle}`),
      h(Text, { color: palette.muted }, ` — ${pendingConfirm.summary || pendingConfirm.toolName}`)
    ),
    h(
      Box,
      { flexDirection: "row", flexWrap: "wrap", gap: 2, marginTop: 0 },
      ...options.map((opt, idx) => {
        const isSel = idx === selectedIdx;
        const color =
          opt.action === "allow"
            ? palette.emerald
            : opt.action === "deny"
              ? palette.rose
              : opt.action === "always"
                ? palette.goldBright
                : opt.action === "toggle_diff"
                  ? palette.cyan
                  : palette.muted;
        return h(
          Text,
          {
            key: opt.action,
            color: isSel ? palette.goldBright : color,
            bold: isSel,
            inverse: isSel,
          },
          isSel ? ` » ${opt.label} ` : ` ${opt.label} `
        );
      })
    ),
    activeOpt
      ? h(
          Text,
          { color: palette.muted, dimColor: true },
          `${activeOpt.desc} · ←/→/Tab pilih · Enter konfirmasi`
        )
      : null
  );
}

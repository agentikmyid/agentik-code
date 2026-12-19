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
  const cleanSummary = String(pendingConfirm.summary || pendingConfirm.toolName || "")
    .replace(/\s+/g, " ")
    .trim();

  return h(
    Box,
    {
      flexDirection: "column",
      flexShrink: 0,
      borderStyle: "round",
      borderColor: palette.goldBright,
      paddingX: 1,
      width: "100%",
    },
    h(
      Text,
      { wrap: "truncate-end" },
      h(Text, { color: palette.goldBright, bold: true }, `■ KONFIRMASI: ${toolTitle}`),
      h(Text, { color: palette.muted }, ` — ${cleanSummary}`)
    ),
    h(
      Box,
      { flexDirection: "row", flexWrap: "wrap", columnGap: 1, marginTop: 0 },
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
          Box,
          { key: opt.action, flexShrink: 0 },
          h(
            Text,
            {
              color: isSel ? palette.goldBright : color,
              bold: isSel,
              inverse: isSel,
              wrap: "truncate-end",
            },
            isSel ? ` » ${opt.label} ` : ` ${opt.label} `
          )
        );
      })
    ),
    activeOpt
      ? h(
          Text,
          { color: palette.muted, dimColor: true, wrap: "truncate-end" },
          `${activeOpt.desc} · ←/→/Tab pilih · Enter konfirmasi`
        )
      : null
  );
}

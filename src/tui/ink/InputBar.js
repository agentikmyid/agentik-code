import React, { useEffect, useState } from "react";
import { Box, Spacer, Text } from "ink";
import {
  formatElapsed,
  getFileSuggestions,
  getSlashSuggestions,
  getThinkingAnimation,
  MAX_SLASH_SUGGESTIONS,
  SPINNER_FRAMES,
  THINKING_WAVE_FRAMES,
} from "../constants.js";

export const BUSY_FOOTER_ANIM_INTERVAL_MS = 16; // 60 FPS isolated footer animation

const h = React.createElement;

function renderInputWithCursor(input, cursor, palette, isFocused) {
  const text = String(input || "");
  const pos = Math.max(0, Math.min(cursor || 0, text.length));
  const lines = [];
  let offset = 0;
  const rawLines = text.split("\n");

  for (let i = 0; i < rawLines.length; i++) {
    const line = rawLines[i];
    const lineStart = offset;
    const lineEnd = offset + line.length;
    const prefix = i === 0 ? "❯ " : "  ";

    if (isFocused && pos >= lineStart && pos <= lineEnd) {
      const rel = pos - lineStart;
      const before = line.slice(0, rel);
      const ch = rel < line.length ? line[rel] : " ";
      const after = rel < line.length ? line.slice(rel + 1) : "";
      lines.push(
        h(
          Text,
          { key: `in-${i}`, color: palette.text },
          h(Text, { color: palette.goldBright, bold: true }, prefix),
          before,
          h(Text, { inverse: true }, ch),
          after
        )
      );
    } else {
      lines.push(
        h(
          Text,
          { key: `in-${i}`, color: palette.text },
          h(Text, { color: palette.goldBright, bold: true }, prefix),
          line
        )
      );
    }
    offset = lineEnd + 1;
  }
  return lines;
}

export function InputBar({ state, palette, slashItems: precomputedSlash, filePopup: precomputedFile }) {
  const isFocused = !state.modal && !state.pendingConfirm;
  const slashItems = precomputedSlash ?? (isFocused ? getSlashSuggestions(state.input).slice(0, MAX_SLASH_SUGGESTIONS) : []);
  const filePopup = precomputedFile ?? (isFocused && slashItems.length === 0 ? getFileSuggestions(state) : { items: [] });

  // Isolated 60fps animation tick inside InputBar so Timeline & Sidebar don't re-render every 16ms
  const [animTick, setAnimTick] = useState(0);
  useEffect(() => {
    if (!state.busy) {
      setAnimTick(0);
      return;
    }
    const timer = setInterval(() => {
      setAnimTick((t) => (t + 1) % 60_000);
    }, BUSY_FOOTER_ANIM_INTERVAL_MS);
    timer.unref?.();
    return () => clearInterval(timer);
  }, [state.busy]);

  const baseFrame = Math.max(0, Math.floor(Number(state.spinnerFrame) || 0));
  const anim = getThinkingAnimation(baseFrame);
  const spinner = animTick > 0
    ? SPINNER_FRAMES[(baseFrame + Math.floor(animTick / 4)) % SPINNER_FRAMES.length]
    : anim.spinner;
  const wave = animTick > 0
    ? THINKING_WAVE_FRAMES[(baseFrame + Math.floor(animTick / 3)) % THINKING_WAVE_FRAMES.length]
    : anim.wave;
  const statusText = String(state.statusText || "").trim();
  const isCompacting = /meringkas|compact/i.test(statusText);
  const elapsedSec = state.busy && state.busyStartedAt
    ? Math.max(0, Math.floor((Date.now() - state.busyStartedAt) / 1000))
    : 0;
  const elapsedLabel = formatElapsed(elapsedSec);
  const queuedCount = Array.isArray(state.queuedPrompts) ? state.queuedPrompts.length : 0;
  const timeline = Array.isArray(state.timeline) ? state.timeline : [];
  const lastEntry = timeline[timeline.length - 1];
  const activeModel =
    (lastEntry?.kind === "assistant" && lastEntry.model) ||
    state.config?.model ||
    "gemini-4-hydrogen";

  return h(
    Box,
    { flexDirection: "column", width: "100%", flexShrink: 0 },
    // Slash suggestions popup
    slashItems.length > 0
      ? h(
          Box,
          {
            flexDirection: "column",
            borderStyle: "single",
            borderColor: palette.indigo,
            backgroundColor: palette.surface,
        borderBackgroundColor: palette.surface,
            paddingX: 1,
          },
          ...slashItems.map((item, idx) => {
            const active = idx === state.slashIdx % slashItems.length;
            return h(
              Text,
              { key: item.cmd, color: active ? palette.goldBright : palette.text, bold: active },
              active ? "▸ " : "  ",
              h(Text, { color: active ? palette.goldBright : palette.cyan, bold: true }, item.cmd.padEnd(14)),
              item.desc
            );
          })
        )
      : null,

    // @file suggestions popup
    filePopup.items.length > 0
      ? h(
          Box,
          {
            flexDirection: "column",
            borderStyle: "single",
            borderColor: palette.cyan,
            backgroundColor: palette.surface,
        borderBackgroundColor: palette.surface,
            paddingX: 1,
          },
          h(Text, { color: palette.cyan, bold: true }, "■ LAMPIRKAN FILE (@file · ↑/↓ pilih · Tab/Enter)"),
          ...filePopup.items.map((file, idx) => {
            const active = idx === state.fileIdx % filePopup.items.length;
            return h(
              Text,
              { key: file, color: active ? palette.goldBright : palette.text, bold: active },
              active ? "▸ " : "  ",
              `@${file}`
            );
          })
        )
      : null,

    // Queued image attachments preview (/attach)
    Array.isArray(state.pendingAttachments) && state.pendingAttachments.length > 0
      ? h(
          Box,
          { paddingX: 1, width: "100%" },
          h(
            Text,
            { color: palette.cyan, bold: true },
            `📎 Gambar siap kirim (${state.pendingAttachments.length}): ${state.pendingAttachments
              .map((a) => a.label)
              .join(", ")} · /attach clear untuk batal`
          )
        )
      : null,

    // Queued prompt preview strip (when agent is busy)
    queuedCount > 0
      ? h(
          Box,
          { paddingX: 1, width: "100%" },
          h(
            Text,
            { color: palette.cyan, wrap: "truncate-end" },
            h(Text, { color: palette.cyan, bold: true }, `⏳ Antrian (${queuedCount}): `),
            `"${String(state.queuedPrompts[0] || "").replace(/\s+/g, " ").trim().slice(0, 72)}"`,
            h(Text, { color: palette.muted }, " · Esc tarik kembali")
          )
        )
      : null,

    // Persistent update guidance strip below chat (when newer npm version is available)
    state.updateInfo?.latestVersion
      ? h(
          Box,
          { paddingX: 1, width: "100%" },
          h(
            Text,
            { color: palette.goldBright, wrap: "truncate-end" },
            h(Text, { color: palette.goldBright, bold: true }, `↑ Update v${state.updateInfo.latestVersion} tersedia`),
            h(Text, { color: palette.muted }, " · Keluar (/exit) lalu jalankan: "),
            h(Text, { color: palette.cyan, bold: true }, "acode update"),
            h(
              Text,
              { color: palette.subtle || palette.muted },
              ` (atau ${state.updateInfo.command || "npm i -g agentikcode@latest"})`
            )
          )
        )
      : null,

    // Main prompt box
    h(
      Box,
      {
        flexDirection: "column",
        borderStyle: "round",
        borderColor: state.busy ? palette.amber : isFocused ? palette.borderActive : palette.border,
        backgroundColor: palette.surface,
        borderBackgroundColor: palette.surface,
        paddingX: 1,
        width: "100%",
      },
      state.input.length === 0 && isFocused
        ? h(
            Text,
            { color: palette.subtle || palette.muted },
            h(Text, { color: palette.goldBright, bold: true }, "❯ "),
            h(Text, { inverse: true }, " "),
            state.busy
              ? "Ketik prompt untuk antrian berikutnya (Esc tarik antrian)..."
              : "Ketik tugas coding, /perintah, atau @file · Shift+Enter / Ctrl+J baris baru"
          )
        : renderInputWithCursor(state.input, state.cursor, palette, isFocused)
    ),

    // Status / Toast footer
    h(
      Box,
      { flexDirection: "row", paddingX: 1, width: "100%" },
      state.busy
        ? [
            h(
              Box,
              { key: "busy-left", flexShrink: 1, marginRight: 1 },
              h(
                Text,
                { wrap: "truncate-end" },
                h(Text, { color: isCompacting ? palette.goldBright : palette.amber, bold: true }, `${spinner} `),
                isCompacting ? h(Text, { color: palette.cyan }, `${wave} `) : null,
                isCompacting
                  ? h(Text, { color: palette.goldBright, bold: true }, `${statusText} · `)
                  : null,
                h(Text, { color: palette.cyan, bold: true }, activeModel),
                h(Text, { color: palette.muted }, " · "),
                h(Text, { color: palette.goldBright, bold: true }, `⏱ ${elapsedLabel}`)
              )
            ),
            h(Spacer, { key: "busy-spacer" }),
            h(
              Box,
              { key: "busy-right", flexShrink: 0 },
              h(
                Text,
                { wrap: "truncate-end" },
                queuedCount > 0
                  ? h(Text, { color: palette.cyan, bold: true }, `Antrian: ${queuedCount} · `)
                  : null,
                h(Text, { color: palette.subtle || palette.muted }, "Ctrl+C batal")
              )
            ),
          ]
        : [
            state.toast
              ? h(Text, { key: "idle-left", color: palette.goldBright, wrap: "truncate-end" }, `ℹ ${state.toast}`)
              : h(
                  Text,
                  { key: "idle-left", color: palette.subtle || palette.muted, wrap: "truncate-end" },
                  state.mouseMode
                    ? "Enter kirim · Mouse Scroll/Slider ON · Shift+Drag pilih · /mouse matikan"
                    : "Enter kirim · Shift+Enter baris baru · Scroll: PgUp·PgDn / Shift+↑↓ · /mouse · /help"
                ),
            h(Spacer, { key: "idle-spacer" }),
            queuedCount > 0
              ? h(Text, { key: "idle-queue", color: palette.cyan, bold: true }, `Antrian: ${queuedCount}`)
              : null,
          ]
    )
  );
}

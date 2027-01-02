import React from "react";
import { Box, Spacer, Text } from "ink";
import {
  formatElapsed,
  getFileSuggestions,
  getSlashSuggestions,
  getThinkingAnimation,
  MAX_SLASH_SUGGESTIONS,
} from "../constants.js";

// Unified with App.js BUSY_SPINNER_INTERVAL_MS (1 FPS) — Ink re-rasterizes the full screen on any child setState,
// so InputBar must NOT run its own setInterval timer.
export const BUSY_FOOTER_ANIM_INTERVAL_MS = 1000;

const h = React.createElement;

function hexToRgb(hex) {
  const m = /^#?([0-9a-f]{6})$/i.exec(String(hex || "").trim());
  if (!m) return null;
  const n = parseInt(m[1], 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function ansiFg(hex) {
  const rgb = hexToRgb(hex);
  return rgb ? `\x1b[38;2;${rgb[0]};${rgb[1]};${rgb[2]}m` : "";
}

function ansiBg(hex) {
  const rgb = hexToRgb(hex);
  return rgb ? `\x1b[48;2;${rgb[0]};${rgb[1]};${rgb[2]}m` : "";
}

function lerpRgb(a, b, t) {
  const clamped = Math.max(0, Math.min(1, t));
  return [
    Math.round(a[0] + (b[0] - a[0]) * clamped),
    Math.round(a[1] + (b[1] - a[1]) * clamped),
    Math.round(a[2] + (b[2] - a[2]) * clamped),
  ];
}

function ansiRgbFg(rgb) {
  return `\x1b[38;2;${rgb[0]};${rgb[1]};${rgb[2]}m`;
}

/**
 * Render a gentle, eye-friendly cosine-eased light shimmer sweeping smoothly across text.
 */
export function renderShimmerText(text, frame, baseHex, highlightHex) {
  const str = String(text || "");
  if (!str) return "";
  const base = hexToRgb(baseHex) || [56, 189, 248];
  const hi = hexToRgb(highlightHex) || [253, 230, 138];
  const span = str.length + 10;
  const center = ((Math.max(0, Number(frame) || 0) * 0.7) % span) - 5;
  const radius = 3.8;
  let out = "";
  for (let i = 0; i < str.length; i++) {
    const dist = Math.abs(i - center);
    const intensity = dist < radius ? 0.5 * (1 + Math.cos((Math.PI * dist) / radius)) : 0;
    out += `${ansiRgbFg(lerpRgb(base, hi, intensity))}${str[i]}`;
  }
  return out;
}

export const FOOTER_CHEVRON_WIDTH = 5;

/**
 * Compute Chevron Flow / Warp 5-cell animation for the busy footer.
 * Frames cycle: ››··· -> ·››·· -> ··››· -> ···›› -> ›···›
 */
export function getFooterChevronFlow(frame = 0) {
  const idx = Math.max(0, Math.floor(Number(frame) || 0));
  const width = FOOTER_CHEVRON_WIDTH;
  const tail = idx % width;
  const head = (idx + 1) % width;
  const glow = (tail + width - 1) % width;
  const cells = [];
  let plain = "";
  for (let i = 0; i < width; i++) {
    if (i === head) {
      cells.push({ char: "›", role: "head" });
      plain += "›";
    } else if (i === tail) {
      cells.push({ char: "›", role: "tail" });
      plain += "›";
    } else if (i === glow) {
      cells.push({ char: "·", role: "glow" });
      plain += "·";
    } else {
      cells.push({ char: "·", role: "rest" });
      plain += "·";
    }
  }
  return { plain, cells, head, tail };
}

function renderFooterChevronAnsi(cells, palette, isCompacting = false) {
  const headRgb = isCompacting
    ? hexToRgb(palette?.cyan) || [56, 189, 248]
    : hexToRgb(palette?.goldBright) || [253, 230, 138];
  const tailRgb = isCompacting
    ? hexToRgb(palette?.goldBright) || [253, 230, 138]
    : hexToRgb(palette?.cyan) || [56, 189, 248];
  const glowRgb = isCompacting
    ? hexToRgb(palette?.amber) || [245, 197, 107]
    : hexToRgb(palette?.indigo) || [99, 102, 241];
  const restRgb = hexToRgb(palette?.subtle || palette?.muted) || [116, 132, 156];
  const bold = "\x1b[1m";
  const normalWeight = "\x1b[22m";
  let out = "";
  for (const cell of cells) {
    if (cell.role === "head") {
      out += `${bold}${ansiRgbFg(headRgb)}${cell.char}${normalWeight}`;
    } else if (cell.role === "tail") {
      out += `${bold}${ansiRgbFg(tailRgb)}${cell.char}${normalWeight}`;
    } else if (cell.role === "glow") {
      out += `${ansiRgbFg(glowRgb)}${cell.char}`;
    } else {
      out += `${ansiRgbFg(restRgb)}${cell.char}`;
    }
  }
  return out;
}

/**
 * Build a zero-Yoga, zero-React 1-line direct ANSI overlay for the busy footer row.
 * Uses synchronized output + 5-cell Chevron Flow / Warp + gentle RGB shimmer at ~12 FPS (~0% CPU).
 */
export function formatBusyFooterAnsiLine(state, palette, cols, row) {
  const width = Math.max(20, Math.floor(Number(cols) || 80));
  const targetRow = Math.max(1, Math.floor(Number(row) || 24));
  const baseFrame = Math.max(0, Math.floor(Number(state?.spinnerFrame) || 0));
  const { plain: chevronPlain, cells: chevronCells } = getFooterChevronFlow(baseFrame);
  const statusText = String(state?.statusText || "").trim();
  const isCompacting = /meringkas|compact/i.test(statusText);
  const elapsedSec =
    state?.busy && state?.busyStartedAt
      ? Math.max(0, Math.floor((Date.now() - state.busyStartedAt) / 1000))
      : 0;
  const elapsedLabel = formatElapsed(elapsedSec);
  const queuedCount = Array.isArray(state?.queuedPrompts) ? state.queuedPrompts.length : 0;
  const timeline = Array.isArray(state?.timeline) ? state.timeline : [];
  const lastEntry = timeline[timeline.length - 1];
  const activeModel =
    (lastEntry?.kind === "assistant" && lastEntry.model) ||
    state?.config?.model ||
    "gemini-4-hydrogen";

  const rightPlain = queuedCount > 0 ? `Antrian: ${queuedCount} · Ctrl+C batal` : "Ctrl+C batal";
  const maxLeftLen = Math.max(12, width - 3 - rightPlain.length);
  const compactPrefix = isCompacting ? `${statusText} · ` : "";
  const leftPlainFull = `${chevronPlain}  ${compactPrefix}${activeModel} · ⏱ ${elapsedLabel}`;
  const truncated = leftPlainFull.length > maxLeftLen;
  const bg = ansiBg(palette?.bg);
  const bold = "\x1b[1m";
  const normalWeight = "\x1b[22m";

  let leftStyled;
  let leftLen;
  if (truncated) {
    const clipped = `${leftPlainFull.slice(0, Math.max(1, maxLeftLen - 1))}…`;
    leftStyled = `${bold}${ansiFg(isCompacting ? palette?.goldBright : palette?.cyan)}${clipped}${normalWeight}`;
    leftLen = clipped.length;
  } else {
    const chevronStyled = renderFooterChevronAnsi(chevronCells, palette, isCompacting);
    const shimmerModel = renderShimmerText(activeModel, baseFrame, palette?.cyan || "#38BDF8", palette?.goldBright || "#FDE68A");
    const shimmerCompact = isCompacting
      ? `${bold}${renderShimmerText(statusText, baseFrame, palette?.amber || "#F5C56B", palette?.goldBright || "#FDE68A")}${ansiFg(palette?.muted)} · ${normalWeight}`
      : "";
    leftStyled =
      `${chevronStyled}  ` +
      shimmerCompact +
      `${bold}${shimmerModel}${normalWeight}` +
      `${ansiFg(palette?.muted)} · ` +
      `${bold}${ansiFg(palette?.goldBright)}⏱ ${elapsedLabel}${normalWeight}`;
    leftLen = leftPlainFull.length;
  }

  const rightStyled =
    (queuedCount > 0 ? `${bold}${ansiFg(palette?.cyan)}Antrian: ${queuedCount} · ${normalWeight}` : "") +
    `${ansiFg(palette?.subtle || palette?.muted)}Ctrl+C batal`;

  const gap = Math.max(1, width - 2 - leftLen - rightPlain.length);
  return `\x1b[?2026h\x1b7\x1b[${targetRow};1H${bg}\x1b[2K ${leftStyled}${" ".repeat(gap)}${rightStyled} \x1b[0m\x1b8\x1b[?2026l`;
}

/**
 * Build a zero-Yoga, zero-React direct ANSI overlay that smoothly animates only the 1-cell spinner glyphs
 * inside visible Timeline rows (never erases full lines, so scrollbar and Sidebar stay untouched).
 */
export function formatTimelineSpinnersAnsi(liveSpinners, spinnerFrame, palette) {
  if (!Array.isArray(liveSpinners) || liveSpinners.length === 0) return "";
  const baseFrame = Math.max(0, Math.floor(Number(spinnerFrame) || 0));
  const anim = getThinkingAnimation(baseFrame);
  const bg = ansiBg(palette?.bg);
  const breath = 0.5 * (1 - Math.cos((baseFrame * Math.PI) / 6));
  const goldRgb = hexToRgb(palette?.goldBright) || [253, 230, 138];
  const cyanRgb = hexToRgb(palette?.cyan) || [56, 189, 248];
  const amberRgb = hexToRgb(palette?.amber) || [245, 197, 107];

  let body = "";
  for (const item of liveSpinners) {
    const r = Math.floor(Number(item?.row) || 0);
    const c = Math.floor(Number(item?.col) || 0);
    if (r < 4 || c < 2) continue;
    const baseRgb = item?.tone === "amber" || item?.tone === "goldBright" ? amberRgb : cyanRgb;
    const fg = ansiRgbFg(lerpRgb(baseRgb, goldRgb, breath));
    body += `\x1b[${r};${c}H${bg}\x1b[1m${fg}${anim.spinner}\x1b[0m`;
  }
  if (!body) return "";
  return `\x1b[?2026h\x1b7${body}\x1b8\x1b[?2026l`;
}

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

function InputBarBase({ state, palette, slashItems: precomputedSlash, filePopup: precomputedFile }) {
  const isFocused = !state.modal && !state.pendingConfirm;
  const slashItems = precomputedSlash ?? (isFocused ? getSlashSuggestions(state.input).slice(0, MAX_SLASH_SUGGESTIONS) : []);
  const filePopup = precomputedFile ?? (isFocused && slashItems.length === 0 ? getFileSuggestions(state) : { items: [] });

  const baseFrame = Math.max(0, Math.floor(Number(state.spinnerFrame) || 0));
  const { cells: chevronCells } = getFooterChevronFlow(baseFrame);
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
            `"${String(state.queuedPrompts[0] || "").replace(/\s+/g, " ").trim().slice(0, 52)}"`,
            h(Text, { color: palette.muted }, " · Alt+Enter paksa sekarang · Esc tarik kembali")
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
                ...chevronCells.map((cell, idx) => {
                  const color =
                    cell.role === "head"
                      ? isCompacting
                        ? palette.cyan
                        : palette.goldBright
                      : cell.role === "tail"
                        ? isCompacting
                          ? palette.goldBright
                          : palette.cyan
                        : cell.role === "glow"
                          ? isCompacting
                            ? palette.amber
                            : palette.indigo
                          : palette.subtle || palette.muted;
                  return h(
                    Text,
                    { key: `chev-${idx}`, color, bold: cell.role === "head" || cell.role === "tail" },
                    cell.char
                  );
                }),
                h(Text, null, "  "),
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

export const InputBar = React.memo(
  InputBarBase,
  (prev, next) =>
    prev.renderKey !== undefined &&
    prev.renderKey === next.renderKey &&
    prev.palette === next.palette
);


import React from "react";
import { Box, Text } from "ink";
import { CREST_BOT, CREST_TOP, getThinkingAnimation, SPINNER_FRAMES } from "../constants.js";
import { renderMarkdownLines, wrapPlainText } from "../text.js";

const h = React.createElement;

function buildDiffLines(entry, showFullDiff, width) {
  const lines = [];
  const args = entry.args || {};
  if (entry.name === "edit_file" && (args.target !== undefined || args.replacement !== undefined)) {
    const oldLines = String(args.target || "").split(/\r?\n/);
    const newLines = String(args.replacement || "").split(/\r?\n/);
    const limit = showFullDiff ? Infinity : 6;
    const oldShown = oldLines.slice(0, limit);
    const newShown = newLines.slice(0, limit);

    for (const l of oldShown) {
      for (const w of wrapPlainText(`- ${l}`, Math.max(20, width - 2))) {
        lines.push({ text: `  ${w}`, tone: "rose" });
      }
    }
    if (oldLines.length > oldShown.length) {
      lines.push({
        text: `  … (${oldLines.length - oldShown.length} baris lama lainnya — tekan [D] untuk diff penuh)`,
        tone: "muted",
        dimColor: true,
      });
    }
    for (const l of newShown) {
      for (const w of wrapPlainText(`+ ${l}`, Math.max(20, width - 2))) {
        lines.push({ text: `  ${w}`, tone: "emerald" });
      }
    }
    if (newLines.length > newShown.length) {
      lines.push({
        text: `  … (${newLines.length - newShown.length} baris baru lainnya — tekan [D] untuk diff penuh)`,
        tone: "muted",
        dimColor: true,
      });
    }
  } else if (entry.name === "write_file" && args.content !== undefined) {
    const contentLines = String(args.content || "").split(/\r?\n/);
    const limit = showFullDiff ? Infinity : 8;
    const shown = contentLines.slice(0, limit);
    for (const l of shown) {
      for (const w of wrapPlainText(`+ ${l}`, Math.max(20, width - 2))) {
        lines.push({ text: `  ${w}`, tone: "emerald" });
      }
    }
    if (contentLines.length > shown.length) {
      lines.push({
        text: `  … (${contentLines.length - shown.length} baris lainnya — tekan [D] untuk diff penuh)`,
        tone: "muted",
        dimColor: true,
      });
    }
  }
  return lines;
}

const entryLinesCache = new WeakMap();

function getEntryCacheKey(entry, ctx) {
  if (entry.kind === "user") {
    const att = Array.isArray(entry.attached) ? entry.attached.length : 0;
    return `u|${ctx.width}|${String(entry.text || "").length}|${att}`;
  }
  if (entry.kind === "assistant") {
    const isStreaming = Boolean(entry.streaming || (ctx.busy && ctx.isLast));
    const isThinkingActive = Boolean(isStreaming && !entry.text);
    const tLen = entry.text ? entry.text.length : 0;
    const rLen = entry.reasoning ? entry.reasoning.length : 0;
    const hasTel = entry.telemetry ? 1 : 0;
    const animKey = isThinkingActive ? `${ctx.spinnerFrame}|${ctx.elapsedSec}|${ctx.statusText}` : "";
    return `a|${ctx.width}|${ctx.verbose ? 1 : 0}|${ctx.showThinking ? 1 : 0}|${ctx.collapsed ? 1 : 0}|${isStreaming ? 1 : 0}|${tLen}|${rLen}|${hasTel}|${animKey}`;
  }
  if (entry.kind === "tool") {
    const showFullDiff =
      Boolean(entry.showFullDiff) || (ctx.pendingId && entry.id === ctx.pendingId && ctx.pendingFullDiff);
    const spinKey = entry.status === "running" ? ctx.spinner : "";
    const pLen = entry.preview ? entry.preview.length : 0;
    const fpLen = entry.fullPreview ? entry.fullPreview.length : 0;
    return `t|${ctx.width}|${ctx.verbose ? 1 : 0}|${ctx.collapsed ? 1 : 0}|${entry.status || ""}|${entry.durationMs ?? ""}|${showFullDiff ? 1 : 0}|${spinKey}|${pLen}|${fpLen}`;
  }
  if (entry.kind === "system") {
    return `s|${ctx.width}|${entry.level || ""}|${String(entry.text || "").length}`;
  }
  return null;
}

/**
 * Convert state.timeline into flat renderable lines + entryLineOffsets map
 * for exact viewport slicing and Trajectory Inspector jumping.
 */
export function buildTimelineLines(state, contentWidth) {
  const width = Math.max(30, contentWidth);
  const lines = [];
  const entryLineOffsets = new Map();
  const timeline = Array.isArray(state.timeline) ? state.timeline : [];
  const showThinking = state.config?.showThinking !== false;
  const verbose = Boolean(state.config?.verbose);
  const collapsed = Boolean(state.collapsedBlocks);
  const pendingId = state.pendingConfirm?.toolId;
  const pendingFullDiff = Boolean(state.pendingConfirm?.showFullDiff);
  const spinnerFrame = state.spinnerFrame || 0;
  const anim = getThinkingAnimation(spinnerFrame);
  const spinner = SPINNER_FRAMES[spinnerFrame % SPINNER_FRAMES.length];
  const busy = Boolean(state.busy);
  const elapsedSec = busy && state.busyStartedAt
    ? Math.max(0, Math.floor((Date.now() - state.busyStartedAt) / 1000))
    : 0;
  const statusText = state.statusText || "Sedang berpikir...";

  for (let i = 0; i < timeline.length; i++) {
    const entry = timeline[i];
    if (!entry) continue;
    entryLineOffsets.set(i, lines.length);

    const cacheKey = getEntryCacheKey(entry, {
      width,
      verbose,
      showThinking,
      collapsed,
      pendingId,
      pendingFullDiff,
      spinner,
      spinnerFrame,
      elapsedSec,
      statusText,
      busy,
      isLast: i === timeline.length - 1,
    });
    if (cacheKey) {
      const cached = entryLinesCache.get(entry);
      if (cached && cached.key === cacheKey) {
        for (let c = 0; c < cached.lines.length; c++) lines.push(cached.lines[c]);
        continue;
      }
    }
    const entryStart = lines.length;

    if (entry.kind === "user") {
      let firstUserLine = true;
      for (const rawLine of String(entry.text || "").split(/\r?\n/)) {
        for (const w of wrapPlainText(rawLine, width - 2)) {
          if (firstUserLine) {
            lines.push({ prefix: "❯ ", prefixTone: "goldBright", text: w, tone: "text" });
            firstUserLine = false;
          } else {
            lines.push({ text: `  ${w}`, tone: "text" });
          }
        }
      }
      if (Array.isArray(entry.attached) && entry.attached.length > 0) {
        if (firstUserLine) {
          lines.push({
            prefix: "❯ ",
            prefixTone: "goldBright",
            text: `📎 ${entry.attached.join(", ")}`,
            tone: "cyan",
          });
        } else {
          lines.push({ text: `  📎 ${entry.attached.join(", ")}`, tone: "cyan" });
        }
      }
      lines.push({ text: "", tone: "text" });
    } else if (entry.kind === "assistant") {
      const modelLabel = entry.model || state.config?.model || "assistant";
      if (verbose && entry.telemetry) {
        const t = entry.telemetry;
        const parts = [];
        if (t.step !== undefined) parts.push(`step ${t.step}`);
        parts.push(t.model || modelLabel);
        if (typeof t.durationMs === "number") parts.push(`${t.durationMs} ms`);
        if (t.usage?.total_tokens) parts.push(`${t.usage.total_tokens} tok`);
        lines.push({
          text: `  [${parts.join(" · ")}]`,
          tone: "muted",
          dimColor: true,
        });
      }

      const isStreaming = Boolean(entry.streaming || (busy && i === timeline.length - 1));
      const isThinkingActive = Boolean(isStreaming && !entry.text);

      if (entry.reasoning && showThinking) {
        const rLines = String(entry.reasoning).split(/\r?\n/);
        if (collapsed) {
          if (isThinkingActive) {
            lines.push({
              prefix: `  ${anim.spinner} `,
              prefixTone: "cyan",
              text: `${anim.pulse} THINKING  ${anim.wave}  (${rLines.length} baris · ${elapsedSec}s · /collapse untuk buka)`,
              tone: "indigo",
              bold: true,
            });
          } else {
            lines.push({
              text: `  ▸ THINKING (${rLines.length} baris diringkas · /collapse untuk buka)`,
              tone: "indigo",
              dimColor: true,
            });
          }
        } else {
          if (isThinkingActive) {
            lines.push({
              prefix: `  ${anim.spinner} `,
              prefixTone: "cyan",
              text: `${anim.pulse} THINKING  ${anim.wave}  (${elapsedSec}s)`,
              tone: "indigo",
              bold: true,
            });
          } else {
            lines.push({ text: "  ◈ THINKING", tone: "indigo", bold: true });
          }
          const wrappedReasoning = [];
          for (const rl of rLines) {
            for (const w of wrapPlainText(rl, width - 5)) {
              wrappedReasoning.push(w);
            }
          }
          for (let rIdx = 0; rIdx < wrappedReasoning.length; rIdx++) {
            const suffix = isThinkingActive && rIdx === wrappedReasoning.length - 1 ? anim.cursor : "";
            lines.push({ text: `  │ ${wrappedReasoning[rIdx]}${suffix}`, tone: "muted", dimColor: true });
          }
        }
      } else if (isThinkingActive) {
        lines.push({
          prefix: `  ${anim.spinner} `,
          prefixTone: "cyan",
          text: `${anim.pulse} THINKING  ${anim.wave}  ${statusText} (${elapsedSec}s)`,
          tone: "indigo",
          bold: true,
        });
      }

      if (entry.text) {
        const mdLines = renderMarkdownLines(entry.text, width - 2, { streaming: isStreaming });
        for (let m = 0; m < mdLines.length; m++) {
          const ml = mdLines[m];
          if (m === 0) {
            lines.push({ prefix: "● ", prefixTone: "cyan", text: ml, rawAnsi: true });
          } else {
            lines.push({ text: `  ${ml}`, rawAnsi: true });
          }
        }
      }
      lines.push({ text: "", tone: "text" });
    } else if (entry.kind === "tool") {
      let icon = "✗";
      let tone = "rose";
      if (entry.status === "ok") {
        icon = "✓";
        tone = "emerald";
      } else if (entry.status === "running") {
        icon = spinner;
        tone = "amber";
      } else if (entry.status === "confirm") {
        icon = "?";
        tone = "goldBright";
      } else if (entry.status === "declined" || entry.status === "aborted") {
        icon = "⊘";
        tone = "muted";
      }

      const dur = typeof entry.durationMs === "number" ? ` (${entry.durationMs} ms)` : "";
      const label = String(entry.summary || entry.name || "tool").replace(/\s+/g, " ").trim();
      const isCompleted = entry.status === "ok" || entry.status === "declined" || entry.status === "aborted";

      if (collapsed && isCompleted) {
        for (const w of wrapPlainText(`${icon} ${label}${dur} · ringkas`, width)) {
          lines.push({
            text: w,
            tone,
            dimColor: true,
          });
        }
      } else {
        for (const w of wrapPlainText(`${icon} ${label}${dur}`, width)) {
          lines.push({ text: w, tone, bold: true });
        }

        const showFullDiff =
          Boolean(entry.showFullDiff) || (pendingId && entry.id === pendingId && pendingFullDiff);
        if (entry.status === "confirm" || showFullDiff) {
          const diffLines = buildDiffLines(entry, showFullDiff, width);
          lines.push(...diffLines);
        }

        if (verbose && entry.args) {
          const argStr = JSON.stringify(entry.args);
          for (const w of wrapPlainText(`args: ${argStr}`, width - 4)) {
            lines.push({ text: `  ${w}`, tone: "muted", dimColor: true });
          }
        }

        const output = verbose ? entry.fullPreview || entry.preview : entry.preview;
        if (output && entry.status !== "confirm") {
          for (const ol of String(output).split(/\r?\n/).slice(0, verbose ? 30 : 5)) {
            for (const w of wrapPlainText(ol, width - 4)) {
              lines.push({ text: `  │ ${w}`, tone: "muted", dimColor: true });
            }
          }
        }
        lines.push({ text: "", tone: "text" });
      }
    } else if (entry.kind === "system") {
      const tone =
        entry.level === "error"
          ? "rose"
          : entry.level === "warn"
            ? "amber"
            : entry.level === "success"
              ? "emerald"
              : "muted";
      for (const sl of String(entry.text || "").split(/\r?\n/)) {
        for (const w of wrapPlainText(sl, width - 2)) {
          lines.push({ text: `• ${w}`, tone });
        }
      }
      lines.push({ text: "", tone: "text" });
    }

    if (cacheKey) {
      entryLinesCache.set(entry, { key: cacheKey, lines: lines.slice(entryStart) });
    }
  }

  const hasRunningTool = timeline.some((e) => e && e.kind === "tool" && e.status === "running");
  const lastEntry = timeline[timeline.length - 1];
  const lastIsActiveAssistant = lastEntry?.kind === "assistant" && Boolean(lastEntry.streaming || busy);
  if (busy && !state.pendingConfirm && !hasRunningTool && !lastIsActiveAssistant) {
    const indicatorText = `${anim.pulse} THINKING  ${anim.wave}  ${statusText} (${elapsedSec}s)`;
    const wrapped = wrapPlainText(indicatorText, Math.max(20, width - 4));
    for (let wi = 0; wi < wrapped.length; wi++) {
      if (wi === 0) {
        lines.push({
          prefix: `  ${anim.spinner} `,
          prefixTone: "cyan",
          text: wrapped[wi],
          tone: "indigo",
          bold: true,
        });
      } else {
        lines.push({ text: `    ${wrapped[wi]}`, tone: "indigo", bold: true });
      }
    }
    lines.push({ text: "", tone: "text" });
  }

  return { lines, entryLineOffsets };
}

function WelcomeScreen({ state, palette }) {
  return h(
    Box,
    {
      flexDirection: "column",
      flexGrow: 1,
      justifyContent: "center",
      alignItems: "center",
      paddingX: 2,
    },
    h(Text, { color: palette.goldBright, bold: true }, CREST_TOP),
    h(Text, { color: palette.gold, bold: true }, CREST_BOT),
    h(Text, { color: palette.muted, marginTop: 1 }, "Autonomous AI Coding Agent CLI · Agentik.my.id"),
    h(
      Box,
      {
        flexDirection: "column",
        borderStyle: "round",
        borderColor: palette.border,
        paddingX: 2,
        paddingY: 1,
        marginTop: 1,
      },
      h(
        Text,
        { color: palette.text },
        h(Text, { color: palette.cyan, bold: true }, "Ctrl+P "),
        "Pilih Model   ·   ",
        h(Text, { color: palette.cyan, bold: true }, "Ctrl+O "),
        "Pindah Workspace   ·   ",
        h(Text, { color: palette.cyan, bold: true }, "Ctrl+B "),
        "Toggle Sidebar"
      ),
      h(
        Text,
        { color: palette.text },
        h(Text, { color: palette.cyan, bold: true }, "Ctrl+T "),
        "Trajectory    ·   ",
        h(Text, { color: palette.cyan, bold: true }, "Ctrl+Y "),
        "Salin Jawaban      ·   ",
        h(Text, { color: palette.cyan, bold: true }, "/help  "),
        "Daftar Perintah"
      ),
      h(
        Text,
        { color: palette.muted, marginTop: 1 },
        "Tips: ketik @namafile untuk lampirkan file · Shift+Drag pilih teks · Shift+Enter / Ctrl+J baris baru"
      )
    )
  );
}

export function Timeline({ state, palette, contentWidth, viewportHeight, onLayout }) {
  const isEmpty = !Array.isArray(state.timeline) || state.timeline.length === 0;
  // Reserve 2 cols for paddingX=1 and 2 cols for the optional scrollbar gutter (width=1 + marginLeft=1)
  const textWidth = Math.max(20, contentWidth - 4);
  const { lines, entryLineOffsets } = isEmpty
    ? { lines: [], entryLineOffsets: new Map() }
    : buildTimelineLines(state, textWidth);

  const effectiveHeight = Math.max(4, viewportHeight);
  const maxScroll = Math.max(0, lines.length - effectiveHeight);
  const clampedOffset = Math.min(Math.max(0, state.scrollOffset || 0), maxScroll);

  if (typeof onLayout === "function") {
    onLayout({ entryLineOffsets, totalContentLines: lines.length, viewportHeight: effectiveHeight, maxScroll });
  }

  if (isEmpty) {
    return h(WelcomeScreen, { state, palette });
  }

  const showUnreadBanner = Boolean(state.hasUnreadBelow && (state.scrollOffset || 0) > 0);
  const showScrollBanner = showUnreadBanner || clampedOffset > 0;
  const displayHeight = showScrollBanner ? Math.max(3, effectiveHeight - 1) : effectiveHeight;
  const endIdx = Math.max(0, lines.length - clampedOffset);
  const startIdx = Math.max(0, endIdx - displayHeight);
  const visible = lines.slice(startIdx, endIdx);

  // Vertical scrollbar thumb calculation when content overflows viewport
  let scrollbarChars = null;
  if (maxScroll > 0 && visible.length > 0) {
    const trackLen = visible.length;
    const thumbSize = Math.max(1, Math.round((displayHeight / lines.length) * trackLen));
    const scrollRatio = (maxScroll - clampedOffset) / maxScroll; // 0 = top, 1 = bottom
    const thumbStart = Math.round(scrollRatio * Math.max(0, trackLen - thumbSize));
    scrollbarChars = Array.from({ length: trackLen }, (_, i) =>
      i >= thumbStart && i < thumbStart + thumbSize ? "┃" : "│"
    );
  }

  const scrollPct = maxScroll > 0 ? Math.round(((maxScroll - clampedOffset) / maxScroll) * 100) : 100;

  return h(
    Box,
    {
      flexDirection: "column",
      flexGrow: 1,
      paddingX: 1,
    },
    h(
      Box,
      { flexDirection: "row", flexGrow: 1 },
      h(
        Box,
        { flexDirection: "column", flexGrow: 1 },
        ...visible.map((line, idx) => {
          if (line.prefix) {
            return h(
              Text,
              { key: `ln-${startIdx + idx}` },
              h(Text, { color: palette[line.prefixTone] ?? palette.text, bold: true }, line.prefix),
              line.rawAnsi
                ? line.text
                : h(
                    Text,
                    {
                      color: palette[line.tone] ?? palette.text,
                      bold: Boolean(line.bold),
                      dimColor: Boolean(line.dimColor),
                    },
                    line.text || ""
                  )
            );
          }
          return line.rawAnsi
            ? h(Text, { key: `ln-${startIdx + idx}` }, line.text)
            : h(
                Text,
                {
                  key: `ln-${startIdx + idx}`,
                  color: palette[line.tone] ?? palette.text,
                  bold: Boolean(line.bold),
                  dimColor: Boolean(line.dimColor),
                },
                line.text || " "
              );
        })
      ),
      scrollbarChars
        ? h(
            Box,
            { flexDirection: "column", width: 1, marginLeft: 1, flexShrink: 0 },
            ...scrollbarChars.map((ch, idx) =>
              h(
                Text,
                {
                  key: `sb-${idx}`,
                  color: ch === "┃" ? palette.indigo : palette.border,
                  dimColor: ch !== "┃",
                },
                ch
              )
            )
          )
        : null
    ),
    showScrollBanner
      ? h(
          Box,
          { justifyContent: "center" },
          state.hasUnreadBelow
            ? h(
                Text,
                { color: palette.goldBright, bold: true },
                "↓ Ada pesan baru · tekan End / Ctrl+↓"
              )
            : h(
                Text,
                { color: palette.muted, dimColor: true },
                `↕ Scroll ${scrollPct}% · Mouse / PgUp·PgDn / Shift+↑↓ · End/Ctrl+↓ ke bawah`
              )
        )
      : null
  );
}

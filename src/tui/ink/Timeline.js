import React from "react";
import { Box, Text } from "ink";
import {
  CREST_BOT,
  CREST_TOP,
  extractLatestThoughtLine,
  extractStreamingToolPreview,
  getThinkingAnimation,
  getThinkingPhaseInfo,
  SPINNER_FRAMES,
} from "../constants.js";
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

function formatVerboseArgs(args) {
  if (!args || typeof args !== "object") return String(args ?? "");
  const summaryObj = {};
  for (const [k, v] of Object.entries(args)) {
    if (typeof v === "string" && (v.length > 120 || v.includes("\n"))) {
      const lineCount = v.split(/\r?\n/).length;
      summaryObj[k] = lineCount > 1 ? `<${lineCount} baris, ${v.length} ch>` : `${v.slice(0, 117)}…`;
    } else {
      summaryObj[k] = v;
    }
  }
  const raw = JSON.stringify(summaryObj);
  return raw.length > 280 ? `${raw.slice(0, 277)}…` : raw;
}

const entryLinesCache = new WeakMap();

function getEntryCacheKey(entry, ctx) {
  if (entry.kind === "user") {
    const att = Array.isArray(entry.attached) ? entry.attached.length : 0;
    return `u|${ctx.width}|${String(entry.text || "").length}|${att}`;
  }
  if (entry.kind === "assistant") {
    const isStreaming = Boolean(entry.streaming || (ctx.busy && ctx.isLast));
    const isThinkingActive = Boolean(isStreaming && !entry.text && !(ctx.isLast && ctx.hasStreamingTools));
    const tLen = entry.text ? entry.text.length : 0;
    const rLen = entry.reasoning ? entry.reasoning.length : 0;
    const hasTel = entry.telemetry ? 1 : 0;
    const animKey = isStreaming ? `${ctx.spinnerFrame}|${ctx.elapsedSec}|${ctx.statusText}` : "";
    return `a|${ctx.width}|${ctx.verbose ? 1 : 0}|${ctx.showThinking ? 1 : 0}|${ctx.collapsed ? 1 : 0}|${isStreaming ? 1 : 0}|${isThinkingActive ? 1 : 0}|${tLen}|${rLen}|${hasTel}|${animKey}`;
  }
  if (entry.kind === "tool") {
    const showFullDiff =
      Boolean(entry.showFullDiff) || (ctx.pendingId && entry.id === ctx.pendingId && ctx.pendingFullDiff);
    const runSec = entry.status === "running" && entry.startedAt
      ? Math.max(0, Math.floor((ctx.now - entry.startedAt) / 1000))
      : "";
    const liveLen = entry.liveOutput ? entry.liveOutput.length : 0;
    const spinKey = entry.status === "running" ? `run|${ctx.spinnerFrame}|${runSec}|${liveLen}` : "";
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
  const now = Date.now();
  const busy = Boolean(state.busy);
  const streamingTools = Array.isArray(state.streamingTools) ? state.streamingTools : [];
  const hasStreamingTools = Boolean(busy && !state.pendingConfirm && streamingTools.length > 0);
  const elapsedSec = busy && state.busyStartedAt
    ? Math.max(0, Math.floor((now - state.busyStartedAt) / 1000))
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
      hasStreamingTools,
      now,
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
      const isStreaming = Boolean(entry.streaming || (busy && i === timeline.length - 1));
      const isThinkingActive = Boolean(isStreaming && !entry.text && !(i === timeline.length - 1 && hasStreamingTools));

      if (verbose && entry.telemetry) {
        const t = entry.telemetry;
        const parts = [];
        if (t.step !== undefined) parts.push(`step ${t.step}`);
        parts.push(t.model || modelLabel);
        if (typeof t.durationMs === "number") parts.push(`${t.durationMs} ms`);
        if (t.usage?.total_tokens) parts.push(`${t.usage.total_tokens} tok`);
        lines.push({
          prefix: "  ✓ ",
          prefixTone: "emerald",
          text: `[${parts.join(" · ")}]`,
          tone: "muted",
          dimColor: true,
        });
      } else if (verbose && isStreaming) {
        const stepSec = entry.startedAt
          ? Math.max(0, Math.floor((now - entry.startedAt) / 1000))
          : elapsedSec;
        const parts = [];
        if (entry.step !== undefined) parts.push(`step ${entry.step}`);
        parts.push(modelLabel);
        parts.push(`${stepSec}s`);
        const charCount = (entry.text?.length || 0) + (entry.reasoning?.length || 0);
        if (charCount > 0) parts.push(`${charCount} ch`);
        lines.push({
          prefix: isThinkingActive ? "  · " : `  ${anim.spinner} `,
          prefixTone: isThinkingActive ? "muted" : "cyan",
          text: `[${parts.join(" · ")}]`,
          tone: "muted",
          dimColor: true,
        });
      }

      if (entry.reasoning && showThinking) {
        const rLines = String(entry.reasoning).split(/\r?\n/);
        if (collapsed) {
          if (isThinkingActive) {
            lines.push({
              prefix: `  ${anim.spinner} `,
              prefixTone: "cyan",
              text: `THINKING (${rLines.length} baris · ${elapsedSec}s · /collapse untuk buka)`,
              tone: "indigo",
              bold: true,
            });
            const latestThought = extractLatestThoughtLine(entry.reasoning, Math.max(20, width - 8));
            if (latestThought) {
              lines.push({
                text: `  │ ⋯ ${latestThought}${anim.cursor}`,
                tone: "muted",
                dimColor: true,
              });
            }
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
              text: `THINKING (${elapsedSec}s)`,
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
          text: `THINKING · ${statusText} (${elapsedSec}s)`,
          tone: "indigo",
          bold: true,
        });
        const phaseInfo = getThinkingPhaseInfo(timeline, { elapsedSec, spinnerFrame, statusText });
        if (phaseInfo.phase) {
          const phaseLines = wrapPlainText(phaseInfo.phase, Math.max(20, width - 6));
          for (let pi = 0; pi < phaseLines.length; pi++) {
            const suffix = pi === phaseLines.length - 1 ? anim.cursor : "";
            lines.push({
              text: `  │ ${phaseLines[pi]}${suffix}`,
              tone: "muted",
              dimColor: true,
            });
          }
        }
      }

      if (entry.text) {
        const mdLines = renderMarkdownLines(entry.text, width - 2, { streaming: isStreaming });
        for (let m = 0; m < mdLines.length; m++) {
          const isLastMd = m === mdLines.length - 1;
          const ml = isStreaming && isLastMd ? `${mdLines[m]}${anim.cursor}` : mdLines[m];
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

      const runningSec =
        entry.status === "running" && entry.startedAt
          ? Math.max(0, Math.floor((now - entry.startedAt) / 1000))
          : null;
      const dur =
        typeof entry.durationMs === "number"
          ? ` (${entry.durationMs} ms)`
          : runningSec !== null
            ? ` (${runningSec}s)`
            : "";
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
          const argStr = formatVerboseArgs(entry.args);
          for (const w of wrapPlainText(`args: ${argStr}`, width - 4)) {
            lines.push({ text: `  ${w}`, tone: "muted", dimColor: true });
          }
        }

        if (entry.status === "running") {
          const liveStr = String(entry.liveOutput || "");
          if (liveStr) {
            const liveLines = liveStr.split(/\r?\n/);
            const maxLive = verbose ? 16 : 6;
            const visibleLive = liveLines.length > maxLive ? liveLines.slice(-maxLive) : liveLines;
            const hiddenLive = Math.max(0, liveLines.length - visibleLive.length);
            if (hiddenLive > 0) {
              lines.push({
                text: `  │ … (${hiddenLive} baris sebelumnya · streaming live)`,
                tone: "muted",
                dimColor: true,
              });
            }
            const wrappedLive = [];
            for (const ll of visibleLive) {
              for (const w of wrapPlainText(ll, width - 4)) {
                wrappedLive.push(w);
              }
            }
            for (let li = 0; li < wrappedLive.length; li++) {
              const suffix = li === wrappedLive.length - 1 ? anim.cursor : "";
              lines.push({ text: `  │ ${wrappedLive[li]}${suffix}`, tone: "cyan" });
            }
          } else {
            lines.push({
              text: `  │ Menjalankan ${entry.name || "tool"}...`,
              tone: "muted",
              dimColor: true,
            });
          }
        } else {
          const output = verbose ? entry.fullPreview || entry.preview : entry.preview;
          if (output && entry.status !== "confirm") {
            const allOutLines = String(output).split(/\r?\n/).slice(0, verbose ? 30 : 5);
            const wrappedOut = [];
            for (const ol of allOutLines) {
              for (const w of wrapPlainText(ol, width - 4)) {
                wrappedOut.push(w);
              }
            }
            for (let oi = 0; oi < wrappedOut.length; oi++) {
              lines.push({ text: `  │ ${wrappedOut[oi]}`, tone: "muted", dimColor: true });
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

  if (hasStreamingTools) {
    for (const stTool of streamingTools) {
      const preview = extractStreamingToolPreview(stTool.name, stTool.rawArgs, verbose ? 14 : 7);
      const stSec = stTool.startedAt
        ? Math.max(0, Math.floor((Date.now() - stTool.startedAt) / 1000))
        : elapsedSec;
      const lineMeta = preview.totalLines > 0 ? `${preview.totalLines} baris · ` : "";
      const headerText = `${preview.actionLabel} (${lineMeta}${stSec}s)`;
      const wrappedHeader = wrapPlainText(headerText, Math.max(20, width - 4));
      for (let hi = 0; hi < wrappedHeader.length; hi++) {
        if (hi === 0) {
          lines.push({
            prefix: `  ${anim.spinner} `,
            prefixTone: "cyan",
            text: wrappedHeader[hi],
            tone: "amber",
            bold: true,
          });
        } else {
          lines.push({ text: `    ${wrappedHeader[hi]}`, tone: "amber", bold: true });
        }
      }
      if (preview.hiddenAbove > 0) {
        lines.push({
          text: `  │ … (${preview.hiddenAbove} baris sebelumnya)`,
          tone: "muted",
          dimColor: true,
        });
      }
      if (preview.visibleLines.length > 0) {
        const codeTone =
          preview.linePrefix === "+ "
            ? "emerald"
            : preview.linePrefix === "- "
              ? "rose"
              : preview.linePrefix === "$ "
                ? "cyan"
                : "muted";
        const wrappedCode = [];
        for (const vl of preview.visibleLines) {
          for (const w of wrapPlainText(`${preview.linePrefix}${vl}`, Math.max(20, width - 6))) {
            wrappedCode.push(w);
          }
        }
        for (let ci = 0; ci < wrappedCode.length; ci++) {
          const suffix = ci === wrappedCode.length - 1 ? anim.cursor : "";
          lines.push({
            text: `  │ ${wrappedCode[ci]}${suffix}`,
            tone: codeTone,
            dimColor: codeTone === "muted",
          });
        }
      } else {
        lines.push({
          text: `  │ Menyiapkan argumen (${preview.charCount} karakter)${anim.cursor}`,
          tone: "muted",
          dimColor: true,
        });
      }
      lines.push({ text: "", tone: "text" });
    }
  } else if (busy && !state.pendingConfirm && !hasRunningTool && !lastIsActiveAssistant) {
    const indicatorText = `THINKING · ${statusText} (${elapsedSec}s)`;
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
    const phaseInfo = getThinkingPhaseInfo(timeline, { elapsedSec, spinnerFrame, statusText });
    if (phaseInfo.phase) {
      const phaseLines = wrapPlainText(phaseInfo.phase, Math.max(20, width - 6));
      for (let pi = 0; pi < phaseLines.length; pi++) {
        const suffix = pi === phaseLines.length - 1 ? anim.cursor : "";
        lines.push({
          text: `  │ ${phaseLines[pi]}${suffix}`,
          tone: "muted",
          dimColor: true,
        });
      }
    }
    lines.push({ text: "", tone: "text" });
  }

  return { lines, entryLineOffsets };
}

function formatRelativeSessionTime(isoStr) {
  if (!isoStr) return "";
  const ts = Date.parse(isoStr);
  if (!Number.isFinite(ts)) return "";
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 60) return "baru saja";
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin} mnt lalu`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr} jam lalu`;
  const diffDay = Math.floor(diffHr / 24);
  return `${diffDay} hari lalu`;
}

function WelcomeScreen({ state, palette }) {
  const latest = state.latestWorkspaceSession || null;
  const latestTitleRaw = latest ? String(latest.title || latest.id || "Sesi terakhir").trim() : "";
  const latestTitle = latestTitleRaw.length > 44 ? `${latestTitleRaw.slice(0, 43)}…` : latestTitleRaw;
  const latestMeta = latest
    ? [
        formatRelativeSessionTime(latest.updatedAt),
        latest.messageCount ? `${latest.messageCount} pesan` : "",
      ]
        .filter(Boolean)
        .join(" · ")
    : "";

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
    ),
    latest
      ? h(
          Box,
          {
            flexDirection: "column",
            borderStyle: "round",
            borderColor: palette.emerald || palette.cyan,
            paddingX: 2,
            marginTop: 1,
          },
          h(
            Text,
            { color: palette.text },
            h(Text, { color: palette.emerald || palette.cyan, bold: true }, "↻ Sesi terakhir: "),
            h(Text, { color: palette.goldBright, bold: true }, latestTitle),
            latestMeta ? h(Text, { color: palette.muted }, `  (${latestMeta})`) : null
          ),
          h(
            Text,
            { color: palette.muted },
            "Tekan ",
            h(Text, { color: palette.cyan, bold: true }, "Ctrl+R"),
            " untuk lanjut · ",
            h(Text, { color: palette.cyan, bold: true }, "/sessions"),
            " lihat semua · atau langsung ketik prompt baru"
          )
        )
      : null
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

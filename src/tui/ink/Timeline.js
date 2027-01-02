import React from "react";
import { Box, Text } from "ink";
import {
  CREST_BOT,
  CREST_LARGE,
  CREST_TOP,
  extractLatestThoughtLine,
  extractStreamingToolPreview,
  formatElapsed,
  formatTokens,
  getThinkingAnimation,
  getThinkingPhaseInfo,
  SPINNER_FRAMES,
} from "../constants.js";
import { charWidth, renderMarkdownLines, stripAnsi, wrapPlainText } from "../text.js";
import { sanitizeCommandOutput } from "../../tools.js";
import { getInkIcons } from "./theme.js";

const h = React.createElement;

export const DIFF_REVEAL_DURATION_MS = 420;

function measureDisplayWidth(str) {
  let w = 0;
  for (const ch of String(str || "")) {
    w += charWidth(ch);
  }
  return w;
}

function truncateDisplayWidth(str, maxW) {
  const limit = Math.max(1, Math.floor(Number(maxW) || 1));
  const text = String(str || "");
  if (measureDisplayWidth(text) <= limit) return text;
  let out = "";
  let w = 0;
  for (const ch of text) {
    const cw = charWidth(ch);
    if (w + cw > limit - 1) break;
    out += ch;
    w += cw;
  }
  return `${out.trimEnd()}…`;
}

function pushThinkingCard(lines, {
  width,
  spinner = "",
  spinnerTone = "cyan",
  icon = "",
  iconTone = "indigo",
  title = "Thinking",
  titleTone = "indigo",
  meta = "",
  rightText = "",
  rightTone = "goldBright",
  bodyLines = [],
  bodyTone = "muted",
  bodyDim = true,
  clickTarget = null,
  singleLine = false,
}) {
  const cardWidth = Math.max(24, Math.min(Math.max(24, width - 2), 82));
  const innerWidth = Math.max(16, cardWidth - 4);
  const clickProp = clickTarget ? { clickTarget } : {};

  const prefixGlyph = spinner || icon;
  const prefixW = prefixGlyph ? measureDisplayWidth(prefixGlyph) + 1 : 0;
  const rightStr = String(rightText || "").trim();
  const rightW = rightStr ? measureDisplayWidth(rightStr) : 0;
  const overhead = rightW > 0 ? 9 + rightW : 6;
  const maxLabelW = Math.max(8, cardWidth - overhead - prefixW);

  let titleStr = String(title || "Thinking");
  let metaStr = String(meta || "").trim();
  const fullLabel = metaStr ? `${titleStr} · ${metaStr}` : titleStr;
  if (measureDisplayWidth(fullLabel) > maxLabelW) {
    const titleW = measureDisplayWidth(titleStr);
    if (metaStr && titleW + 4 < maxLabelW) {
      metaStr = truncateDisplayWidth(metaStr, maxLabelW - titleW - 3);
    } else {
      titleStr = truncateDisplayWidth(fullLabel, maxLabelW);
      metaStr = "";
    }
  }
  const labelW = measureDisplayWidth(metaStr ? `${titleStr} · ${metaStr}` : titleStr);
  const fillLen = Math.max(1, cardWidth - (rightW > 0 ? 8 + rightW : 5) - prefixW - labelW);

  const topSegments = [{ text: "  ╭─ ", tone: "muted", dimColor: true }];
  if (spinner) {
    topSegments.push({ text: `${spinner} `, tone: spinnerTone, bold: true });
  } else if (icon) {
    topSegments.push({ text: `${icon} `, tone: iconTone, bold: true });
  }
  topSegments.push({ text: titleStr, tone: titleTone, bold: true });
  if (metaStr) {
    topSegments.push({ text: ` · ${metaStr}`, tone: "muted", dimColor: true });
  }
  topSegments.push({ text: ` ${"─".repeat(fillLen)}`, tone: "muted", dimColor: true });
  if (rightStr) {
    topSegments.push({ text: ` ${rightStr}`, tone: rightTone, bold: true });
    topSegments.push({ text: " ─╮", tone: "muted", dimColor: true });
  } else {
    topSegments.push({ text: "╮", tone: "muted", dimColor: true });
  }

  lines.push({
    segments: topSegments,
    ...clickProp,
    ...(spinner ? { liveSpinner: { colOffset: 5, tone: spinnerTone } } : {}),
  });

  if (singleLine) return;

  for (const rawLine of bodyLines) {
    const wrapped = wrapPlainText(String(rawLine || ""), innerWidth);
    const items = wrapped.length > 0 ? wrapped : [""];
    for (const seg of items) {
      const clipped = measureDisplayWidth(seg) > innerWidth ? truncateDisplayWidth(seg, innerWidth) : seg;
      const pad = Math.max(0, innerWidth - measureDisplayWidth(clipped));
      lines.push({
        segments: [
          { text: "  │ ", tone: "muted", dimColor: true },
          { text: clipped, tone: bodyTone, dimColor: bodyDim },
          { text: `${" ".repeat(pad)} │`, tone: "muted", dimColor: true },
        ],
        ...clickProp,
      });
    }
  }

  lines.push({
    segments: [{ text: `  ╰${"─".repeat(Math.max(1, cardWidth - 2))}╯`, tone: "muted", dimColor: true }],
    ...clickProp,
  });
}

export function formatAssistantReplyMeta(telemetry) {
  if (!telemetry || typeof telemetry !== "object") return "";
  const parts = [];
  if (typeof telemetry.durationMs === "number" && Number.isFinite(telemetry.durationMs) && telemetry.durationMs >= 0) {
    if (telemetry.durationMs < 60_000) {
      parts.push(`${(telemetry.durationMs / 1000).toFixed(1)}s`);
    } else {
      parts.push(formatElapsed(Math.round(telemetry.durationMs / 1000)));
    }
  }
  const usage = telemetry.usage;
  if (usage && typeof usage === "object") {
    const promptTok = Math.max(0, Number(usage.prompt_tokens) || 0);
    const completionTok = Math.max(0, Number(usage.completion_tokens) || 0);
    const totalTok = Math.max(0, Number(usage.total_tokens) || (promptTok + completionTok));
    if (totalTok > 0) {
      if (promptTok > 0 && completionTok > 0) {
        parts.push(`${formatTokens(totalTok)} tok (in ${formatTokens(promptTok)} · out ${formatTokens(completionTok)})`);
      } else {
        parts.push(`${formatTokens(totalTok)} tok`);
      }
    }
  }
  return parts.join(" · ");
}

export function getToolVisualMeta(toolName, iconMode = "unicode") {
  const icons = getInkIcons(iconMode);
  const name = String(toolName || "").trim().toLowerCase();
  if (name === "edit_file" || name === "write_file") {
    return { category: "edit", glyph: icons.toolEdit, accentTone: "emerald" };
  }
  if (name === "run_command") {
    return { category: "exec", glyph: icons.toolExec, accentTone: "amber" };
  }
  if (name === "read_file" || name === "search_files" || name === "list_files" || name === "find_files") {
    return { category: "read", glyph: icons.toolRead, accentTone: "cyan" };
  }
  return { category: "other", glyph: icons.toolOther, accentTone: "emerald" };
}

function getEditFilePairs(args = {}) {
  if (Array.isArray(args.edits) && args.edits.length > 0) {
    return args.edits
      .filter((ed) => ed && (ed.target !== undefined || ed.replacement !== undefined))
      .map((ed) => ({ target: String(ed.target || ""), replacement: String(ed.replacement || "") }));
  }
  if (args.target !== undefined || args.replacement !== undefined) {
    return [{ target: String(args.target || ""), replacement: String(args.replacement || "") }];
  }
  return [];
}

export function computeDiffStats(entry) {
  if (entry?._cachedDiffStats) return entry._cachedDiffStats;
  const args = entry?.args || {};
  if (entry?.name === "edit_file") {
    const pairs = getEditFilePairs(args);
    if (pairs.length > 0) {
      let removed = 0;
      let added = 0;
      for (const p of pairs) {
        if (p.target.length > 0) removed += p.target.split(/\r?\n/).length;
        if (p.replacement.length > 0) added += p.replacement.split(/\r?\n/).length;
      }
      const parts = [];
      if (added > 0) parts.push(`+${added}`);
      if (removed > 0) parts.push(`-${removed}`);
      return { added, removed, badge: parts.length > 0 ? `[${parts.join(" ")}]` : "" };
    }
  }
  if (entry?.name === "write_file" && args.content !== undefined) {
    const contentStr = String(args.content || "");
    const added = contentStr.length > 0 ? contentStr.split(/\r?\n/).length : 0;
    return { added, removed: 0, badge: added > 0 ? `[+${added}]` : "" };
  }
  return { added: 0, removed: 0, badge: "" };
}

export const TIMELINE_FULL_TAIL_LIMIT = 60;
export const TIMELINE_OLD_PAYLOAD_MAX_CHARS = 2048;

/**
 * Bound RAM growth during multi-hour TUI sessions by trimming oversized raw
 * payloads on completed entries older than the latest `keepRecent` entries,
 * while preserving compact previews and diff stat badges.
 */
export function pruneOldTimelinePayloads(
  timeline,
  keepRecent = TIMELINE_FULL_TAIL_LIMIT,
  maxChars = TIMELINE_OLD_PAYLOAD_MAX_CHARS
) {
  if (!Array.isArray(timeline)) return 0;
  const cutoff = timeline.length - Math.max(0, Number(keepRecent) || 0);
  if (cutoff <= 0) return 0;
  const cap = Math.max(256, Number(maxChars) || TIMELINE_OLD_PAYLOAD_MAX_CHARS);
  let pruned = 0;

  for (let i = 0; i < cutoff; i++) {
    const entry = timeline[i];
    if (!entry || entry._prunedPayload) continue;
    if (entry.streaming || entry.status === "running" || entry.status === "confirm") continue;

    let touched = false;
    if (entry.kind === "tool") {
      if ((entry.name === "edit_file" || entry.name === "write_file") && !entry._cachedDiffStats) {
        entry._cachedDiffStats = computeDiffStats(entry);
      }
      if (typeof entry.fullPreview === "string" && entry.fullPreview.length > cap) {
        entry.fullPreview = `${entry.fullPreview.slice(0, cap)}\n… [dipangkas di RAM · tersimpan di sesi]`;
        touched = true;
      }
      if (typeof entry.liveOutput === "string" && entry.liveOutput.length > cap) {
        entry.liveOutput = "";
        touched = true;
      }
      if (entry.args && typeof entry.args === "object") {
        let newArgs = null;
        for (const field of ["content", "target", "replacement"]) {
          const val = entry.args[field];
          if (typeof val === "string" && val.length > cap) {
            if (!newArgs) newArgs = { ...entry.args };
            newArgs[field] = `${val.slice(0, cap)}\n… [dipangkas di RAM]`;
            touched = true;
          }
        }
        if (Array.isArray(entry.args.edits)) {
          let editsChanged = false;
          const prunedEdits = entry.args.edits.map((ed) => {
            if (!ed || typeof ed !== "object") return ed;
            let nextEd = ed;
            for (const f of ["target", "replacement"]) {
              if (typeof ed[f] === "string" && ed[f].length > cap) {
                if (nextEd === ed) nextEd = { ...ed };
                nextEd[f] = `${ed[f].slice(0, cap)}\n… [dipangkas di RAM]`;
                editsChanged = true;
              }
            }
            return nextEd;
          });
          if (editsChanged) {
            if (!newArgs) newArgs = { ...entry.args };
            newArgs.edits = prunedEdits;
            touched = true;
          }
        }
        if (newArgs) entry.args = newArgs;
      }
    } else if (entry.kind === "assistant") {
      if (typeof entry.reasoning === "string" && entry.reasoning.length > cap) {
        entry.reasoning = `${entry.reasoning.slice(0, cap)}\n… [thinking lama dipangkas di RAM]`;
        touched = true;
      }
    }

    entry._prunedPayload = true;
    if (touched) pruned++;
  }
  return pruned;
}

export function hasTruncatedDiff(entry, isConfirm = false) {
  const args = entry?.args || {};
  if (entry?.name === "edit_file") {
    const pairs = getEditFilePairs(args);
    if (pairs.length > 0) {
      const limit = isConfirm ? 6 : 4;
      const oldCount = pairs.reduce((sum, p) => sum + p.target.split(/\r?\n/).length, 0);
      const newCount = pairs.reduce((sum, p) => sum + p.replacement.split(/\r?\n/).length, 0);
      return oldCount > limit || newCount > limit;
    }
  }
  if (entry?.name === "write_file" && args.content !== undefined) {
    const limit = isConfirm ? 8 : 6;
    const count = String(args.content || "").split(/\r?\n/).length;
    return count > limit;
  }
  return false;
}

export function isExpandableOutputTool(name) {
  return (
    name === "run_command" ||
    name === "search_files" ||
    name === "list_dir" ||
    name === "read_file" ||
    name === "web_fetch"
  );
}

export const COMPACT_OUTPUT_LIMIT = 5;

export function hasTruncatedToolOutput(entry) {
  if (!isExpandableOutputTool(entry?.name)) return false;
  const output = entry.fullPreview || entry.preview || "";
  if (!output) return false;
  return String(output).split(/\r?\n/).length > COMPACT_OUTPUT_LIMIT;
}

export function resolveThinkingExpanded(entry, { collapsed = false, isThinkingActive = false } = {}) {
  if (typeof entry?.thinkingExpanded === "boolean") {
    return entry.thinkingExpanded;
  }
  if (collapsed) return false;
  return Boolean(isThinkingActive);
}

export function toggleTimelineClickTarget(target, state) {
  if (!target || !target.entry || !state) return false;
  const entry = target.entry;
  if (
    Array.isArray(state.timeline) &&
    (target.kind === "thinking" || target.kind === "diff" || target.kind === "output")
  ) {
    timelineBuildCache.delete(state.timeline);
  }
  if (target.kind === "thinking") {
    const isExpanded = resolveThinkingExpanded(entry, {
      collapsed: Boolean(state.collapsedBlocks),
      isThinkingActive: Boolean(target.isThinkingActive),
    });
    entry.thinkingExpanded = !isExpanded;
    return true;
  }
  if (target.kind === "diff") {
    const isConfirm = Boolean(state.pendingConfirm && state.pendingConfirm.toolId === entry.id);
    if (isConfirm) {
      const next = !state.pendingConfirm.showFullDiff;
      state.pendingConfirm.showFullDiff = next;
      entry.showFullDiff = next;
      entry.diffHidden = false;
      return true;
    }
    if (state.collapsedBlocks && !entry.showFullDiff) {
      entry.showFullDiff = true;
      entry.diffHidden = false;
      return true;
    }
    if (hasTruncatedDiff(entry, false)) {
      entry.showFullDiff = !entry.showFullDiff;
      entry.diffHidden = false;
      return true;
    }
    entry.diffHidden = !entry.diffHidden;
    return true;
  }
  if (target.kind === "output") {
    if (state.collapsedBlocks && !entry.showFullOutput) {
      entry.showFullOutput = true;
      entry.outputHidden = false;
      return true;
    }
    if (hasTruncatedToolOutput(entry, Boolean(state.config?.verbose))) {
      entry.showFullOutput = !entry.showFullOutput;
      entry.outputHidden = false;
      return true;
    }
    entry.outputHidden = !entry.outputHidden;
    return true;
  }
  return false;
}

function colorizeDiffBadgeSegments(text, baseTone, bold = false, dimColor = false) {
  const str = String(text || "");
  const fullMatch = /\[(\+\d+)?(\s*)(-\d+)?\]/.exec(str);
  if (fullMatch && (fullMatch[1] || fullMatch[3])) {
    const segs = [];
    const before = str.slice(0, fullMatch.index);
    if (before) segs.push({ text: before, tone: baseTone, bold, dimColor });
    segs.push({ text: "[", tone: "muted", bold, dimColor });
    if (fullMatch[1]) segs.push({ text: fullMatch[1], tone: "emerald", bold, dimColor });
    if (fullMatch[2]) segs.push({ text: fullMatch[2], tone: baseTone, bold, dimColor });
    if (fullMatch[3]) segs.push({ text: fullMatch[3], tone: "rose", bold, dimColor });
    segs.push({ text: "]", tone: "muted", bold, dimColor });
    const after = str.slice(fullMatch.index + fullMatch[0].length);
    if (after) segs.push({ text: after, tone: baseTone, bold, dimColor });
    return segs;
  }
  const splitStart = /\[(\+\d+)$/.exec(str);
  if (splitStart) {
    const segs = [];
    const before = str.slice(0, splitStart.index);
    if (before) segs.push({ text: before, tone: baseTone, bold, dimColor });
    segs.push({ text: "[", tone: "muted", bold, dimColor });
    segs.push({ text: splitStart[1], tone: "emerald", bold, dimColor });
    return segs;
  }
  const splitEnd = /^(\s*)(-\d+)\](.*)$/.exec(str);
  if (splitEnd) {
    const segs = [];
    if (splitEnd[1]) segs.push({ text: splitEnd[1], tone: baseTone, bold, dimColor });
    segs.push({ text: splitEnd[2], tone: "rose", bold, dimColor });
    segs.push({ text: "]", tone: "muted", bold, dimColor });
    if (splitEnd[3]) segs.push({ text: splitEnd[3], tone: baseTone, bold, dimColor });
    return segs;
  }
  return null;
}

function buildDiffLines(entry, showFullDiff, width, opts = {}) {
  const lines = [];
  const args = entry.args || {};
  const compact = Boolean(opts.compact) && !showFullDiff;
  const isConfirm = entry.status === "confirm";

  const editPairs = entry.name === "edit_file" ? getEditFilePairs(args) : [];
  if (entry.name === "edit_file" && editPairs.length > 0) {
    const oldLines = editPairs.flatMap((p) => p.target.split(/\r?\n/));
    const newLines = editPairs.flatMap((p) => p.replacement.split(/\r?\n/));
    const limit = showFullDiff ? Infinity : compact ? 4 : 6;
    const oldShown = oldLines.slice(0, limit);
    const newShown = newLines.slice(0, limit);
    const numWidth = String(Math.max(oldShown.length, newShown.length, 1)).length;
    const editLabel = editPairs.length > 1 ? `@@ edit (${editPairs.length} blok) · ` : "@@ edit · ";

    lines.push({
      text: `  ${editLabel}-${oldLines.length} / +${newLines.length} baris @@`,
      tone: "cyan",
      dimColor: true,
      segments: [
        { text: `  ${editLabel}`, tone: "cyan", dimColor: true },
        { text: `-${oldLines.length}`, tone: "rose", bold: true },
        { text: " / ", tone: "cyan", dimColor: true },
        { text: `+${newLines.length}`, tone: "emerald", bold: true },
        { text: " baris @@", tone: "cyan", dimColor: true },
      ],
    });

    for (let idx = 0; idx < oldShown.length; idx++) {
      const ln = String(idx + 1).padStart(numWidth, " ");
      for (const w of wrapPlainText(`- ${ln} │ ${oldShown[idx]}`, Math.max(20, width - 4))) {
        lines.push({ text: `  │ ${w}`, tone: "rose" });
      }
    }
    if (oldLines.length > oldShown.length) {
      const hint = isConfirm ? " — klik / tekan [D] untuk diff penuh" : " — klik untuk lihat semua";
      const label = `… (${oldLines.length - oldShown.length} baris lama lainnya${hint})`;
      lines.push({
        text: `  │ ${label}`,
        segments: [
          { text: "  │ ", tone: "muted", dimColor: true },
          { text: label, tone: "cyan", dimColor: true },
        ],
      });
    }
    if (oldShown.length > 0 && newShown.length > 0) {
      lines.push({ text: "  │ ───", tone: "muted", dimColor: true });
    }
    for (let idx = 0; idx < newShown.length; idx++) {
      const ln = String(idx + 1).padStart(numWidth, " ");
      for (const w of wrapPlainText(`+ ${ln} │ ${newShown[idx]}`, Math.max(20, width - 4))) {
        lines.push({ text: `  │ ${w}`, tone: "emerald" });
      }
    }
    if (newLines.length > newShown.length) {
      const hint = isConfirm ? " — klik / tekan [D] untuk diff penuh" : " — klik untuk lihat semua";
      const label = `… (${newLines.length - newShown.length} baris baru lainnya${hint})`;
      lines.push({
        text: `  │ ${label}`,
        segments: [
          { text: "  │ ", tone: "muted", dimColor: true },
          { text: label, tone: "cyan", dimColor: true },
        ],
      });
    }
  } else if (entry.name === "write_file" && args.content !== undefined) {
    const contentLines = String(args.content || "").split(/\r?\n/);
    const limit = showFullDiff ? Infinity : compact ? 6 : 8;
    const shown = contentLines.slice(0, limit);
    const numWidth = String(Math.max(shown.length, 1)).length;

    lines.push({
      text: `  @@ tulis · +${contentLines.length} baris @@`,
      tone: "cyan",
      dimColor: true,
    });

    for (let idx = 0; idx < shown.length; idx++) {
      const ln = String(idx + 1).padStart(numWidth, " ");
      for (const w of wrapPlainText(`+ ${ln} │ ${shown[idx]}`, Math.max(20, width - 4))) {
        lines.push({ text: `  │ ${w}`, tone: "emerald" });
      }
    }
    if (contentLines.length > shown.length) {
      const hint = isConfirm ? " — klik / tekan [D] untuk diff penuh" : " — klik untuk lihat semua";
      const label = `… (${contentLines.length - shown.length} baris lainnya${hint})`;
      lines.push({
        text: `  │ ${label}`,
        segments: [
          { text: "  │ ", tone: "muted", dimColor: true },
          { text: label, tone: "cyan", dimColor: true },
        ],
      });
    }
  }
  if (opts.clickTarget) {
    for (let i = 0; i < lines.length; i++) {
      lines[i].clickTarget = opts.clickTarget;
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
const timelineBuildCache = new WeakMap();
const assistantReasoningWrapCache = new WeakMap();
const assistantMarkdownCache = new WeakMap();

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
    const thinkExp = typeof entry.thinkingExpanded === "boolean" ? (entry.thinkingExpanded ? 1 : 0) : 2;
    const entryStepSec = entry.startedAt
      ? Math.max(0, Math.floor((ctx.now - entry.startedAt) / 1000))
      : ctx.stepElapsedSec;
    const animKey = isStreaming ? `${ctx.spinnerFrame}|${entryStepSec}|${ctx.statusText}|${ctx.currentStep}` : "";
    return `a|${ctx.width}|${ctx.verbose ? 1 : 0}|${ctx.showThinking ? 1 : 0}|${ctx.collapsed ? 1 : 0}|${thinkExp}|${isStreaming ? 1 : 0}|${isThinkingActive ? 1 : 0}|${tLen}|${rLen}|${hasTel}|${animKey}`;
  }
  if (entry.kind === "tool") {
    const showFullDiff =
      Boolean(entry.showFullDiff) || (ctx.pendingId && entry.id === ctx.pendingId && ctx.pendingFullDiff);
    const diffHidden = Boolean(entry.diffHidden);
    const showFullOutput = Boolean(entry.showFullOutput);
    const outputHidden = Boolean(entry.outputHidden);
    const runSec = entry.status === "running" && entry.startedAt
      ? Math.max(0, Math.floor((ctx.now - entry.startedAt) / 1000))
      : "";
    const liveLen = entry.liveOutput ? entry.liveOutput.length : 0;
    const spinKey = entry.status === "running" ? `run|${ctx.spinnerFrame}|${runSec}|${liveLen}` : "";
    const revealElapsed =
      entry.status === "ok" && entry.completedAt && (entry.name === "edit_file" || entry.name === "write_file")
        ? ctx.now - entry.completedAt
        : DIFF_REVEAL_DURATION_MS;
    const revealKey =
      revealElapsed >= 0 && revealElapsed < DIFF_REVEAL_DURATION_MS
        ? `rev|${Math.floor(revealElapsed / 70)}|${ctx.spinnerFrame}`
        : "done";
    const pLen = entry.preview ? entry.preview.length : 0;
    const fpLen = entry.fullPreview ? entry.fullPreview.length : 0;
    return `t|${ctx.width}|${ctx.verbose ? 1 : 0}|${ctx.collapsed ? 1 : 0}|${entry.status || ""}|${entry.durationMs ?? ""}|${showFullDiff ? 1 : 0}|${diffHidden ? 1 : 0}|${showFullOutput ? 1 : 0}|${outputHidden ? 1 : 0}|${spinKey}|${revealKey}|${pLen}|${fpLen}`;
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
  const iconMode = state.config?.icons || "";
  const tailEntry = timeline.length > 0 ? timeline[timeline.length - 1] : null;
  const streamingTools = Array.isArray(state.streamingTools) ? state.streamingTools : [];
  const hasStreamingTools = Boolean(busy && !state.pendingConfirm && streamingTools.length > 0);
  const elapsedSec = busy && state.busyStartedAt
    ? Math.max(0, Math.floor((now - state.busyStartedAt) / 1000))
    : 0;
  const stepBaseTs = state.stepStartedAt || state.busyStartedAt || 0;
  const stepElapsedSec = busy && stepBaseTs
    ? Math.max(0, Math.floor((now - stepBaseTs) / 1000))
    : elapsedSec;
  const statusText = state.statusText || "Sedang berpikir...";
  const currentStep = Math.max(0, Math.floor(Number(state.currentStep) || 0));
  const streamingToolsSig = hasStreamingTools
    ? streamingTools.map((t) => `${t.name}:${(t.rawArgs || "").length}`).join(",")
    : "";
  const hasRevealActive =
    tailEntry?.kind === "tool" &&
    tailEntry.status === "ok" &&
    (tailEntry.name === "edit_file" || tailEntry.name === "write_file") &&
    typeof tailEntry.completedAt === "number" &&
    now - tailEntry.completedAt < DIFF_REVEAL_DURATION_MS;
  const canUseWholeCache =
    !pendingId &&
    timeline.length > 0 &&
    !hasRevealActive &&
    (!state.animatingUntil || now >= state.animatingUntil);
  const wholeCacheKey = canUseWholeCache
    ? `${width}|${timeline.length}|${state.timelineVersion || 0}|${showThinking ? 1 : 0}|${verbose ? 1 : 0}|${collapsed ? 1 : 0}|${iconMode}|${busy ? 1 : 0}|${busy ? `${spinnerFrame}|${elapsedSec}|${stepElapsedSec}|${statusText}|${currentStep}|${streamingToolsSig}` : ""}|${tailEntry?.status || ""}|${tailEntry?.streaming ? 1 : 0}|${tailEntry?.expanded ? 1 : 0}|${tailEntry?.text?.length || 0}|${tailEntry?.reasoning?.length || 0}|${tailEntry?.liveOutput?.length || 0}|${tailEntry?.preview?.length || 0}`
    : null;
  if (wholeCacheKey) {
    const wholeHit = timelineBuildCache.get(timeline);
    if (wholeHit && wholeHit.key === wholeCacheKey && wholeHit.tailEntry === tailEntry) {
      return wholeHit.result;
    }
  }
  let allEntriesCacheable = Boolean(wholeCacheKey);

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
      stepElapsedSec,
      statusText,
      currentStep,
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
    } else {
      allEntriesCacheable = false;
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
        const cachedTok = Number(
          t.usage?.prompt_tokens_details?.cached_tokens ?? t.usage?.cache_read_input_tokens ?? 0
        ) || 0;
        if (cachedTok > 0) parts.push(`cache ${cachedTok} (-50%)`);
        lines.push({
          prefix: "  ✓ ",
          prefixTone: "emerald",
          text: `[${parts.join(" · ")}]`,
          tone: "muted",
          dimColor: true,
        });
      } else if (verbose && isStreaming && !isThinkingActive) {
        const stepSec = entry.startedAt
          ? Math.max(0, Math.floor((now - entry.startedAt) / 1000))
          : stepElapsedSec;
        const parts = [];
        if (entry.step !== undefined) parts.push(`step ${entry.step}`);
        parts.push(modelLabel);
        parts.push(`${stepSec}s`);
        const charCount = (entry.text?.length || 0) + (entry.reasoning?.length || 0);
        if (charCount > 0) parts.push(`${charCount} ch`);
        lines.push({
          prefix: `  ${anim.spinner} `,
          prefixTone: "cyan",
          text: `[${parts.join(" · ")}]`,
          tone: "muted",
          dimColor: true,
          liveSpinner: { colOffset: 2, tone: "cyan" },
        });
      }

      const entryStepSec = entry.startedAt
        ? Math.max(0, Math.floor((now - entry.startedAt) / 1000))
        : stepElapsedSec;
      if (entry.reasoning && showThinking) {
        const rLines = String(entry.reasoning).split(/\r?\n/);
        const isThinkingExpanded = resolveThinkingExpanded(entry, { collapsed, isThinkingActive });
        const thinkClickTarget = { kind: "thinking", entry, isThinkingActive };
        const activeStep = entry.step || currentStep;
        const cardInnerWidth = Math.max(16, Math.min(Math.max(24, width - 2), 82) - 4);
        if (!isThinkingExpanded) {
          if (isThinkingActive) {
            const latestThought = extractLatestThoughtLine(entry.reasoning, Math.max(16, cardInnerWidth - 2));
            pushThinkingCard(lines, {
              width,
              spinner: anim.spinner,
              spinnerTone: "cyan",
              title: "Thinking",
              titleTone: "indigo",
              meta: activeStep > 0 ? `Step ${activeStep} · ${rLines.length} baris · klik buka` : `${rLines.length} baris · klik untuk buka`,
              rightText: formatElapsed(entryStepSec),
              bodyLines: latestThought ? [`⋯ ${latestThought}`] : [],
              clickTarget: thinkClickTarget,
            });
          } else if (collapsed) {
            pushThinkingCard(lines, {
              width,
              icon: "▸",
              iconTone: "indigo",
              title: "Thinking",
              titleTone: "indigo",
              meta: `${rLines.length} baris diringkas · klik / /collapse`,
              clickTarget: thinkClickTarget,
              singleLine: true,
            });
          } else {
            const previewThought = extractLatestThoughtLine(entry.reasoning, Math.max(16, cardInnerWidth - 2));
            pushThinkingCard(lines, {
              width,
              icon: "▸",
              iconTone: "indigo",
              title: "Thinking",
              titleTone: "indigo",
              meta: `${rLines.length} baris · klik untuk buka`,
              bodyLines: previewThought ? [`⋯ ${previewThought}`] : [],
              clickTarget: thinkClickTarget,
              singleLine: !previewThought,
            });
          }
        } else {
          let wrappedReasoning;
          const rCached = assistantReasoningWrapCache.get(entry);
          const rLen = entry.reasoning.length;
          if (rCached && rCached.width === cardInnerWidth && rCached.rLen === rLen) {
            wrappedReasoning = rCached.wrappedReasoning;
          } else {
            wrappedReasoning = [];
            for (const rl of rLines) {
              for (const w of wrapPlainText(rl, cardInnerWidth)) {
                wrappedReasoning.push(w);
              }
            }
            assistantReasoningWrapCache.set(entry, { width: cardInnerWidth, rLen, wrappedReasoning });
          }
          pushThinkingCard(lines, {
            width,
            spinner: isThinkingActive ? anim.spinner : "",
            spinnerTone: "cyan",
            icon: isThinkingActive ? "" : "▾",
            iconTone: "indigo",
            title: isThinkingActive ? "Thinking ▾" : "Thinking",
            titleTone: "indigo",
            meta: isThinkingActive
              ? activeStep > 0
                ? `Step ${activeStep}`
                : ""
              : `${rLines.length} baris · klik untuk tutup`,
            rightText: isThinkingActive ? formatElapsed(entryStepSec) : "",
            bodyLines: wrappedReasoning,
            clickTarget: thinkClickTarget,
          });
        }
      } else if (isThinkingActive) {
        const isCompacting = /meringkas|compact/i.test(statusText);
        const activeStep = entry.step || currentStep;
        const phaseInfo = getThinkingPhaseInfo(timeline, { elapsedSec: entryStepSec, spinnerFrame, statusText, currentStep: activeStep });
        const bodyLines = [];
        if (phaseInfo.phase) {
          bodyLines.push(phaseInfo.phase);
        } else if (statusText) {
          bodyLines.push(statusText);
        }
        pushThinkingCard(lines, {
          width,
          spinner: anim.spinner,
          spinnerTone: isCompacting ? "goldBright" : "cyan",
          title: isCompacting ? "Compacting" : "Thinking",
          titleTone: isCompacting ? "gold" : "indigo",
          meta: isCompacting
            ? anim.wave
            : phaseInfo.stepBadge || (activeStep > 0 ? `Step ${activeStep}` : ""),
          rightText: formatElapsed(entryStepSec),
          bodyLines,
        });
      }

      if (entry.text) {
        let mdLines;
        let codeBlockTargets;
        const tLen = entry.text.length;
        const mCached = assistantMarkdownCache.get(entry);
        if (mCached && mCached.width === width && mCached.tLen === tLen && mCached.isStreaming === isStreaming) {
          mdLines = mCached.mdLines;
          codeBlockTargets = mCached.codeBlockTargets;
        } else {
          const codeBlocks = [];
          mdLines = renderMarkdownLines(entry.text, width - 2, {
            streaming: isStreaming,
            showCopyHint: !isStreaming,
            codeBlocksOut: isStreaming ? null : codeBlocks,
          });
          codeBlockTargets = new Map();
          for (const cb of codeBlocks) {
            codeBlockTargets.set(cb.headerLineIndex, {
              kind: "copy_code",
              lang: cb.lang || "code",
              code: cb.code || "",
            });
          }
          assistantMarkdownCache.set(entry, { width, tLen, isStreaming, mdLines, codeBlockTargets });
        }
        for (let m = 0; m < mdLines.length; m++) {
          const isLastMd = m === mdLines.length - 1;
          const ml = isStreaming && isLastMd ? `${mdLines[m]}${anim.cursor}` : mdLines[m];
          const codeClickTarget = codeBlockTargets.get(m);
          if (m === 0) {
            lines.push({
              prefix: "✧ ",
              prefixTone: "cyan",
              text: ml,
              rawAnsi: true,
              ...(codeClickTarget ? { clickTarget: codeClickTarget } : {}),
            });
          } else {
            lines.push({
              text: `  ${ml}`,
              rawAnsi: true,
              ...(codeClickTarget ? { clickTarget: codeClickTarget } : {}),
            });
          }
        }
        if (!isStreaming && entry.telemetry) {
          const replyMeta = formatAssistantReplyMeta(entry.telemetry);
          if (replyMeta) {
            lines.push({
              text: `  ${replyMeta}`,
              tone: "subtle",
            });
          }
        }
      }
      lines.push({ text: "", tone: "text" });
    } else if (entry.kind === "tool") {
      const icons = getInkIcons(state.config?.icons);
      const toolMeta = getToolVisualMeta(entry.name, state.config?.icons);
      const isFileEdit = entry.name === "edit_file" || entry.name === "write_file";
      const diffStats = isFileEdit ? computeDiffStats(entry) : { added: 0, removed: 0, badge: "" };
      const revealElapsed =
        entry.status === "ok" && isFileEdit && entry.completedAt ? now - entry.completedAt : DIFF_REVEAL_DURATION_MS;
      const isRevealingDiff = revealElapsed >= 0 && revealElapsed < DIFF_REVEAL_DURATION_MS;

      let icon = icons.cross;
      let tone = "rose";
      if (entry.status === "ok") {
        icon = isRevealingDiff ? spinner : icons.check;
        tone = toolMeta.accentTone;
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
      const rawLabel = String(entry.summary || entry.name || "tool").replace(/\s+/g, " ").trim();
      const maxLabelLen = verbose ? 200 : 140;
      const label = rawLabel.length > maxLabelLen ? `${rawLabel.slice(0, maxLabelLen - 1)}…` : rawLabel;
      const isCompleted = entry.status === "ok" || entry.status === "declined" || entry.status === "aborted";
      const showFullDiff =
        Boolean(entry.showFullDiff) || (pendingId && entry.id === pendingId && pendingFullDiff);
      const diffClickTarget =
        isFileEdit && (entry.status === "ok" || entry.status === "confirm") ? { kind: "diff", entry } : undefined;
      const isOutputDropdown =
        isExpandableOutputTool(entry.name) &&
        (entry.status === "ok" || entry.status === "error") &&
        Boolean(entry.fullPreview || entry.preview);
      const showFullOutput = Boolean(entry.showFullOutput);
      const outputHidden = Boolean(entry.outputHidden) && !showFullOutput;
      const outputClickTarget = isOutputDropdown ? { kind: "output", entry } : undefined;
      const toolClickTarget = diffClickTarget || outputClickTarget;
      const isGloballyCollapsed =
        collapsed && isCompleted && !(isFileEdit && showFullDiff) && !(isOutputDropdown && showFullOutput);

      if (isGloballyCollapsed) {
        const badgeSuffix = diffStats.badge ? ` ${diffStats.badge}` : "";
        const collapsedLabel = toolClickTarget
          ? `${icon} ▸ ${label}${badgeSuffix}${dur} · klik untuk buka`
          : `${icon} ${label}${badgeSuffix}${dur} · ringkas`;
        for (const w of wrapPlainText(collapsedLabel, width)) {
          const segments = diffStats.badge ? colorizeDiffBadgeSegments(w, tone, false, true) : null;
          lines.push({
            text: w,
            tone,
            dimColor: true,
            ...(segments ? { segments } : {}),
            ...(toolClickTarget ? { clickTarget: toolClickTarget } : {}),
          });
        }
      } else {
        const badgeSuffix = diffStats.badge ? ` ${diffStats.badge}` : "";
        const revealTag = isRevealingDiff ? " · menerapkan patch..." : "";
        const truncated = isFileEdit && hasTruncatedDiff(entry, entry.status === "confirm");
        const diffHidden = Boolean(entry.diffHidden) && !showFullDiff && entry.status !== "confirm";
        const isDiffExpanded = isFileEdit && !diffHidden && (showFullDiff || !truncated);
        const isOutputExpanded =
          isOutputDropdown && !outputHidden && (showFullOutput || !hasTruncatedToolOutput(entry));
        const dropdownArrow =
          diffClickTarget && !isRevealingDiff
            ? isDiffExpanded
              ? " ▾"
              : " ▸"
            : outputClickTarget
              ? isOutputExpanded
                ? " ▾"
                : " ▸"
              : "";
        const headerText = `${toolMeta.glyph} ${label}${badgeSuffix}${dur}${revealTag}${dropdownArrow}`;
        const wrappedHeader = wrapPlainText(headerText, Math.max(20, width - 2));
        for (let hi = 0; hi < wrappedHeader.length; hi++) {
          const lineText = hi === 0 ? wrappedHeader[hi] : `  ${wrappedHeader[hi]}`;
          const segments = diffStats.badge ? colorizeDiffBadgeSegments(lineText, tone, true, false) : null;
          if (hi === 0) {
            lines.push({
              prefix: `${icon} `,
              prefixTone: entry.status === "ok" ? (isRevealingDiff ? "cyan" : "emerald") : tone,
              text: lineText,
              tone,
              bold: true,
              ...(segments ? { segments } : {}),
              ...(toolClickTarget ? { clickTarget: toolClickTarget } : {}),
              ...(entry.status === "running" ? { liveSpinner: { colOffset: 0, tone: "amber" } } : {}),
            });
          } else {
            lines.push({
              text: lineText,
              tone,
              bold: true,
              ...(segments ? { segments } : {}),
              ...(toolClickTarget ? { clickTarget: toolClickTarget } : {}),
            });
          }
        }

        const shouldRenderDiff =
          isFileEdit && !diffHidden && (entry.status === "confirm" || showFullDiff || entry.status === "ok");
        let renderedDiffCount = 0;
        if (shouldRenderDiff) {
          const allDiffLines = buildDiffLines(entry, showFullDiff, width, {
            compact: entry.status === "ok" && !showFullDiff,
            clickTarget: diffClickTarget,
          });
          renderedDiffCount = allDiffLines.length;
          if (isRevealingDiff && allDiffLines.length > 0) {
            const progress = Math.min(1, Math.max(0.2, revealElapsed / DIFF_REVEAL_DURATION_MS));
            const visibleCount = Math.max(1, Math.ceil(allDiffLines.length * progress));
            for (let di = 0; di < visibleCount; di++) {
              const dl = allDiffLines[di];
              if (di === visibleCount - 1) {
                lines.push({ ...dl, text: `${dl.text}${anim.cursor}` });
              } else {
                lines.push(dl);
              }
            }
          } else {
            lines.push(...allDiffLines);
          }
        }

        const hideRedundantArgs =
          (isFileEdit && renderedDiffCount > 0) ||
          entry.name === "read_file" ||
          entry.name === "list_dir";
        if (verbose && entry.args && !hideRedundantArgs) {
          const argStr = formatVerboseArgs(entry.args);
          for (const w of wrapPlainText(`args: ${argStr}`, width - 4)) {
            lines.push({ text: `  ${w}`, tone: "muted", dimColor: true });
          }
        }

        if (entry.status === "running") {
          const liveStr = sanitizeCommandOutput(entry.liveOutput || "");
          if (liveStr) {
            const liveLines = liveStr.split("\n");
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
            const actionHint = isFileEdit
              ? `Menerapkan perubahan file...`
              : `Menjalankan ${entry.name || "tool"}...`;
            lines.push({
              text: `  │ ${actionHint}${anim.cursor}`,
              tone: "muted",
              dimColor: true,
            });
          }
        } else if (isOutputDropdown) {
          if (!outputHidden) {
            const output = sanitizeCommandOutput(entry.fullPreview || entry.preview);
            const rawOutLines = output.split("\n");
            const allOutLines = showFullOutput ? rawOutLines : rawOutLines.slice(0, COMPACT_OUTPUT_LIMIT);
            const hiddenOut = Math.max(0, rawOutLines.length - allOutLines.length);
            const wrappedOut = [];
            for (const ol of allOutLines) {
              for (const w of wrapPlainText(ol, width - 4)) {
                wrappedOut.push(w);
              }
            }
            for (let oi = 0; oi < wrappedOut.length; oi++) {
              lines.push({
                text: `  │ ${wrappedOut[oi]}`,
                tone: "muted",
                dimColor: true,
                clickTarget: outputClickTarget,
              });
            }
            if (hiddenOut > 0) {
              const label = `… (${hiddenOut} baris lainnya — klik untuk lihat semua)`;
              lines.push({
                text: `  │ ${label}`,
                segments: [
                  { text: "  │ ", tone: "muted", dimColor: true },
                  { text: label, tone: "cyan", dimColor: true },
                ],
                clickTarget: outputClickTarget,
              });
            }
          }
        } else {
          const output = verbose ? entry.fullPreview || entry.preview : entry.preview;
          const skipRedundantPreview = renderedDiffCount > 0 && entry.status === "ok" && !verbose;
          if (output && entry.status !== "confirm" && !skipRedundantPreview) {
            const rawOutLines = sanitizeCommandOutput(output).split("\n");
            const maxOutLines = verbose ? 30 : 5;
            const allOutLines = rawOutLines.slice(0, maxOutLines);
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
            liveSpinner: { colOffset: 2, tone: "cyan" },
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
    const isCompacting = /meringkas|compact/i.test(statusText);
    const phaseInfo = getThinkingPhaseInfo(timeline, { elapsedSec: stepElapsedSec, spinnerFrame, statusText, currentStep });
    const bodyLines = [];
    if (phaseInfo.phase) {
      bodyLines.push(phaseInfo.phase);
    } else if (statusText) {
      bodyLines.push(statusText);
    }
    pushThinkingCard(lines, {
      width,
      spinner: anim.spinner,
      spinnerTone: isCompacting ? "goldBright" : "cyan",
      title: isCompacting ? "Compacting" : "Thinking",
      titleTone: isCompacting ? "gold" : "indigo",
      meta: isCompacting
        ? anim.wave
        : phaseInfo.stepBadge || (currentStep > 0 ? `Step ${currentStep}` : ""),
      rightText: formatElapsed(stepElapsedSec),
      bodyLines,
    });
    lines.push({ text: "", tone: "text" });
  }

  const result = { lines, entryLineOffsets };
  if (wholeCacheKey && allEntriesCacheable) {
    timelineBuildCache.set(timeline, { key: wholeCacheKey, tailEntry, result });
  }
  return result;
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

const CREST_BLOCK_RE = /[█▀▄]/;
const CREST_SHADOW_RE = /[╔╗╚╝║═]/;
const BRAND_CREST_GRADIENT = Object.freeze([
  "#FEF08A",
  "#FDE047",
  "#FACC15",
  "#EAB308",
  "#F59E0B",
  "#D97706",
]);
const BRAND_CREST_SHADOW = "#E8E2D5";

function renderLargeCrestLines(palette) {
  const isTruecolor = palette?.mode === "truecolor";
  const rowBlockColors = isTruecolor
    ? BRAND_CREST_GRADIENT
    : [
        palette.goldBright,
        palette.goldBright,
        palette.gold,
        palette.gold,
        palette.amber || palette.gold,
        palette.amber || palette.gold,
      ];
  const shadowColor = isTruecolor
    ? BRAND_CREST_SHADOW
    : palette.text || palette.muted;
  const lastRow = CREST_LARGE.length - 1;

  return CREST_LARGE.map((line, rowIdx) => {
    const blockColor = rowBlockColors[rowIdx] || palette.gold;
    const segments = [];
    let curKind = "";
    let curText = "";
    for (const ch of line) {
      const kind = CREST_BLOCK_RE.test(ch) ? "block" : CREST_SHADOW_RE.test(ch) ? "shadow" : "space";
      if (kind !== curKind) {
        if (curText) segments.push({ kind: curKind, text: curText });
        curKind = kind;
        curText = ch;
      } else {
        curText += ch;
      }
    }
    if (curText) segments.push({ kind: curKind, text: curText });

    return h(
      Text,
      { key: `crest-${rowIdx}`, wrap: "truncate-end" },
      ...segments.map((seg, segIdx) => {
        if (seg.kind === "block") {
          return h(Text, { key: segIdx, color: blockColor, bold: true }, seg.text);
        }
        if (seg.kind === "shadow") {
          return h(Text, { key: segIdx, color: shadowColor }, seg.text);
        }
        return seg.text;
      })
    );
  });
}

function WelcomeScreen({ state, palette, width = 80, height = 24 }) {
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
  const innerCardWidth = Math.max(20, width - 10);
  const tightShortcuts = innerCardWidth < 78;
  const tightTips = innerCardWidth < 100;
  const veryTightTips = innerCardWidth < 74;
  const tightSessionHint = innerCardWidth < 84;

  const neededCompact = latest ? 16 : 12;
  const neededMedium = latest ? 18 : 14;
  const neededRoomy = latest ? 23 : 18;
  const useLargeCrest = width >= 66 && height >= neededCompact;
  const compactLayout = height < neededRoomy;
  const mediumGaps = !compactLayout || height >= neededMedium;
  const showTipsLine = height >= (useLargeCrest ? (latest ? 16 : 12) : (latest ? 12 : 9));

  const crestRows = useLargeCrest ? CREST_LARGE.length : 2;
  const cardRows = 2 + (compactLayout ? 0 : 2) + 2 + (showTipsLine ? (compactLayout ? 1 : 2) : 0);
  const sessionRows = latest ? 4 : 0;
  const gapRows = (compactLayout ? 0 : 1) + (mediumGaps ? 1 : 0) + (latest && mediumGaps ? 1 : 0);
  const estimatedHeight = crestRows + 1 + cardRows + sessionRows + gapRows;
  const centerVertically = height >= estimatedHeight;

  return h(
    Box,
    {
      flexDirection: "column",
      flexGrow: 1,
      justifyContent: centerVertically ? "center" : "flex-start",
      alignItems: "center",
      paddingX: 2,
      overflow: "hidden",
    },
    ...(useLargeCrest
      ? renderLargeCrestLines(palette)
      : [
          h(Text, { key: "crest-top", color: palette.goldBright, bold: true }, CREST_TOP),
          h(Text, { key: "crest-bot", color: palette.gold, bold: true }, CREST_BOT),
        ]),
    h(
      Text,
      { color: palette.muted, marginTop: compactLayout ? 0 : 1, wrap: "truncate-end" },
      h(Text, { color: palette.cyan, bold: true }, "C O D E"),
      "  ·  Autonomous AI Coding Agent CLI · Agentik.my.id"
    ),
    h(
      Box,
      {
        flexDirection: "column",
        borderStyle: "round",
        borderColor: palette.border,
        backgroundColor: palette.surface,
        borderBackgroundColor: palette.surface,
        paddingX: 2,
        paddingY: compactLayout ? 0 : 1,
        marginTop: mediumGaps ? 1 : 0,
      },
      tightShortcuts
        ? h(
            Text,
            { color: palette.text, wrap: "truncate-end" },
            h(Text, { color: palette.cyan, bold: true }, "Ctrl+P "),
            "Model · ",
            h(Text, { color: palette.cyan, bold: true }, "Ctrl+O "),
            "Workspace · ",
            h(Text, { color: palette.cyan, bold: true }, "Ctrl+B "),
            "Sidebar"
          )
        : h(
            Text,
            { color: palette.text, wrap: "truncate-end" },
            h(Text, { color: palette.cyan, bold: true }, "Ctrl+P "),
            "Pilih Model   ·   ",
            h(Text, { color: palette.cyan, bold: true }, "Ctrl+O "),
            "Pindah Workspace   ·   ",
            h(Text, { color: palette.cyan, bold: true }, "Ctrl+B "),
            "Toggle Sidebar"
          ),
      tightShortcuts
        ? h(
            Text,
            { color: palette.text, wrap: "truncate-end" },
            h(Text, { color: palette.cyan, bold: true }, "Ctrl+T "),
            "Trajectory · ",
            h(Text, { color: palette.cyan, bold: true }, "Ctrl+Y "),
            "Salin · ",
            h(Text, { color: palette.cyan, bold: true }, "/help "),
            "Perintah"
          )
        : h(
            Text,
            { color: palette.text, wrap: "truncate-end" },
            h(Text, { color: palette.cyan, bold: true }, "Ctrl+T "),
            "Trajectory    ·   ",
            h(Text, { color: palette.cyan, bold: true }, "Ctrl+Y "),
            "Salin Jawaban      ·   ",
            h(Text, { color: palette.cyan, bold: true }, "/help  "),
            "Daftar Perintah"
          ),
      showTipsLine
        ? h(
            Text,
            { color: palette.muted, marginTop: compactLayout ? 0 : 1, wrap: "truncate-end" },
            veryTightTips
              ? "Tips: @file lampirkan · Shift+Drag pilih · Ctrl+J baris baru"
              : tightTips
                ? "Tips: @file lampirkan · Shift+Drag pilih · Shift+Enter / Ctrl+J baris baru"
                : "Tips: ketik @namafile untuk lampirkan file · Shift+Drag pilih teks · Shift+Enter / Ctrl+J baris baru"
          )
        : null
    ),
    latest
      ? h(
          Box,
          {
            flexDirection: "column",
            borderStyle: "round",
            borderColor: palette.emerald || palette.cyan,
            backgroundColor: palette.surface,
            borderBackgroundColor: palette.surface,
            paddingX: 2,
            marginTop: mediumGaps ? 1 : 0,
          },
          h(
            Text,
            { color: palette.text, wrap: "truncate-end" },
            h(Text, { color: palette.emerald || palette.cyan, bold: true }, "↻ Sesi terakhir: "),
            h(Text, { color: palette.goldBright, bold: true }, latestTitle),
            latestMeta ? h(Text, { color: palette.muted }, `  (${latestMeta})`) : null
          ),
          tightSessionHint
            ? h(
                Text,
                { color: palette.muted, wrap: "truncate-end" },
                h(Text, { color: palette.cyan, bold: true }, "Ctrl+R"),
                " lanjut · ",
                h(Text, { color: palette.cyan, bold: true }, "/sessions"),
                " semua · atau ketik prompt baru"
              )
            : h(
                Text,
                { color: palette.muted, wrap: "truncate-end" },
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

const BASIC_ANSI_MAP = {
  black: "\x1b[30m",
  red: "\x1b[31m",
  green: "\x1b[32m",
  yellow: "\x1b[33m",
  blue: "\x1b[34m",
  magenta: "\x1b[35m",
  cyan: "\x1b[36m",
  white: "\x1b[37m",
  gray: "\x1b[90m",
  grey: "\x1b[90m",
  redBright: "\x1b[91m",
  greenBright: "\x1b[92m",
  yellowBright: "\x1b[93m",
  blueBright: "\x1b[94m",
  magentaBright: "\x1b[95m",
  cyanBright: "\x1b[96m",
  whiteBright: "\x1b[97m",
};

const ansiColorCache = new Map();

function colorToAnsi(colorVal) {
  if (!colorVal) return "";
  const cached = ansiColorCache.get(colorVal);
  if (cached !== undefined) return cached;
  let code = "";
  if (BASIC_ANSI_MAP[colorVal]) {
    code = BASIC_ANSI_MAP[colorVal];
  } else if (typeof colorVal === "string" && colorVal[0] === "#" && colorVal.length === 7) {
    const r = parseInt(colorVal.slice(1, 3), 16);
    const g = parseInt(colorVal.slice(3, 5), 16);
    const b = parseInt(colorVal.slice(5, 7), 16);
    if (Number.isFinite(r) && Number.isFinite(g) && Number.isFinite(b)) {
      code = `\x1b[38;2;${r};${g};${b}m`;
    }
  }
  ansiColorCache.set(colorVal, code);
  return code;
}

const ansiBgColorCache = new Map();

function bgColorToAnsi(colorVal) {
  if (!colorVal || typeof colorVal !== "string" || colorVal[0] !== "#" || colorVal.length !== 7) return "";
  const cached = ansiBgColorCache.get(colorVal);
  if (cached !== undefined) return cached;
  let code = "";
  const r = parseInt(colorVal.slice(1, 3), 16);
  const g = parseInt(colorVal.slice(3, 5), 16);
  const b = parseInt(colorVal.slice(5, 7), 16);
  if (Number.isFinite(r) && Number.isFinite(g) && Number.isFinite(b)) {
    code = `\x1b[48;2;${r};${g};${b}m`;
  }
  ansiBgColorCache.set(colorVal, code);
  return code;
}

function styleAnsiSpan(text, colorVal, bold, dimColor, colorMode, bgVal = null) {
  const str = String(text ?? "");
  if (!str) return "";
  if (colorMode === "none") return str;
  let open = "";
  if (bold) open += "\x1b[1m";
  if (dimColor) open += "\x1b[2m";
  const fgCode = colorToAnsi(colorVal);
  if (fgCode) open += fgCode;
  const bgCode = colorMode === "truecolor" ? bgColorToAnsi(bgVal) : "";
  if (bgCode) open += bgCode;
  return open ? `${open}${str}\x1b[0m` : str;
}

const renderedAnsiLineCache = new WeakMap();

function renderTimelineLineAnsi(line, palette) {
  if (line && typeof line === "object") {
    const cached = renderedAnsiLineCache.get(line);
    if (cached && cached.palette === palette) {
      return cached.ansi;
    }
  }
  const mode = palette?.mode || "truecolor";
  const lineBg = line.bgTone ? palette[line.bgTone] : null;
  // Map dimmed muted text to palette.subtle in truecolor (clearly calmer than muted, never invisible from \x1b[2m)
  const resolveToneColor = (tone, dimFlag) => {
    if (mode === "truecolor" && tone === "muted" && dimFlag && palette.subtle) {
      return palette.subtle;
    }
    return palette[tone] ?? palette.text;
  };
  const allowDim = (tone, dimFlag) => Boolean(dimFlag) && (mode !== "truecolor" || (tone !== "muted" && tone !== "subtle"));
  const renderSegments = (segments) =>
    segments
      .map((seg) =>
        styleAnsiSpan(
          seg.text || "",
          resolveToneColor(seg.tone, seg.dimColor),
          Boolean(seg.bold),
          allowDim(seg.tone, seg.dimColor),
          mode,
          seg.bgTone ? palette[seg.bgTone] : lineBg
        )
      )
      .join("");
  let ansi;
  if (line.prefix) {
    const prefixStr = styleAnsiSpan(line.prefix, palette[line.prefixTone] ?? palette.text, true, false, mode, lineBg);
    const bodyStr =
      Array.isArray(line.segments) && line.segments.length > 0
        ? renderSegments(line.segments)
        : line.rawAnsi
          ? String(line.text || "")
          : styleAnsiSpan(line.text || "", resolveToneColor(line.tone, line.dimColor), Boolean(line.bold), allowDim(line.tone, line.dimColor), mode, lineBg);
    ansi = `${prefixStr}${bodyStr}`;
  } else if (Array.isArray(line.segments) && line.segments.length > 0) {
    ansi = renderSegments(line.segments);
  } else if (line.rawAnsi) {
    ansi = String(line.text || " ");
  } else {
    const raw = line.text || " ";
    ansi = raw === " " ? " " : styleAnsiSpan(raw, resolveToneColor(line.tone, line.dimColor), Boolean(line.bold), allowDim(line.tone, line.dimColor), mode, lineBg);
  }
  if (line && typeof line === "object") {
    renderedAnsiLineCache.set(line, { palette, ansi });
  }
  return ansi;
}

export function normalizeSelectionRange(selection) {
  if (!selection) return null;
  const { anchorRow, anchorCol, focusRow, focusCol } = selection;
  if (
    !Number.isFinite(anchorRow) ||
    !Number.isFinite(anchorCol) ||
    !Number.isFinite(focusRow) ||
    !Number.isFinite(focusCol)
  ) {
    return null;
  }
  if (anchorRow < focusRow || (anchorRow === focusRow && anchorCol <= focusCol)) {
    return { startRow: anchorRow, startCol: anchorCol, endRow: focusRow, endCol: focusCol };
  }
  return { startRow: focusRow, startCol: focusCol, endRow: anchorRow, endCol: anchorCol };
}

export function getTimelineLinePlainText(line) {
  if (!line) return "";
  const prefix = line.prefix ? stripAnsi(String(line.prefix)) : "";
  if (Array.isArray(line.segments) && line.segments.length > 0) {
    return prefix + line.segments.map((s) => stripAnsi(String(s.text || ""))).join("");
  }
  return prefix + stripAnsi(String(line.text || ""));
}

function sliceByVisualCols(text, startCol, endCol) {
  const str = String(text || "");
  let col = 0;
  let out = "";
  for (let i = 0; i < str.length; ) {
    const cp = str.codePointAt(i);
    const ch = String.fromCodePoint(cp);
    i += ch.length;
    const w = charWidth(ch);
    if (col >= startCol && (endCol === Infinity || col <= endCol)) {
      out += ch;
    }
    col += w;
  }
  return out;
}

export function extractSelectedTimelineText(plainLines, selection) {
  const range = normalizeSelectionRange(selection);
  if (!range || !Array.isArray(plainLines) || plainLines.length === 0) return "";
  const r0 = Math.max(0, Math.min(plainLines.length - 1, range.startRow));
  const r1 = Math.max(0, Math.min(plainLines.length - 1, range.endRow));
  const out = [];
  for (let r = r0; r <= r1; r++) {
    const lineText = String(plainLines[r] || "");
    let part;
    if (r0 === r1) {
      part = sliceByVisualCols(lineText, range.startCol, range.endCol);
    } else if (r === r0) {
      part = sliceByVisualCols(lineText, range.startCol, Infinity);
    } else if (r === r1) {
      part = sliceByVisualCols(lineText, 0, range.endCol);
    } else {
      part = lineText;
    }
    out.push(part.replace(/\s+$/, ""));
  }
  return out.join("\n");
}

function applySelectionHighlightAnsi(ansiStr, startCol, endCol, palette) {
  const str = String(ansiStr || "");
  const mode = palette?.mode || "truecolor";
  const selOpen =
    mode === "truecolor"
      ? `\x1b[0m${bgColorToAnsi(palette?.indigo || "#6366F1")}${colorToAnsi(palette?.text || "#F8FAFC")}`
      : "\x1b[7m";
  let out = "";
  let activeSgr = "";
  let col = 0;
  let inSel = false;

  for (let i = 0; i < str.length; ) {
    if (str[i] === "\x1b" && str[i + 1] === "[") {
      let j = i + 2;
      while (j < str.length && !/[A-Za-z]/.test(str[j])) j++;
      const seq = str.slice(i, Math.min(j + 1, str.length));
      i = Math.min(j + 1, str.length);
      if (seq.endsWith("m")) {
        activeSgr = seq === "\x1b[0m" || seq === "\x1b[m" ? "" : activeSgr + seq;
      }
      if (!inSel) out += seq;
      continue;
    }
    const cp = str.codePointAt(i);
    const ch = String.fromCodePoint(cp);
    i += ch.length;
    const w = charWidth(ch);
    const shouldSel = col >= startCol && (endCol === Infinity || col <= endCol);
    if (shouldSel && !inSel) {
      out += selOpen;
      inSel = true;
    } else if (!shouldSel && inSel) {
      out += "\x1b[0m" + activeSgr;
      inSel = false;
    }
    out += ch;
    col += w;
  }
  if (inSel) {
    out += "\x1b[0m";
  }
  return out;
}

export function findTimelineMatches(plainLines, query) {
  const needle = String(query || "").toLowerCase();
  if (!needle || !Array.isArray(plainLines) || plainLines.length === 0) return [];
  const matches = [];
  for (let row = 0; row < plainLines.length; row++) {
    const raw = String(plainLines[row] || "");
    const lower = raw.toLowerCase();
    let idx = 0;
    while (idx <= lower.length - needle.length) {
      const found = lower.indexOf(needle, idx);
      if (found === -1) break;
      let startCol = 0;
      for (const ch of raw.slice(0, found)) startCol += charWidth(ch);
      let matchWidth = 0;
      for (const ch of raw.slice(found, found + needle.length)) matchWidth += charWidth(ch);
      matches.push({
        row,
        startCol,
        endCol: startCol + Math.max(1, matchWidth) - 1,
      });
      idx = found + Math.max(1, needle.length);
    }
  }
  return matches;
}

export function computeScrollOffsetForRow(row, totalLines, displayHeight) {
  const total = Math.max(0, Number(totalLines) || 0);
  const viewH = Math.max(1, Number(displayHeight) || 1);
  const maxScroll = Math.max(0, total - viewH);
  if (maxScroll === 0) return 0;
  const clampedRow = Math.max(0, Math.min(total - 1, Number(row) || 0));
  const desiredEnd = Math.min(total, Math.max(viewH, clampedRow + Math.floor(viewH / 2) + 1));
  return Math.max(0, Math.min(maxScroll, total - desiredEnd));
}

function TimelineBase({ state, palette, contentWidth, viewportHeight, welcomeHeight, onLayout }) {
  const prevScrollAnchorRef = React.useRef({ totalLines: 0, textWidth: 0, scrollOffset: 0 });
  const isEmpty = !Array.isArray(state.timeline) || state.timeline.length === 0;
  // Reserve 2 cols for paddingX=1 and 2 cols for the optional scrollbar gutter (width=1 + marginLeft=1)
  const textWidth = Math.max(20, contentWidth - 4);
  const { lines, entryLineOffsets } = isEmpty
    ? { lines: [], entryLineOffsets: new Map() }
    : buildTimelineLines(state, textWidth);

  const effectiveHeight = Math.max(4, viewportHeight);
  const searchActive = Boolean(state.search?.active);
  const reserveBannerRow = searchActive || lines.length > effectiveHeight;
  const displayHeight = reserveBannerRow ? Math.max(3, effectiveHeight - 1) : effectiveHeight;
  const maxScroll = Math.max(0, lines.length - displayHeight);
  const prevAnchor = prevScrollAnchorRef.current;
  const rawOffset = Math.max(0, state.scrollOffset || 0);
  let adjustedOffset = rawOffset;
  if (
    !isEmpty &&
    rawOffset > 0 &&
    prevAnchor.scrollOffset > 0 &&
    prevAnchor.totalLines > 0 &&
    prevAnchor.textWidth === textWidth &&
    lines.length !== prevAnchor.totalLines
  ) {
    const deltaLines = lines.length - prevAnchor.totalLines;
    adjustedOffset = Math.max(maxScroll > 0 ? 1 : 0, Math.min(maxScroll, rawOffset + deltaLines));
  }
  const clampedOffset = Math.min(adjustedOffset, maxScroll);
  prevScrollAnchorRef.current = isEmpty
    ? { totalLines: 0, textWidth, scrollOffset: 0 }
    : { totalLines: lines.length, textWidth, scrollOffset: clampedOffset };

  if (isEmpty) {
    if (typeof onLayout === "function") {
      onLayout({
        entryLineOffsets,
        totalContentLines: 0,
        viewportHeight: effectiveHeight,
        displayHeight: effectiveHeight,
        maxScroll: 0,
        startIdx: 0,
        visibleClickTargets: [],
        liveSpinners: [],
        getPlainLines: () => [],
      });
    }
    return h(WelcomeScreen, { state, palette, width: contentWidth, height: Math.max(4, welcomeHeight ?? effectiveHeight) });
  }

  const searchQuery = String(state.search?.query || "");
  const searchMatches = searchQuery ? findTimelineMatches(lines.map(getTimelineLinePlainText), searchQuery) : [];
  const activeMatchIdx =
    searchMatches.length > 0 ? Math.min(Math.max(0, state.search?.matchIdx || 0), searchMatches.length - 1) : -1;
  const activeMatch = activeMatchIdx >= 0 ? searchMatches[activeMatchIdx] : null;

  const showUnreadBanner = Boolean(state.hasUnreadBelow && (state.scrollOffset || 0) > 0);
  const showScrollBanner = showUnreadBanner || clampedOffset > 0;
  const showBottomBanner = searchActive || showScrollBanner;
  const endIdx = Math.max(0, lines.length - clampedOffset);
  const startIdx = Math.max(0, endIdx - displayHeight);
  const visible = lines.slice(startIdx, endIdx);

  const liveSpinners = [];
  for (let i = 0; i < visible.length; i++) {
    const ls = visible[i]?.liveSpinner;
    if (ls) {
      liveSpinners.push({
        row: 4 + i,
        col: 2 + (ls.colOffset || 0),
        tone: ls.tone || "cyan",
      });
    }
  }

  if (typeof onLayout === "function") {
    onLayout({
      entryLineOffsets,
      totalContentLines: lines.length,
      viewportHeight: effectiveHeight,
      displayHeight,
      maxScroll,
      adjustedScrollOffset: clampedOffset,
      startIdx,
      visibleClickTargets: visible.map((l) => l?.clickTarget || null),
      liveSpinners,
      getPlainLines: () => lines.map(getTimelineLinePlainText),
    });
  }

  // Pre-render visible lines into a single ANSI text block to avoid 30-60 Yoga <Text> nodes per frame
  const selRange = normalizeSelectionRange(state.selection);
  const timelineText = visible
    .map((line, idx) => {
      const baseAnsi = renderTimelineLineAnsi(line, palette);
      const absRow = startIdx + idx;
      if (selRange && absRow >= selRange.startRow && absRow <= selRange.endRow) {
        const sc = absRow === selRange.startRow ? selRange.startCol : 0;
        const ec = absRow === selRange.endRow ? selRange.endCol : Infinity;
        return applySelectionHighlightAnsi(baseAnsi, sc, ec, palette);
      }
      if (activeMatch && activeMatch.row === absRow) {
        return applySelectionHighlightAnsi(baseAnsi, activeMatch.startCol, activeMatch.endCol, palette);
      }
      return baseAnsi;
    })
    .join("\n");

  // Vertical scrollbar thumb calculation when content overflows viewport
  let scrollbarText = null;
  if (maxScroll > 0 && visible.length > 0) {
    const trackLen = visible.length;
    const thumbSize = Math.max(1, Math.round((displayHeight / lines.length) * trackLen));
    const scrollRatio = (maxScroll - clampedOffset) / maxScroll; // 0 = top, 1 = bottom
    const thumbStart = Math.round(scrollRatio * Math.max(0, trackLen - thumbSize));
    const mode = palette?.mode || "truecolor";
    const thumbGlyph = styleAnsiSpan("┃", palette.indigo, false, false, mode);
    const trackGlyph = styleAnsiSpan("│", palette.border, false, true, mode);
    const sbLines = new Array(trackLen);
    for (let i = 0; i < trackLen; i++) {
      sbLines[i] = i >= thumbStart && i < thumbStart + thumbSize ? thumbGlyph : trackGlyph;
    }
    scrollbarText = sbLines.join("\n");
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
        { flexDirection: "column", flexGrow: 1, overflowX: "hidden" },
        h(Text, { wrap: "none" }, timelineText)
      ),
      scrollbarText
        ? h(
            Box,
            { flexDirection: "column", width: 1, marginLeft: 1, flexShrink: 0 },
            h(Text, null, scrollbarText)
          )
        : null
    ),
    showBottomBanner
      ? h(
          Box,
          { justifyContent: searchActive ? "flex-start" : "center" },
          searchActive
            ? h(
                Text,
                { color: palette.goldBright, bold: true },
                `Cari: ${searchQuery}▌  ${
                  searchQuery
                    ? searchMatches.length > 0
                      ? `(${activeMatchIdx + 1}/${searchMatches.length} · Enter/↓ lanjut · ↑ balik · Esc tutup)`
                      : "(tidak ditemukan · Esc tutup)"
                    : "(ketik kata kunci · Esc tutup)"
                }`
              )
            : state.hasUnreadBelow
              ? h(
                  Text,
                  { color: palette.goldBright, bold: true },
                  "↓ Ada pesan baru · tekan End / Ctrl+↓"
                )
              : h(
                  Text,
                  { color: palette.subtle || palette.muted },
                  `↕ Scroll ${scrollPct}% · Mouse / PgUp·PgDn / Shift+↑↓ · End/Ctrl+↓ ke bawah`
                )
        )
      : reserveBannerRow
        ? h(Box, { height: 1 }, h(Text, null, " "))
        : null
  );
}

export const Timeline = React.memo(
  TimelineBase,
  (prev, next) =>
    prev.renderKey !== undefined &&
    prev.renderKey === next.renderKey &&
    prev.palette === next.palette &&
    prev.contentWidth === next.contentWidth &&
    prev.viewportHeight === next.viewportHeight
);

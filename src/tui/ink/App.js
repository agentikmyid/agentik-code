import { execFileSync, execSync } from "node:child_process";
import { basename, dirname, isAbsolute, resolve } from "node:path";
import React, { useCallback, useEffect, useRef, useState } from "react";
import { Box, useApp, useInput, usePaste, useStdout, useWindowSize } from "ink";
import {
  buildSystemPrompt,
  hasProjectInstructions,
  readGitBranch,
  readGitBranchAsync,
  readGitChangedFiles,
  readGitChangedFilesAsync,
  runAgentTurn,
} from "../../agent.js";
import { fetchAvailableModels } from "../../client.js";
import {
  DEFAULT_MODEL,
  ENDPOINTS,
  loadSavedConfig,
  LOCAL_PROVIDER_PRESETS,
  parseLocalCommandArgs,
  resolveModelAlias,
  saveConfig,
  VERIFIED_MODELS,
  VERSION,
} from "../../config.js";
import { findLatestGeneratedImage, openFileInOsViewer } from "../../media.js";
import { buildInitPrompt, parseInitArgs } from "../../init.js";
import { createMcpManager, formatMcpStatusSummary, trustProjectMcp } from "../../mcp.js";
import {
  addMemoryEntry,
  clearMemoryScope,
  formatMemorySummary,
  loadMemoryEntries,
  removeMemoryEntry,
} from "../../memory.js";
import {
  appendPromptHistory,
  clearAllSessions,
  collectWorkspaceFiles,
  compactConversationWithLlm,
  createSessionId,
  createUndoManager,
  DEFAULT_AUTO_COMPACT_THRESHOLD,
  DEFAULT_AUTO_COMPACT_TOKEN_CAP,
  DEFAULT_AUTO_PRUNE_MIN_TOKENS,
  deleteSession,
  expandFileMentions,
  getAutoCompactTriggerTokens,
  getEffectiveAutoCompactCap,
  getLatestSessionSummary,
  getModelContextLimit,
  listSessions,
  listWorkspaceBrowserEntries,
  loadImageAttachment,
  loadPromptHistory,
  loadRecentWorkspaces,
  loadSession,
  parseContextSettingArg,
  recordRecentWorkspace,
  resolveResumedWorkspaceRoot,
  resolveWorkspaceTarget,
  saveSession,
} from "../../session.js";
import { checkForUpdates, DEFAULT_CHECK_INTERVAL_MS } from "../../update.js";
import { copyToClipboard } from "../console.js";
import {
  buildTrajectoryItems,
  extractCopyTarget,
  extractPartialJsonString,
  getConfirmOptions,
  getFileSuggestions,
  getSlashSuggestions,
  MAX_SLASH_SUGGESTIONS,
  resolveSlashEnter,
} from "../constants.js";
import { ConfirmBar } from "./ConfirmBar.js";
import { Header } from "./Header.js";
import { formatBusyFooterAnsiLine, formatTimelineSpinnersAnsi, InputBar } from "./InputBar.js";
import { buildHelpRows, buildTrajectoryView, getHelpScrollMetrics, HELP_TABS, ModalOverlay, toggleTrajectoryStep } from "./Modals.js";
import { Sidebar } from "./Sidebar.js";
import {
  buildBottomRowFillEscape,
  DEFAULT_ICON_MODE,
  DEFAULT_THEME,
  getInkPalette,
  resolveIconMode,
  resolveThemeName,
  THEME_PRESETS,
} from "./theme.js";
import {
  computeScrollOffsetForRow,
  DIFF_REVEAL_DURATION_MS,
  extractSelectedTimelineText,
  findTimelineMatches,
  pruneOldTimelinePayloads,
  Timeline,
  toggleTimelineClickTarget,
} from "./Timeline.js";

const h = React.createElement;

export const STREAM_BUMP_INTERVAL_MS = 150;
export const REASONING_BUMP_INTERVAL_MS = 650;
export const BUSY_SPINNER_INTERVAL_MS = 1000;
export const DIRECT_ANSI_SPINNER_INTERVAL_MS = 85;
export const TIMELINE_PHASE_SYNC_MS = 1000;
export const SMOOTH_SCROLL_FRAME_MS = 16;
export const WHEEL_STREAK_WINDOW_MS = 140;
export const REVEAL_SPINNER_INTERVAL_MS = 150;

export function computeSmoothScrollStep(current, target) {
  const diff = Math.round(Number(target) || 0) - Math.round(Number(current) || 0);
  if (diff === 0) return 0;
  const abs = Math.abs(diff);
  const step = abs <= 3 ? 1 : Math.min(abs, Math.max(2, Math.ceil(abs * 0.35)));
  return diff > 0 ? step : -step;
}

export function computeWheelScrollDelta(direction, streakCount = 0) {
  if (direction !== "up" && direction !== "down") return 0;
  const streak = Math.max(0, Math.floor(Number(streakCount) || 0));
  const magnitude = Math.min(8, 3 + Math.floor(streak / 2));
  return direction === "up" ? magnitude : -magnitude;
}

function hasActiveDiffReveal(timeline) {
  if (!Array.isArray(timeline) || timeline.length === 0) return false;
  const now = Date.now();
  for (let i = timeline.length - 1; i >= Math.max(0, timeline.length - 8); i--) {
    const e = timeline[i];
    if (
      e?.kind === "tool" &&
      e.status === "ok" &&
      (e.name === "edit_file" || e.name === "write_file") &&
      typeof e.completedAt === "number" &&
      now - e.completedAt < DIFF_REVEAL_DURATION_MS + 160
    ) {
      return true;
    }
  }
  return false;
}

export function collectWorkspaceGitDiff(workspaceRoot, rawArg = "") {
  const arg = String(rawArg || "").trim();
  const gitOpts = { cwd: workspaceRoot, encoding: "utf8", timeout: 5000, stdio: ["ignore", "pipe", "pipe"] };
  try {
    const statusRaw = execFileSync("git", ["status", "--short"], gitOpts).trim();
    let statArgs = ["diff", "--stat"];
    let diffArgs = ["diff"];
    let label = "git diff";

    if (arg === "staged" || arg === "--staged" || arg === "--cached") {
      statArgs = ["diff", "--staged", "--stat"];
      diffArgs = ["diff", "--staged"];
      label = "git diff --staged";
    } else if (arg) {
      statArgs = ["diff", "--stat", "--", arg];
      diffArgs = ["diff", "--", arg];
      label = `git diff -- ${arg}`;
    }

    let statText = execFileSync("git", statArgs, gitOpts).trim();
    let diffText = execFileSync("git", diffArgs, gitOpts).trim();

    if (!diffText && !arg) {
      const stagedStat = execFileSync("git", ["diff", "--staged", "--stat"], gitOpts).trim();
      const stagedDiff = execFileSync("git", ["diff", "--staged"], gitOpts).trim();
      if (stagedDiff) {
        statText = stagedStat;
        diffText = stagedDiff;
        label = "git diff --staged";
      }
    }

    const sections = [];
    if (statusRaw && !arg) sections.push(`Status:\n${statusRaw}`);
    if (statText) sections.push(`Ringkasan:\n${statText}`);
    if (diffText) sections.push(diffText);

    const fullDiff = sections.join("\n\n").slice(0, 12000);
    if (!fullDiff) {
      return { ok: true, hasChanges: false, label, preview: "", fullDiff: "" };
    }
    const previewLines = fullDiff.split(/\r?\n/).slice(0, 5).join("\n");
    return {
      ok: true,
      hasChanges: true,
      label,
      preview: previewLines,
      fullDiff,
    };
  } catch (err) {
    return { ok: false, hasChanges: false, error: err?.message || "git unavailable" };
  }
}

export function buildAutoCommitPrompt(statusText, statText = "") {
  const parts = [
    "Buatkan pesan commit Conventional Commits yang singkat dan akurat berdasarkan perubahan git saat ini, lalu jalankan `git add -A` dan `git commit -m \"...\"`.",
  ];
  if (statusText) parts.push(`Status saat ini:\n${statusText}`);
  if (statText) parts.push(`Diff stat:\n${statText}`);
  parts.push("Jika perlu konteks lebih detail sebelum menulis pesan commit, periksa `git diff` terlebih dahulu.");
  return parts.join("\n\n");
}

export function tryAutoAttachPastedImages(pastedText, workspaceRoot, pendingAttachments = []) {
  const raw = String(pastedText || "").trim();
  if (!raw) return { handled: false, attached: [], warnings: [] };

  const tokens = [];
  const tokenRe = /"([^"\r\n]+)"|'([^'\r\n]+)'|(\S+)/g;
  let match;
  while ((match = tokenRe.exec(raw)) !== null) {
    const candidate = (match[1] || match[2] || match[3] || "").trim();
    if (candidate) tokens.push(candidate);
  }
  if (tokens.length === 0 || tokens.length > 8) {
    return { handled: false, attached: [], warnings: [] };
  }

  const imageExtRe = /\.(?:png|jpe?g|webp|gif)$/i;
  if (!tokens.every((t) => imageExtRe.test(t))) {
    return { handled: false, attached: [], warnings: [] };
  }

  const loadedList = [];
  const warnings = [];
  for (const token of tokens) {
    const res = loadImageAttachment(token, workspaceRoot);
    if (res.ok) {
      loadedList.push(res);
    } else {
      warnings.push(res.error);
    }
  }
  if (loadedList.length === 0) {
    return { handled: false, attached: [], warnings };
  }

  const attached = [];
  let skippedLimit = 0;
  for (const res of loadedList) {
    const dupKey = process.platform === "win32" ? res.path.toLowerCase() : res.path;
    const exists = pendingAttachments.some(
      (a) => (process.platform === "win32" ? a.path.toLowerCase() : a.path) === dupKey
    );
    if (exists) {
      attached.push(res);
      continue;
    }
    if (pendingAttachments.length >= 4) {
      skippedLimit++;
      continue;
    }
    pendingAttachments.push({ path: res.path, label: res.label, size: res.size });
    attached.push(res);
  }
  return { handled: true, attached, skippedLimit, warnings };
}

export function resolveQueuedPromptsAfterTurn(
  queuedPrompts,
  { aborted = false, failed = false, forcedSteer = false, currentInput = "" } = {}
) {
  if (!Array.isArray(queuedPrompts) || queuedPrompts.length === 0) {
    return { action: "none" };
  }
  if ((aborted && !forcedSteer) || failed) {
    let restoredInput = null;
    if (!currentInput) {
      restoredInput = queuedPrompts.shift() || null;
    }
    const droppedCount = queuedPrompts.length;
    queuedPrompts.length = 0;
    return {
      action: "restore",
      reason: aborted ? "aborted" : "failed",
      restoredInput,
      droppedCount,
    };
  }
  const nextPrompt = queuedPrompts.shift() || "";
  return nextPrompt ? { action: "run", nextPrompt } : { action: "none" };
}

function getLatestPromptTokens(timeline) {
  if (!Array.isArray(timeline)) return 0;
  for (let i = timeline.length - 1; i >= 0; i--) {
    const pt = timeline[i]?.telemetry?.usage?.prompt_tokens;
    if (typeof pt === "number" && pt > 0) return pt;
  }
  return 0;
}

function estimateMessagesTokens(msgs) {
  let chars = 0;
  for (const m of msgs) {
    chars += typeof m.content === "string" ? m.content.length : JSON.stringify(m.content || "").length;
    if (m.tool_calls) chars += JSON.stringify(m.tool_calls).length;
  }
  return Math.ceil(chars / 4);
}

/**
 * Pure presentational Ink TUI view — renders the full Command Center layout
 * from a state snapshot (also used directly in unit tests).
 */
/**
 * On Windows, Ink v8 forces a full-screen erase (`\x1b[H\x1b[J`, bypassing
 * incrementalRendering and maxFps throttling) whenever outputHeight >= viewportRows.
 * Keeping the root frame 1 row shorter than the viewport unlocks Ink's flicker-free
 * line/char-diff incremental renderer while OSC 11 blends the spare bottom row.
 */
export function resolveRenderRows(rawRows, platform = process.platform) {
  const safeRows = Math.max(10, Number(rawRows) || 30);
  return platform === "win32" && safeRows > 12 ? safeRows - 1 : safeRows;
}

export function AgentikTuiView({ state, cols = 100, rows = 30, onLayout, onTrajectoryView, onHelpView }) {
  const previewTheme =
    state.modal === "themes"
      ? THEME_PRESETS[((state.modalIdx % THEME_PRESETS.length) + THEME_PRESETS.length) % THEME_PRESETS.length]?.id
      : null;
  const palette = getInkPalette(previewTheme || state.config?.theme || DEFAULT_THEME);
  const showSidebar = Boolean(state.sidebarOpen) && cols >= 104;
  const sidebarWidth = showSidebar ? 34 : 0;
  const contentWidth = Math.max(36, cols - sidebarWidth - 4);
  const inputLines = Math.max(1, String(state.input || "").split("\n").length);
  const confirmOptionCount = state.pendingConfirm ? getConfirmOptions(state.pendingConfirm).length : 0;
  const confirmHeight = state.pendingConfirm ? confirmOptionCount + 4 : 0;
  const isFocused = !state.modal && !state.pendingConfirm;
  const slashItems = isFocused ? getSlashSuggestions(state.input).slice(0, MAX_SLASH_SUGGESTIONS) : [];
  const filePopup = isFocused && slashItems.length === 0 ? getFileSuggestions(state) : { items: [] };
  const slashPopupCount = slashItems.length;
  const filePopupCount = filePopup.items.length;
  const popupHeight = slashPopupCount > 0 ? slashPopupCount + 2 : filePopupCount > 0 ? filePopupCount + 2 : 0;
  const headerHeight = 3;
  const queuedStripHeight = Array.isArray(state.queuedPrompts) && state.queuedPrompts.length > 0 ? 1 : 0;
  const attachStripHeight = Array.isArray(state.pendingAttachments) && state.pendingAttachments.length > 0 ? 1 : 0;
  const updateStripHeight = state.updateInfo?.latestVersion ? 1 : 0;
  const inputBoxHeight = Math.min(inputLines, 6) + 3 + queuedStripHeight + attachStripHeight + updateStripHeight;
  const bottomBarHeight = state.pendingConfirm ? confirmHeight : inputBoxHeight;
  const welcomeHeight = Math.max(5, rows - headerHeight - bottomBarHeight - popupHeight);
  const viewportHeight = Math.max(5, welcomeHeight - 2);

  const headerRenderKey = [
    state.config?.model || "",
    state.config?.icons || "",
    state.config?.autoApprove ? 1 : 0,
    state.config?.planMode ? 1 : 0,
    state.config?.verbose ? 1 : 0,
    state.gitBranch || "",
    state.workspaceName || "",
    state.sidebarOpen ? 1 : 0,
    state.collapsedBlocks ? 1 : 0,
    state.updateInfo?.latestVersion || "",
  ].join("|");

  const timelineArr = Array.isArray(state.timeline) ? state.timeline : [];
  const lastTl = timelineArr.length > 0 ? timelineArr[timelineArr.length - 1] : null;
  const stTools = Array.isArray(state.streamingTools) ? state.streamingTools : [];
  const stToolsSig = stTools.length > 0 ? stTools.map((t) => `${t.name}:${(t.rawArgs || "").length}`).join(",") : "";
  const sel = state.selection;
  const selSig = sel ? `${sel.anchorRow},${sel.anchorCol},${sel.focusRow},${sel.focusCol}` : "";
  const srch = state.search;
  const srchSig = srch ? `${srch.active ? 1 : 0}:${srch.query || ""}:${srch.activeMatchIdx ?? srch.matchIdx ?? 0}` : "";
  const revealingDiff = hasActiveDiffReveal(timelineArr);
  const timelineRenderKey = !state.modal
    ? [
        contentWidth,
        viewportHeight,
        state.scrollOffset || 0,
        state.hasUnreadBelow ? 1 : 0,
        state.collapsedBlocks ? 1 : 0,
        state.config?.verbose ? 1 : 0,
        state.config?.showThinking !== false ? 1 : 0,
        state.config?.icons || "",
        state.config?.model || "",
        state.busy ? 1 : 0,
        state.busy || revealingDiff ? state.spinnerFrame || 0 : 0,
        state.busy ? state.statusText || "" : "",
        state.busy ? state.currentStep || 0 : 0,
        state.pendingConfirm?.toolId || "",
        state.pendingConfirm?.showFullDiff ? 1 : 0,
        stToolsSig,
        selSig,
        srchSig,
        timelineArr.length,
        state.timelineVersion || 0,
        lastTl?.kind || "",
        lastTl?.status || "",
        lastTl?.streaming ? 1 : 0,
        lastTl?.text ? lastTl.text.length : 0,
        lastTl?.reasoning ? lastTl.reasoning.length : 0,
        lastTl?.liveOutput ? lastTl.liveOutput.length : 0,
        lastTl?.preview ? lastTl.preview.length : 0,
        lastTl?.telemetry ? 1 : 0,
        state.latestWorkspaceSession?.id || "",
      ].join("|")
    : "";
  const changed = Array.isArray(state.gitChangedFiles) ? state.gitChangedFiles : [];
  const usage = state.usageTotals || {};
  const sidebarHeight = Math.max(4, rows - headerHeight - bottomBarHeight);
  const sidebarRenderKey = showSidebar
    ? [
        state.config?.model || "",
        state.config?.icons || "",
        state.config?.planMode ? 1 : 0,
        Array.isArray(state.pendingAttachments) ? state.pendingAttachments.length : 0,
        state.hasAgentsMd ? 1 : 0,
        state.config?.autoMemory !== false ? 1 : 0,
        state.memoryCounts?.project || 0,
        state.memoryCounts?.global || 0,
        state.workspaceName || "",
        state.gitBranch || "",
        state.undoCount || 0,
        Array.isArray(state.workspaceFiles) ? state.workspaceFiles.length : 0,
        changed.length,
        changed
          .slice(0, 3)
          .map((c) => (typeof c === "string" ? c : `${c?.code || ""}:${c?.file || ""}`))
          .join(","),
        usage.total || 0,
        usage.prompt || 0,
        usage.completion || 0,
        usage.cached || 0,
        state.lastPromptTokens || 0,
        state.config?.autoCompact !== false ? 1 : 0,
        state.config?.autoCompactTokenLimit || 0,
        state.config?.autoCompactThreshold || 0.8,
        Array.isArray(state.timeline) ? state.timeline.length : 0,
        lastTl?.kind || "",
        lastTl?.status || "",
        lastTl?.reasoning ? 1 : 0,
      ].join("|")
    : "";

  const modalHeight = Math.max(8, rows - headerHeight - bottomBarHeight);
  const modalWidth = Math.max(36, cols - sidebarWidth);
  const busyElapsedKey =
    state.busy && state.busyStartedAt ? Math.max(0, Math.floor((Date.now() - state.busyStartedAt) / 1000)) : 0;
  const inputBarRenderKey = !state.pendingConfirm
    ? [
        cols,
        state.input || "",
        state.cursor || 0,
        state.modal ? 1 : 0,
        state.busy ? 1 : 0,
        state.busy ? state.spinnerFrame || 0 : 0,
        state.busy ? state.statusText || "" : "",
        busyElapsedKey,
        state.config?.model || "",
        lastTl?.kind === "assistant" ? lastTl.model || "" : "",
        state.toast || "",
        state.mouseMode ? 1 : 0,
        state.slashIdx || 0,
        state.fileIdx || 0,
        slashItems.length,
        filePopup.items.length,
        Array.isArray(state.queuedPrompts) ? state.queuedPrompts.length : 0,
        Array.isArray(state.pendingAttachments) ? state.pendingAttachments.map((a) => a?.name || "").join(",") : "",
        state.updateInfo?.latestVersion || "",
        state.config?.planMode ? 1 : 0,
        state.config?.autoApprove ? 1 : 0,
      ].join("|")
    : "";

  return h(
    Box,
    {
      flexDirection: "column",
      width: cols,
      height: rows,
      overflow: "hidden",
      backgroundColor: palette.bg,
    },
    h(Header, { state, palette, cols, showSidebar, renderKey: headerRenderKey }),
    h(
      Box,
      { flexDirection: "row", flexGrow: 1, flexShrink: 1, minHeight: 0, width: "100%", overflow: "hidden" },
      h(
        Box,
        { flexDirection: "column", flexGrow: 1, flexShrink: 1, minHeight: 0, overflow: "hidden" },
        state.modal
          ? h(ModalOverlay, { state, palette, modalHeight, modalWidth, onTrajectoryView, onHelpView })
          : h(Timeline, { state, palette, contentWidth, viewportHeight, welcomeHeight, onLayout, renderKey: timelineRenderKey })
      ),
      showSidebar
        ? h(Sidebar, { state, palette, height: sidebarHeight, renderKey: sidebarRenderKey })
        : null
    ),
    state.pendingConfirm
      ? h(ConfirmBar, { pendingConfirm: state.pendingConfirm, palette })
      : h(InputBar, { state, palette, slashItems, filePopup, renderKey: inputBarRenderKey })
  );
}

/**
 * Interactive Ink TUI application controller for Agentik Code.
 */
export function AgentikTuiApp({
  workspaceRoot: initialWorkspaceRoot,
  config,
  usageTotals,
  initialSession = null,
  mouseEmitter = null,
  onToggleMouseMode = null,
  onExitCode,
}) {
  const { exit } = useApp();
  const { stdout } = useStdout();
  const winSize = useWindowSize();
  const cols = winSize?.columns || process.stdout.columns || 100;
  const rawRows = winSize?.rows || process.stdout.rows || 30;
  const rows = resolveRenderRows(rawRows);
  const sizeRef = useRef({ cols, rows });
  sizeRef.current = { cols, rows };

  const workspaceRootRef = useRef(initialWorkspaceRoot);
  const undoManagerRef = useRef(null);
  if (!undoManagerRef.current) {
    undoManagerRef.current = createUndoManager(initialWorkspaceRoot);
  }
  const mcpManagerRef = useRef(null);
  const sessionIdRef = useRef(null);
  if (!sessionIdRef.current) {
    sessionIdRef.current = initialSession?.id || createSessionId();
  }
  const sessionTitleRef = useRef(initialSession?.title || "");
  const messagesRef = useRef(null);
  if (!messagesRef.current) {
    messagesRef.current = initialSession?.messages?.length
      ? initialSession.messages
      : [{ role: "system", content: buildSystemPrompt(initialWorkspaceRoot, { autoMemory: config.autoMemory !== false, memoryHome: config.memoryHome }) }];
  }

  const activeControllerRef = useRef(null);
  const forcedSteerRef = useRef(false);
  const toastTimerRef = useRef(null);
  const streamBumpTimerRef = useRef(null);
  const spinnerTimerRef = useRef(null);
  const postTurnTimerRef = useRef(null);
  const postTurnRefreshGenRef = useRef(0);
  const pendingSessionSaveRef = useRef(false);
  const lastBumpAtRef = useRef(0);
  const lastTimelineElapsedSecRef = useRef(-1);
  const lastIdleSigintRef = useRef(0);
  const cleanedUpRef = useRef(false);
  const trajectoryViewRef = useRef(null);
  const helpViewRef = useRef(null);
  const layoutRef = useRef({
    entryLineOffsets: new Map(),
    totalContentLines: 0,
    viewportHeight: 1,
    displayHeight: 1,
    maxScroll: 0,
    startIdx: 0,
    visibleClickTargets: [],
    liveSpinners: [],
    getPlainLines: () => [],
  });
  const draggingScrollbarRef = useRef(false);
  const selectionDragRef = useRef(null);

  const readMemoryCounts = (wsRoot, home) => {
    try {
      return {
        project: loadMemoryEntries("project", wsRoot, home).length,
        global: loadMemoryEntries("global", wsRoot, home).length,
      };
    } catch {
      return { project: 0, global: 0 };
    }
  };

  // Mutable state ref + tick counter for fast batched Ink re-renders
  const stateRef = useRef(null);
  if (!stateRef.current) {
    if (initialSession?.usageTotals) {
      usageTotals.prompt += initialSession.usageTotals.prompt || 0;
      usageTotals.completion += initialSession.usageTotals.completion || 0;
      usageTotals.total += initialSession.usageTotals.total || 0;
      usageTotals.cached = (usageTotals.cached || 0) + (initialSession.usageTotals.cached || 0);
    }
    stateRef.current = {
      workspaceRoot: initialWorkspaceRoot,
      workspaceName: basename(initialWorkspaceRoot) || initialWorkspaceRoot,
      gitBranch: readGitBranch(initialWorkspaceRoot),
      gitChangedFiles: readGitChangedFiles(initialWorkspaceRoot),
      workspaceFiles: collectWorkspaceFiles(initialWorkspaceRoot),
      hasAgentsMd: hasProjectInstructions(initialWorkspaceRoot),
      memoryCounts: readMemoryCounts(initialWorkspaceRoot, config.memoryHome),
      undoCount: 0,
      sidebarOpen: true,
      mouseMode: true,
      browseDir: initialWorkspaceRoot,
      workspaceBrowser: [],
      config,
      usageTotals,
      timeline: (() => {
        const tl = Array.isArray(initialSession?.timeline) ? [...initialSession.timeline] : [];
        pruneOldTimelinePayloads(tl);
        return tl;
      })(),
      timelineVersion: 0,
      input: "",
      cursor: 0,
      history: loadPromptHistory(),
      historyIdx: -1,
      draftInput: "",
      scrollOffset: 0,
      maxScroll: 0,
      hasUnreadBelow: false,
      lastPromptTokens: getLatestPromptTokens(initialSession?.timeline),
      collapsedBlocks: false,
      trajectoryPeek: false,
      trajectoryExpanded: [],
      trajectoryScroll: null,
    helpScroll: 0,
    helpTab: "all",
    helpFilter: "",
      busy: false,
      busyStartedAt: 0,
      stepStartedAt: 0,
      animatingUntil: 0,
      streamingTools: [],
      queuedPrompts: [],
      pendingAttachments: [],
      statusText: "",
      spinnerFrame: 0,
      modal: null,
      availableModels: [...VERIFIED_MODELS],
      modelsSynced: false,
      modelsLoading: false,
      modalIdx: Math.max(
        VERIFIED_MODELS.findIndex((m) => m.id === config.model),
        0
      ),
      sessionList: [],
      latestWorkspaceSession: (() => {
        if (initialSession) return null;
        try {
          return getLatestSessionSummary(initialWorkspaceRoot);
        } catch {
          return null;
        }
      })(),
      slashIdx: 0,
      fileIdx: 0,
      pendingConfirm: null,
      updateInfo: null,
      toast: initialSession ? `Melanjutkan sesi: ${initialSession.title || initialSession.id}` : "", 
    };
  }

  const [, setTick] = useState(0);
  const scheduleSpinnerTickRef = useRef(null);

  const bump = useCallback(() => {
    if (streamBumpTimerRef.current) {
      clearTimeout(streamBumpTimerRef.current);
      streamBumpTimerRef.current = null;
    }
    if (!cleanedUpRef.current) {
      const nowTs = Date.now();
      lastBumpAtRef.current = nowTs;
      const stNow = stateRef.current;
      const stepBaseTs = stNow?.stepStartedAt || stNow?.busyStartedAt || 0;
      lastTimelineElapsedSecRef.current =
        stNow?.busy && stepBaseTs ? Math.max(0, Math.floor((nowTs - stepBaseTs) / 1000)) : -1;
      setTick((t) => (t + 1) % 1_000_000);
      scheduleSpinnerTickRef.current?.();
    }
  }, []);

  const bumpStream = useCallback(
    (intervalMs = STREAM_BUMP_INTERVAL_MS) => {
      if (cleanedUpRef.current) return;
      const minGap = Math.max(STREAM_BUMP_INTERVAL_MS, Number(intervalMs) || STREAM_BUMP_INTERVAL_MS);
      const elapsed = Date.now() - lastBumpAtRef.current;
      if (elapsed >= minGap) {
        bump();
        return;
      }
      if (!streamBumpTimerRef.current) {
        streamBumpTimerRef.current = setTimeout(() => {
          streamBumpTimerRef.current = null;
          bump();
        }, Math.max(16, minGap - elapsed));
        streamBumpTimerRef.current.unref?.();
      }
    },
    [bump]
  );

  const scrollTimelineBy = useCallback(
    (delta) => {
      const st = stateRef.current;
      if (!st || cleanedUpRef.current || !delta) return;
      const maxScroll = layoutRef.current.maxScroll || 0;
      const current = st.scrollOffset || 0;
      const target = Math.max(0, Math.min(current + delta, maxScroll));
      if (target !== current) {
        st.scrollOffset = target;
        if (st.scrollOffset === 0) st.hasUnreadBelow = false;
        bump();
      }
    },
    [bump]
  );

  const showToast = useCallback(
    (msg, durationMs = 2600) => {
      stateRef.current.toast = msg;
      clearTimeout(toastTimerRef.current);
      toastTimerRef.current = setTimeout(() => {
        if (!cleanedUpRef.current) {
          stateRef.current.toast = "";
          bump();
        }
      }, durationMs);
      toastTimerRef.current.unref?.();
      bump();
    },
    [bump]
  );

  useEffect(() => {
    let cancelled = false;
    const mgr = createMcpManager({
      workspaceRoot: workspaceRootRef.current,
      extraServers: config.mcpServers,
    });
    mcpManagerRef.current = mgr;
    mgr
      .connectAll()
      .then((status) => {
        if (cancelled || cleanedUpRef.current || mcpManagerRef.current !== mgr) {
          if (cancelled || cleanedUpRef.current) mgr.closeAll().catch(() => {});
          return;
        }
        const okCount = status.servers.filter((s) => s.ok).length;
        if (okCount > 0) {
          showToast(`MCP terhubung: ${okCount} server (${status.tools.length} tool)`);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
      const active = mcpManagerRef.current;
      mcpManagerRef.current = null;
      if (active && active !== mgr) {
        active.closeAll().catch(() => {});
      }
      mgr.closeAll().catch(() => {});
    };
  }, [config.mcpServers, showToast]);

  const quit = useCallback(
    (code = 0) => {
      if (cleanedUpRef.current) return;
      cleanedUpRef.current = true;
      clearTimeout(toastTimerRef.current);
      clearTimeout(streamBumpTimerRef.current);
      streamBumpTimerRef.current = null;
      clearTimeout(spinnerTimerRef.current);
      spinnerTimerRef.current = null;
      clearTimeout(postTurnTimerRef.current);
      postTurnTimerRef.current = null;
      if (pendingSessionSaveRef.current) {
        pendingSessionSaveRef.current = false;
        try {
          saveSession({
            id: sessionIdRef.current,
            workspaceRoot: workspaceRootRef.current,
            model: config.model,
            title: sessionTitleRef.current,
            usageTotals,
            messages: messagesRef.current,
            timeline: stateRef.current?.timeline || [],
          });
        } catch {
          // ignore
        }
      }
      const activeMcp = mcpManagerRef.current;
      if (activeMcp) {
        mcpManagerRef.current = null;
        activeMcp.closeAll().catch(() => {});
      }
      if (activeControllerRef.current && !activeControllerRef.current.signal.aborted) {
        activeControllerRef.current.abort();
      }
      onExitCode?.(code);
      exit();
    },
    [config, exit, onExitCode, usageTotals]
  );

  // On-demand zero-Yoga spinner ticker:
  // - 0 wakeups when idle
  // - On real TTY during busy wait: writes 1-line Direct ANSI footer at 4 FPS without touching React/Yoga/Ink (~0% CPU)
  // - During brief 420ms diff reveal or non-TTY tests: falls back to low-CPU React bump()
  useEffect(() => {
    const scheduleNext = () => {
      const st = stateRef.current;
      if (!st || cleanedUpRef.current) return;
      const revealing = hasActiveDiffReveal(st.timeline);
      if (!st.busy && !revealing) {
        if (spinnerTimerRef.current) {
          clearTimeout(spinnerTimerRef.current);
          spinnerTimerRef.current = null;
        }
        return;
      }
      if (spinnerTimerRef.current) return;
      const useDirectAnsi = Boolean(!revealing && stdout?.isTTY && st.busy && !st.pendingConfirm);
      const delay = revealing
        ? REVEAL_SPINNER_INTERVAL_MS
        : useDirectAnsi
          ? DIRECT_ANSI_SPINNER_INTERVAL_MS
          : BUSY_SPINNER_INTERVAL_MS;
      spinnerTimerRef.current = setTimeout(() => {
        spinnerTimerRef.current = null;
        const cur = stateRef.current;
        if (!cur || cleanedUpRef.current) return;
        const stillRevealing = hasActiveDiffReveal(cur.timeline);
        if (!cur.busy && !stillRevealing) return;
        cur.spinnerFrame = (cur.spinnerFrame + 1) % 1000;
        if (!stillRevealing && stdout?.isTTY && cur.busy && !cur.pendingConfirm) {
          const nowTs = Date.now();
          const stepBaseTs = cur.stepStartedAt || cur.busyStartedAt || 0;
          const curElapsedSec = stepBaseTs
            ? Math.max(0, Math.floor((nowTs - stepBaseTs) / 1000))
            : -1;
          const secondFlipped = curElapsedSec >= 0 && curElapsedSec !== lastTimelineElapsedSecRef.current;
          if (secondFlipped || nowTs - lastBumpAtRef.current >= TIMELINE_PHASE_SYNC_MS) {
            bump();
            return;
          }
          try {
            const pal = getInkPalette(cur.config?.theme);
            const footerAnsi = formatBusyFooterAnsiLine(cur, pal, sizeRef.current.cols, sizeRef.current.rows);
            const timelineAnsi = !cur.modal
              ? formatTimelineSpinnersAnsi(layoutRef.current?.liveSpinners, cur.spinnerFrame, pal)
              : "";
            stdout.write(timelineAnsi ? `${footerAnsi}${timelineAnsi}` : footerAnsi);
          } catch {
            // ignore transient stream errors
          }
          scheduleNext();
          return;
        }
        if (stillRevealing || Date.now() - lastBumpAtRef.current >= STREAM_BUMP_INTERVAL_MS) {
          bump();
        } else {
          scheduleNext();
        }
      }, delay);
      spinnerTimerRef.current.unref?.();
    };
    scheduleSpinnerTickRef.current = scheduleNext;
    scheduleNext();
    return () => {
      scheduleSpinnerTickRef.current = null;
      clearTimeout(spinnerTimerRef.current);
      spinnerTimerRef.current = null;
    };
  }, [bump, stdout]);

  const getPickerModels = useCallback(() => {
    const list = stateRef.current?.availableModels;
    return Array.isArray(list) && list.length > 0 ? list : VERIFIED_MODELS;
  }, []);

  const syncAvailableModels = useCallback(() => {
    const st = stateRef.current;
    if (!st || cleanedUpRef.current || st.modelsLoading) return;
    if (!config?.baseUrl || (!config?.apiKey && !config?.isLocal)) return;
    st.modelsLoading = true;
    if (st.modal === "models") bump();
    fetchAvailableModels({
      baseUrl: config.baseUrl,
      apiKey: config.apiKey,
      isLocal: Boolean(config.isLocal),
      timeoutMs: 5000,
    })
      .then((res) => {
        if (cleanedUpRef.current) return;
        st.modelsLoading = false;
        if (res.ok && Array.isArray(res.models) && res.models.length > 0) {
          st.availableModels = res.models;
          st.modelsSynced = true;
          if (st.modal === "models") {
            st.modalIdx = Math.max(res.models.findIndex((m) => m.id === config.model), 0);
          }
          bump();
        } else if (st.modal === "models") {
          bump();
        }
      })
      .catch(() => {
        if (cleanedUpRef.current) return;
        st.modelsLoading = false;
        if (st.modal === "models") bump();
      });
  }, [bump, config]);

  // Background npm update notifier (on startup & periodically) + live /models sync sesuai paket API key
  useEffect(() => {
    syncAvailableModels();
    let notifiedVersion = "";
    const pollUpdate = () => {
      checkForUpdates()
        .then((info) => {
          if (cleanedUpRef.current) return;
          if (!info) return;
          stateRef.current.updateInfo = info;
          if (notifiedVersion !== info.latestVersion) {
            notifiedVersion = info.latestVersion;
            showToast(`Update tersedia: v${info.latestVersion} — jalankan "acode update" di terminal`, 8000);
          } else {
            bump();
          }
        })
        .catch(() => {});
    };
    pollUpdate();
    const updateTimer = setInterval(pollUpdate, DEFAULT_CHECK_INTERVAL_MS);
    updateTimer.unref?.();
    return () => {
      clearInterval(updateTimer);
      clearTimeout(toastTimerRef.current);
      clearTimeout(streamBumpTimerRef.current);
      streamBumpTimerRef.current = null;
      clearTimeout(spinnerTimerRef.current);
      spinnerTimerRef.current = null;
      clearTimeout(postTurnTimerRef.current);
      postTurnTimerRef.current = null;
    };
  }, [showToast]);

  const pushSystem = useCallback(
    (text, level = "info") => {
      const st = stateRef.current;
      st.timeline.push({ kind: "system", text, level });
      if (st.busy && st.scrollOffset > 0) {
        st.hasUnreadBelow = true;
      } else {
        st.scrollOffset = 0;
        st.hasUnreadBelow = false;
      }
      bump();
    },
    [bump]
  );

  const copyLatestOutput = useCallback(
    (mode = "all") => {
      const target = extractCopyTarget(stateRef.current.timeline, mode);
      if (!target) {
        showToast("Belum ada jawaban assistant untuk disalin.", 2600);
        return;
      }
      const res = copyToClipboard(target.text);
      if (res.ok) {
        const label = target.kind === "code" ? "Blok kode terakhir" : "Jawaban terakhir";
        showToast(`${label} disalin ke clipboard (${target.text.length} karakter).`, 2800);
      } else {
        showToast(`Gagal menyalin: ${res.error} (gunakan Shift+Drag)`, 3600);
      }
    },
    [showToast]
  );

  const openWorkspaceModal = useCallback(
    (startDir = workspaceRootRef.current) => {
      const st = stateRef.current;
      st.browseDir = startDir;
      st.workspaceBrowser = listWorkspaceBrowserEntries(
        startDir,
        workspaceRootRef.current,
        loadRecentWorkspaces()
      );
      st.modal = "workspace";
      st.modalIdx = 0;
      bump();
    },
    [bump]
  );

  const openTrajectoryModal = useCallback(() => {
    const st = stateRef.current;
    const items = buildTrajectoryItems(st.timeline);
    let lastTurnIdx = -1;
    for (let i = items.length - 1; i >= 0; i--) {
      if (items[i]?.kind === "turn") {
        lastTurnIdx = i;
        break;
      }
    }
    st.modal = "trajectory";
    st.modalIdx = lastTurnIdx >= 0 ? lastTurnIdx : Math.max(items.length - 1, 0);
    st.trajectoryPeek = false;
    st.trajectoryExpanded = [];
    st.trajectoryScroll = null;
    bump();
  }, [bump]);

  const toggleCollapsedBlocks = useCallback(() => {
    const st = stateRef.current;
    st.collapsedBlocks = !st.collapsedBlocks;
    if (Array.isArray(st.timeline)) {
      for (const entry of st.timeline) {
        if (!entry || typeof entry !== "object") continue;
        delete entry.thinkingExpanded;
        delete entry.showFullDiff;
        delete entry.diffHidden;
        delete entry.showFullOutput;
        delete entry.outputHidden;
      }
    }
    showToast(
      st.collapsedBlocks
        ? "Blok thinking & tool diringkas (klik item atau /collapse untuk buka)"
        : "Blok thinking & tool kembali ke tampilan standar",
      2600
    );
  }, [showToast]);

  const switchWorkspace = useCallback(
    (rawTarget) => {
      const st = stateRef.current;
      let nextRoot;
      try {
        nextRoot = resolveWorkspaceTarget(workspaceRootRef.current, rawTarget);
      } catch (err) {
        showToast(err.message, 3200);
        return false;
      }
      if (!nextRoot) return false;

      if (messagesRef.current.length > 1) {
        try {
          saveSession({
            id: sessionIdRef.current,
            workspaceRoot: workspaceRootRef.current,
            model: config.model,
            title: sessionTitleRef.current || basename(workspaceRootRef.current),
            usageTotals,
            messages: messagesRef.current,
            timeline: st.timeline,
          });
        } catch {
          // ignore
        }
      }

      workspaceRootRef.current = nextRoot;
      try {
        recordRecentWorkspace(nextRoot);
      } catch {
        // ignore
      }

      undoManagerRef.current = createUndoManager(nextRoot);
      sessionIdRef.current = createSessionId();
      sessionTitleRef.current = "";
      messagesRef.current.length = 0;
      messagesRef.current.push({ role: "system", content: buildSystemPrompt(nextRoot, { autoMemory: config.autoMemory !== false, memoryHome: config.memoryHome }) });

      st.workspaceRoot = nextRoot;
      st.workspaceName = basename(nextRoot) || nextRoot;
      st.gitBranch = readGitBranch(nextRoot);
      st.gitChangedFiles = readGitChangedFiles(nextRoot);
      st.workspaceFiles = collectWorkspaceFiles(nextRoot);
      st.hasAgentsMd = hasProjectInstructions(nextRoot);
      st.memoryCounts = readMemoryCounts(nextRoot, config.memoryHome);
      st.undoCount = 0;
      usageTotals.prompt = 0;
      usageTotals.completion = 0;
      usageTotals.total = 0;
      usageTotals.cached = 0;
      st.timeline = [];
      st.scrollOffset = 0;
      st.hasUnreadBelow = false;
      st.lastPromptTokens = 0;
      try {
        st.latestWorkspaceSession = getLatestSessionSummary(nextRoot);
      } catch {
        st.latestWorkspaceSession = null;
      }
      st.modal = null;
      showToast(`Workspace pindah ke: ${nextRoot}`, 3200);
      return true;
    },
    [config, showToast, usageTotals]
  );

  const applyLoadedSession = useCallback(
    (loaded) => {
      if (!loaded || !Array.isArray(loaded.messages) || loaded.messages.length === 0) return false;
      const st = stateRef.current;
      const resumedWs = resolveResumedWorkspaceRoot(workspaceRootRef.current, loaded);
      if (resumedWs.switched) {
        const nextRoot = resumedWs.workspaceRoot;
        workspaceRootRef.current = nextRoot;
        try {
          recordRecentWorkspace(nextRoot);
        } catch {
          // ignore
        }
        undoManagerRef.current = createUndoManager(nextRoot);
        st.workspaceRoot = nextRoot;
        st.workspaceName = basename(nextRoot) || nextRoot;
        st.browseDir = nextRoot;
        st.gitBranch = readGitBranch(nextRoot);
        st.gitChangedFiles = readGitChangedFiles(nextRoot);
        st.workspaceFiles = collectWorkspaceFiles(nextRoot);
        st.hasAgentsMd = hasProjectInstructions(nextRoot);
        st.memoryCounts = readMemoryCounts(nextRoot, config.memoryHome);
        st.undoCount = 0;
      }
      sessionIdRef.current = loaded.id;
      sessionTitleRef.current = loaded.title || "";
      messagesRef.current.length = 0;
      messagesRef.current.push(...loaded.messages);
      usageTotals.prompt = Number(loaded.usageTotals?.prompt) || 0;
      usageTotals.completion = Number(loaded.usageTotals?.completion) || 0;
      usageTotals.total = Number(loaded.usageTotals?.total) || 0;
      usageTotals.cached = Number(loaded.usageTotals?.cached) || 0;
      st.timeline = Array.isArray(loaded.timeline) ? [...loaded.timeline] : [];
      st.scrollOffset = 0;
      st.hasUnreadBelow = false;
      st.lastPromptTokens = getLatestPromptTokens(st.timeline);
      st.latestWorkspaceSession = null;
      if (loaded.model) config.model = loaded.model;
      const label = loaded.title || loaded.id;
      if (resumedWs.switched) {
        showToast(`Melanjutkan sesi: ${label} (workspace: ${basename(resumedWs.workspaceRoot)})`, 3600);
      } else if (resumedWs.missingOriginal) {
        showToast(`Melanjutkan sesi: ${label} (folder asli tidak ditemukan)`, 3600);
      } else {
        showToast(`Melanjutkan sesi: ${label}`);
      }
      return true;
    },
    [config, showToast, usageTotals]
  );

  const handleSlashCommand = useCallback(
    (rawInput) => {
      const st = stateRef.current;
      const trimmedInput = rawInput.trim();
      const firstSpace = trimmedInput.search(/\s/);
      const cmd = firstSpace === -1 ? trimmedInput : trimmedInput.slice(0, firstSpace);
      const arg = firstSpace === -1 ? "" : trimmedInput.slice(firstSpace).trim();
      const normalizedCmd = cmd.toLowerCase();

      if (st.busy && ["/cd", "/workspace", "/ws", "/sessions", "/undo", "/compact", "/clear", "/new"].includes(normalizedCmd)) {
        showToast(`Tunggu agent selesai (atau Ctrl+C) sebelum menjalankan ${normalizedCmd}`, 3000);
        return;
      }

      switch (normalizedCmd) {
        case "/exit":
        case "/quit":
          quit(0);
          return;
        case "/help":
          st.modal = "help";
          st.helpScroll = 0;
          st.helpTab = "all";
          st.helpFilter = "";
          bump();
          return;
        case "/models": {
          const list = getPickerModels();
          st.modal = "models";
          st.modalIdx = Math.max(list.findIndex((m) => m.id === config.model), 0);
          bump();
          if (!st.modelsSynced) syncAvailableModels();
          return;
        }
        case "/model":
          if (!arg) {
            const list = getPickerModels();
            st.modal = "models";
            st.modalIdx = Math.max(list.findIndex((m) => m.id === config.model), 0);
            bump();
            if (!st.modelsSynced) syncAvailableModels();
          } else {
            config.model = config.isLocal ? String(arg).trim() : resolveModelAlias(arg);
            try {
              if (config.isLocal && config.localProvider?.enabled) {
                config.localProvider = { ...config.localProvider, model: config.model };
                saveConfig({ localProvider: config.localProvider });
              } else {
                saveConfig({ model: config.model });
              }
            } catch {
              // ignore
            }
            if (st.timeline.length > 0) {
              pushSystem(`Model aktif diganti & disimpan sebagai default: ${config.model}`, "success");
            }
            showToast(`Model aktif & tersimpan: ${config.model}`);
          }
          return;
        case "/local": {
          const parsed = parseLocalCommandArgs(arg);
          if (parsed.action === "error") {
            pushSystem(parsed.error, "warn");
            return;
          }
          if (parsed.action === "status") {
            const modeLabel = config.isLocal
              ? `LOKAL (${config.localProvider?.name || "Custom"})`
              : "Agentik Cloud";
            const keyInfo = config.isLocal
              ? config.apiKey
                ? `dummy/custom (${config.apiKey})`
                : "tanpa Authorization header"
              : config.apiKey
                ? "terkonfigurasi"
                : "belum diisi";
            const presetLines = Object.values(LOCAL_PROVIDER_PRESETS)
              .map((p) => `  • /local ${p.id.padEnd(9)} → ${p.baseUrl}`)
              .join("\n");
            pushSystem(
              [
                `Provider aktif: ${modeLabel}`,
                `Base URL: ${config.baseUrl}`,
                `Model   : ${config.model}`,
                `API Key : ${keyInfo}`,
                "",
                "Preset cepat AI lokal (tanpa API key / dummy key):",
                presetLines,
                "  • /local <url> [model] [key|none]  → custom endpoint",
                "  • /local off                       → kembali ke Agentik Cloud",
              ].join("\n"),
              "info"
            );
            return;
          }
          if (parsed.action === "off") {
            const saved = loadSavedConfig();
            const nextLocal = { ...(saved.localProvider || config.localProvider || {}), enabled: false };
            try {
              saveConfig({ localProvider: nextLocal });
            } catch {
              // ignore
            }
            config.baseUrl = (saved.baseUrl || ENDPOINTS.openaiBaseUrl).replace(/\/+$/, "");
            config.apiKey = saved.apiKey || process.env.AGENTIK_API_KEY || "";
            config.model = resolveModelAlias(saved.model || DEFAULT_MODEL);
            config.isLocal = false;
            config.localProvider = nextLocal;
            st.availableModels = VERIFIED_MODELS;
            st.modelsSynced = false;
            bump();
            syncAvailableModels();
            const warnKey = !config.apiKey ? " (API Key Agentik belum diisi — jalankan acode login)" : "";
            pushSystem(`Kembali ke Agentik Cloud (${config.baseUrl}) · model: ${config.model}${warnKey}`, "success");
            showToast(`Provider: Agentik Cloud (${config.model})`);
            return;
          }

          showToast(`Menghubungkan ke ${parsed.name} (${parsed.baseUrl})...`, 3500);
          fetchAvailableModels({
            baseUrl: parsed.baseUrl,
            apiKey: parsed.apiKey,
            isLocal: true,
            timeoutMs: 4000,
          })
            .then((probe) => {
              if (cleanedUpRef.current) return;
              const nextModel =
                parsed.model ||
                (probe.ok && probe.models[0]?.id) ||
                config.localProvider?.model ||
                config.model;
              const nextLocal = {
                enabled: true,
                name: parsed.name,
                baseUrl: parsed.baseUrl,
                apiKey: parsed.apiKey,
                model: nextModel,
              };
              config.baseUrl = parsed.baseUrl;
              config.apiKey = parsed.apiKey;
              config.model = nextModel;
              config.isLocal = true;
              config.localProvider = nextLocal;
              try {
                saveConfig({ localProvider: nextLocal });
              } catch {
                // ignore
              }
              if (probe.ok && probe.models.length > 0) {
                st.availableModels = probe.models;
                st.modelsSynced = true;
                const sample = probe.models.slice(0, 5).map((m) => m.id).join(", ");
                pushSystem(
                  `AI Lokal aktif: ${parsed.name} (${parsed.baseUrl})\n` +
                    `Model aktif: ${nextModel} · ${probe.models.length} model terdeteksi (${sample}${probe.models.length > 5 ? ", ..." : ""})\n` +
                    `API Key Agentik tetap aman tersimpan. Tekan Ctrl+P (/model) untuk ganti model lokal, atau /local off untuk kembali ke Agentik.`,
                  "success"
                );
                showToast(`AI Lokal: ${parsed.name} (${nextModel})`);
              } else {
                st.availableModels = [];
                st.modelsSynced = false;
                pushSystem(
                  `AI Lokal disimpan: ${parsed.name} (${parsed.baseUrl}) · model: ${nextModel}\n` +
                    `Catatan: server belum merespons /models (${probe.error || "tidak terjangkau"}). Pastikan ${parsed.name} sudah berjalan, lalu ketik /model atau langsung kirim prompt.`,
                  "warn"
                );
                showToast(`AI Lokal disimpan (${parsed.name}) — server belum aktif`);
              }
              bump();
            })
            .catch((err) => {
              if (cleanedUpRef.current) return;
              pushSystem(`Gagal menghubungkan AI lokal: ${err?.message || err}`, "error");
              bump();
            });
          return;
        }
        case "/themes":
        case "/theme": {
          if (!arg) {
            const curTheme = resolveThemeName(config.theme) || DEFAULT_THEME;
            st.modal = "themes";
            st.modalIdx = Math.max(THEME_PRESETS.findIndex((t) => t.id === curTheme), 0);
            bump();
            return;
          }
          const resolved = resolveThemeName(arg);
          if (!resolved) {
            const names = THEME_PRESETS.map((t) => t.id).join(", ");
            pushSystem(`Tema tidak dikenal: ${arg}. Pilihan: ${names}`, "warn");
            return;
          }
          config.theme = resolved;
          try {
            saveConfig({ theme: resolved });
          } catch {
            // ignore
          }
          const preset = THEME_PRESETS.find((t) => t.id === resolved);
          const label = preset ? preset.label : resolved;
          if (st.timeline.length > 0) {
            pushSystem(`Tema TUI diganti & disimpan: ${label} (${resolved})`, "success");
          }
          showToast(`Tema aktif & tersimpan: ${label}`);
          return;
        }
        case "/icons":
        case "/icon": {
          const curMode = resolveIconMode(config.icons) || DEFAULT_ICON_MODE;
          const nextMode = !arg ? (curMode === "nerd" ? "unicode" : "nerd") : resolveIconMode(arg);
          if (!nextMode) {
            pushSystem(`Mode ikon tidak dikenal: ${arg}. Pilihan: unicode, nerd`, "warn");
            return;
          }
          config.icons = nextMode;
          try {
            saveConfig({ icons: nextMode });
          } catch {
            // ignore
          }
          const desc = nextMode === "nerd" ? "Nerd Fonts (butuh Nerd Font di terminal)" : "Unicode standar";
          if (st.timeline.length > 0) {
            pushSystem(`Mode ikon TUI diganti & disimpan: ${nextMode} — ${desc}`, "success");
          }
          showToast(`Ikon aktif & tersimpan: ${nextMode}`);
          bump();
          return;
        }
        case "/cd":
        case "/workspace":
        case "/ws":
          if (!arg) {
            openWorkspaceModal(workspaceRootRef.current);
          } else {
            switchWorkspace(arg);
          }
          return;
        case "/sessions": {
          const [subCmd = "", ...subRest] = arg.split(/\s+/).filter(Boolean);
          const subLower = subCmd.toLowerCase();
          if (subLower === "delete" || subLower === "del" || subLower === "rm") {
            const targetId = subRest.join("").trim();
            if (!targetId) {
              pushSystem("Gunakan: /sessions delete <id> (atau buka /sessions lalu tekan d untuk hapus).", "warn");
              return;
            }
            const res = deleteSession(targetId);
            if (res.deleted) {
              if (res.id === sessionIdRef.current) {
                sessionIdRef.current = createSessionId();
              }
              st.latestWorkspaceSession = getLatestSessionSummary(workspaceRootRef.current);
              pushSystem(`Sesi ${res.id} berhasil dihapus.`, "success");
            } else {
              pushSystem(`Sesi tidak ditemukan: ${targetId}`, "warn");
            }
            return;
          }
          if (subLower === "clear") {
            const res = clearAllSessions();
            sessionIdRef.current = createSessionId();
            st.latestWorkspaceSession = null;
            pushSystem(
              res.deletedCount > 0
                ? `Semua sesi tersimpan (${res.deletedCount}) berhasil dihapus.`
                : "Tidak ada sesi tersimpan untuk dihapus.",
              res.deletedCount > 0 ? "success" : "info"
            );
            return;
          }
          st.sessionList = listSessions(undefined, 15);
          st.modal = "sessions";
          st.modalIdx = 0;
          st.confirmDeleteAllSessions = false;
          bump();
          return;
        }
        case "/undo": {
          const undone = undoManagerRef.current.undoLast();
          st.undoCount = undoManagerRef.current.count();
          st.gitChangedFiles = readGitChangedFiles(workspaceRootRef.current);
          pushSystem(undone.message, undone.ok ? "success" : "warn");
          return;
        }
        case "/open": {
          const rawTarget = String(arg || "").trim().replace(/^["']|["']$/g, "");
          let targetPath = "";
          let displayLabel = "";
          if (rawTarget) {
            targetPath = isAbsolute(rawTarget)
              ? rawTarget
              : resolve(workspaceRootRef.current, rawTarget);
            displayLabel = rawTarget;
          } else {
            const latest = findLatestGeneratedImage(workspaceRootRef.current);
            if (!latest) {
              pushSystem("Belum ada gambar di folder generated-images/. Gunakan `/open <path>` untuk membuka file tertentu.", "warn");
              return;
            }
            targetPath = latest.full;
            displayLabel = latest.relativePath;
          }
          const opened = openFileInOsViewer(targetPath);
          if (opened.ok) {
            pushSystem(`🖼️ Membuka ${displayLabel} di viewer bawaan OS...`, "success");
          } else {
            pushSystem(`Gagal membuka file: ${opened.error}`, "warn");
          }
          return;
        }
        case "/rewind": {
          const rewound = undoManagerRef.current.rewindLastTurn();
          st.undoCount = undoManagerRef.current.count();
          st.gitChangedFiles = readGitChangedFiles(workspaceRootRef.current);
          pushSystem(rewound.message, rewound.ok ? "success" : "warn");
          return;
        }
        case "/plan":
          config.planMode = !config.planMode;
          pushSystem(
            config.planMode
              ? "Mode PLAN aktif (read-only) — agent hanya membaca kode & menyusun rencana tanpa mengedit file."
              : "Mode PLAN dimatikan — agent kembali bisa mengedit file & menjalankan command.",
            config.planMode ? "info" : "success"
          );
          bump();
          return;
        case "/init": {
          if (config.planMode) {
            pushSystem("Mode PLAN aktif (read-only). Matikan /plan terlebih dahulu agar /init dapat menulis AGENTS.md.", "warn");
            return;
          }
          const { force, extraInstructions } = parseInitArgs(arg);
          return buildInitPrompt(workspaceRootRef.current, { force, extraInstructions });
        }
        case "/attach": {
          if (!arg) {
            if (st.pendingAttachments.length === 0) {
              pushSystem(
                "Gunakan: /attach <path-foto> (bisa path absolut di folder lain, mis. D:\\Foto\\bug.png) atau drag-and-drop file ke terminal.",
                "info"
              );
            } else {
              pushSystem(
                `Gambar siap kirim (${st.pendingAttachments.length}): ${st.pendingAttachments.map((a) => a.path).join(", ")}\nKetik /attach clear untuk membatalkan.`,
                "info"
              );
            }
            return;
          }
          if (arg.toLowerCase() === "clear" || arg.toLowerCase() === "reset") {
            const prev = st.pendingAttachments.length;
            st.pendingAttachments = [];
            showToast(prev > 0 ? `${prev} lampiran gambar dibatalkan.` : "Tidak ada lampiran gambar.", 2200);
            return;
          }
          if (st.pendingAttachments.length >= 4) {
            pushSystem("Maksimal 4 gambar per pesan. Kirim pesan dulu atau ketik /attach clear.", "warn");
            return;
          }
          const res = loadImageAttachment(arg, workspaceRootRef.current);
          if (!res.ok) {
            pushSystem(res.error, "warn");
            return;
          }
          const dupKey = process.platform === "win32" ? res.path.toLowerCase() : res.path;
          const exists = st.pendingAttachments.some(
            (a) => (process.platform === "win32" ? a.path.toLowerCase() : a.path) === dupKey
          );
          if (!exists) {
            st.pendingAttachments.push({ path: res.path, label: res.label, size: res.size });
          }
          showToast(`Gambar dilampirkan: ${res.label} (${Math.max(1, Math.round(res.size / 1024))} KB)`, 2600);
          return;
        }
        case "/copy":
          copyLatestOutput(arg.toLowerCase() === "code" ? "code" : "all");
          return;
        case "/trajectory":
        case "/traj":
          openTrajectoryModal();
          return;
        case "/collapse":
          toggleCollapsedBlocks();
          return;
        case "/sidebar":
          st.sidebarOpen = !st.sidebarOpen;
          showToast(st.sidebarOpen ? "Sidebar kanan AKTIF (Ctrl+B)" : "Sidebar kanan DISEMBUNYIKAN (Ctrl+B)");
          return;
        case "/mouse":
          st.mouseMode = !st.mouseMode;
          draggingScrollbarRef.current = false;
          onToggleMouseMode?.(st.mouseMode);
          showToast(
            st.mouseMode
              ? "Mouse Scroll & Drag Slider AKTIF (tahan Shift untuk select/paste · /mouse matikan)"
              : "Mode Select & Klik Kanan Paste AKTIF (scroll pakai PgUp/PgDn · /mouse nyalakan)",
            4200
          );
          return;
        case "/compact": {
          if (st.busy) {
            showToast("Tunggu giliran aktif selesai sebelum /compact.", 2400);
            return;
          }
          st.busy = true;
          st.busyStartedAt = Date.now();
          st.stepStartedAt = st.busyStartedAt;
          st.statusText = "Meringkas riwayat percakapan via LLM...";
          bump();
          void (async () => {
            try {
              const res = await compactConversationWithLlm(messagesRef.current, 6, {
                focus: arg,
                baseUrl: config.baseUrl,
                apiKey: config.apiKey,
                model: config.compactModel || config.model,
              });
              if (res.usage) {
                st.usageTotals.prompt += res.usage.prompt_tokens || 0;
                st.usageTotals.completion += res.usage.completion_tokens || 0;
                st.usageTotals.total += res.usage.total_tokens || 0;
              }
              if (res.compacted) {
                st.lastPromptTokens = estimateMessagesTokens(messagesRef.current);
                const via = res.method === "llm" ? " via LLM" : " (heuristik)";
                pushSystem(
                  `Riwayat diringkas${via} (${res.removedCount} pesan lama di-compact, hemat ~${Math.round(res.savedChars / 4)} token).`,
                  "success"
                );
              } else {
                pushSystem("Riwayat percakapan masih singkat, belum perlu di-compact.", "info");
              }
            } finally {
              st.busy = false;
              st.statusText = "";
              bump();
            }
          })();
          return;
        }
        case "/remember": {
          const rawNote = String(arg || "").trim();
          if (!rawNote) {
            pushSystem("Format: /remember [global] <catatan yang ingin diingat>", "warn");
            return;
          }
          let scope = "project";
          let note = rawNote;
          if (/^global\s+/i.test(rawNote)) {
            scope = "global";
            note = rawNote.replace(/^global\s+/i, "").trim();
          }
          const res = addMemoryEntry({
            text: note,
            scope,
            category: scope === "global" ? "preference" : "note",
            workspaceRoot: workspaceRootRef.current,
            home: config.memoryHome,
          });
          if (!res.ok) {
            pushSystem(res.error, "warn");
            return;
          }
          if (messagesRef.current?.[0]?.role === "system") {
            messagesRef.current[0].content = buildSystemPrompt(workspaceRootRef.current, {
              autoMemory: config.autoMemory !== false,
              memoryHome: config.memoryHome,
            });
          }
          st.memoryCounts = readMemoryCounts(workspaceRootRef.current, config.memoryHome);
          const scopeLabel = scope === "global" ? "global" : "proyek";
          const verb = res.updated ? "diperbarui" : "disimpan";
          showToast(`🧠 Memori ${scopeLabel} ${verb}: ${res.entry.text.slice(0, 60)}`, 3200);
          pushSystem(`🧠 Memori ${scopeLabel} ${verb}: ${res.entry.text}`, "success");
          return;
        }
        case "/memory": {
          const rawArg = String(arg || "").trim();
          const refreshSysPrompt = () => {
            st.memoryCounts = readMemoryCounts(workspaceRootRef.current, config.memoryHome);
            if (messagesRef.current?.[0]?.role === "system") {
              messagesRef.current[0].content = buildSystemPrompt(workspaceRootRef.current, {
                autoMemory: config.autoMemory !== false,
                memoryHome: config.memoryHome,
              });
            }
          };
          if (!rawArg || rawArg.toLowerCase() === "status" || rawArg.toLowerCase() === "list") {
            pushSystem(
              formatMemorySummary(workspaceRootRef.current, { enabled: config.autoMemory !== false, home: config.memoryHome }),
              "info"
            );
            return;
          }
          const parts = rawArg.split(/\s+/);
          const sub = parts[0].toLowerCase();
          const rest = rawArg.slice(parts[0].length).trim();
          if (sub === "on" || sub === "enable") {
            config.autoMemory = true;
            saveConfig({ autoMemory: true }, config.memoryHome);
            refreshSysPrompt();
            showToast("🧠 Memori persisten otomatis DIAKTIFKAN", 2800);
            pushSystem("Memori persisten otomatis DIAKTIFKAN (otomatis + notif).", "success");
            return;
          }
          if (sub === "off" || sub === "disable") {
            config.autoMemory = false;
            saveConfig({ autoMemory: false }, config.memoryHome);
            refreshSysPrompt();
            showToast("Memori persisten otomatis DIMATIKAN", 2800);
            pushSystem("Memori persisten otomatis DIMATIKAN. Catatan lama tetap aman di disk.", "warn");
            return;
          }
          if (sub === "add" || sub === "save") {
            if (!rest) {
              pushSystem("Format: /memory add [global] <catatan>", "warn");
              return;
            }
            let scope = "project";
            let note = rest;
            if (/^global\s+/i.test(rest)) {
              scope = "global";
              note = rest.replace(/^global\s+/i, "").trim();
            }
            const res = addMemoryEntry({
              text: note,
              scope,
              category: scope === "global" ? "preference" : "note",
              workspaceRoot: workspaceRootRef.current,
              home: config.memoryHome,
            });
            if (!res.ok) {
              pushSystem(res.error, "warn");
              return;
            }
            refreshSysPrompt();
            const scopeLabel = scope === "global" ? "global" : "proyek";
            showToast(`🧠 Memori ${scopeLabel} disimpan: ${res.entry.text.slice(0, 60)}`, 3200);
            pushSystem(`🧠 Memori ${scopeLabel} disimpan: ${res.entry.text}`, "success");
            return;
          }
          if (sub === "del" || sub === "rm" || sub === "delete" || sub === "remove") {
            if (!rest) {
              pushSystem("Format: /memory del [global] <nomor|kata kunci>", "warn");
              return;
            }
            let scope = "project";
            let target = rest;
            if (/^global\s+/i.test(rest)) {
              scope = "global";
              target = rest.replace(/^global\s+/i, "").trim();
            } else if (/^project\s+/i.test(rest)) {
              target = rest.replace(/^project\s+/i, "").trim();
            }
            const isNum = /^\d+$/.test(target);
            const res = removeMemoryEntry({
              scope,
              index: isNum ? Number(target) : 0,
              query: isNum ? "" : target,
              workspaceRoot: workspaceRootRef.current,
              home: config.memoryHome,
            });
            if (!res.ok) {
              pushSystem(res.error, "warn");
              return;
            }
            refreshSysPrompt();
            const scopeLabel = scope === "global" ? "global" : "proyek";
            showToast(`🧠 Memori ${scopeLabel} dihapus`, 2600);
            pushSystem(`Memori ${scopeLabel} dihapus: ${res.removed.text}`, "success");
            return;
          }
          if (sub === "clear" || sub === "reset") {
            const targetScope = ["project", "global", "all"].includes(rest.toLowerCase()) ? rest.toLowerCase() : "project";
            const res = clearMemoryScope({ scope: targetScope, workspaceRoot: workspaceRootRef.current, home: config.memoryHome });
            refreshSysPrompt();
            showToast(`🧠 Memori (${targetScope}) dikosongkan (${res.clearedCount} catatan)`, 2800);
            pushSystem(`Memori (${targetScope}) dikosongkan (${res.clearedCount} catatan dihapus).`, "success");
            return;
          }
          pushSystem(
            "Subperintah /memory tidak dikenal. Gunakan: /memory, /memory on|off, /memory add [global] <teks>, /memory del [global] <no|kata>, /memory clear [project|global|all].",
            "warn"
          );
          return;
        }
        case "/context": {
          const parsed = parseContextSettingArg(arg);
          const describeCtx = () => {
            const modelLimit = getModelContextLimit(config.model);
            const cap = getEffectiveAutoCompactCap(config.model, config.autoCompactTokenLimit);
            const ratio =
              Number(config.autoCompactThreshold) >= 0.5 && Number(config.autoCompactThreshold) <= 0.95
                ? Number(config.autoCompactThreshold)
                : DEFAULT_AUTO_COMPACT_THRESHOLD;
            const triggerAt = getAutoCompactTriggerTokens(config.model, ratio, config.autoCompactTokenLimit);
            const pct = Math.round(ratio * 100);
            const capSrc = config.autoCompactTokenLimit > 0 ? "custom" : `default ${formatTokens(DEFAULT_AUTO_COMPACT_TOKEN_CAP)}`;
            const status = config.autoCompact !== false ? `AKTIF @${formatTokens(triggerAt)} (${pct}%)` : "NONAKTIF";
            return [
              `Konteks Aktif (${config.model}):`,
              `- Batas konteks cap: ${formatTokens(cap)} (${capSrc}; limit model ${formatTokens(modelLimit)})`,
              `- Auto-compact: ${status}`,
              `- Auto-prune batch: mulai ${formatTokens(DEFAULT_AUTO_PRUNE_MIN_TOKENS)}`,
              `Ubah: /context 200k · /context 300k · /context 85% · /context off · /context reset`,
            ].join("\n");
          };
          if (parsed.action === "invalid") {
            pushSystem(parsed.error, "warn");
            return;
          }
          if (parsed.action === "status") {
            pushSystem(describeCtx(), "info");
            return;
          }
          if (parsed.action === "limit") {
            config.autoCompactTokenLimit = parsed.value;
            saveConfig({ autoCompactTokenLimit: parsed.value });
            const triggerAt = getAutoCompactTriggerTokens(config.model, config.autoCompactThreshold, parsed.value);
            showToast(`Batas konteks: ${formatTokens(parsed.value)} (auto-compact @${formatTokens(triggerAt)})`, 3000);
            pushSystem(describeCtx(), "success");
            return;
          }
          if (parsed.action === "threshold") {
            config.autoCompactThreshold = parsed.value;
            saveConfig({ autoCompactThreshold: parsed.value });
            const triggerAt = getAutoCompactTriggerTokens(config.model, parsed.value, config.autoCompactTokenLimit);
            showToast(`Threshold auto-compact: ${Math.round(parsed.value * 100)}% (@${formatTokens(triggerAt)})`, 3000);
            pushSystem(describeCtx(), "success");
            return;
          }
          if (parsed.action === "toggle") {
            config.autoCompact = parsed.enabled;
            saveConfig({ autoCompact: parsed.enabled });
            showToast(parsed.enabled ? "Auto-compact DIAKTIFKAN" : "Auto-compact DIMATIKAN", 2600);
            pushSystem(describeCtx(), parsed.enabled ? "success" : "warn");
            return;
          }
          if (parsed.action === "reset") {
            config.autoCompactTokenLimit = 0;
            config.autoCompactThreshold = DEFAULT_AUTO_COMPACT_THRESHOLD;
            config.autoCompact = true;
            saveConfig({ autoCompactTokenLimit: 0, autoCompactThreshold: DEFAULT_AUTO_COMPACT_THRESHOLD, autoCompact: true });
            showToast(`Pengaturan konteks direset ke default (${formatTokens(DEFAULT_AUTO_COMPACT_TOKEN_CAP)}).`, 2800);
            pushSystem(describeCtx(), "success");
            return;
          }
          return;
        }
        case "/verbose":
          config.verbose = !config.verbose;
          if (st.timeline.length > 0) {
            pushSystem(
              config.verbose
                ? "Mode VERBOSE aktif — menampilkan latency ms, token per step, argumen & output tool lengkap."
                : "Mode VERBOSE dimatikan — kembali ke tampilan ringkas.",
              "info"
            );
          }
          showToast(config.verbose ? "Mode VERBOSE AKTIF" : "Mode VERBOSE dimatikan");
          return;
        case "/auto":
          config.autoApprove = !config.autoApprove;
          pushSystem(
            config.autoApprove
              ? "Mode AUTO-APPROVE aktif — edit & command berjalan otomatis."
              : "Mode SAFE aktif — meminta konfirmasi sebelum edit & command.",
            config.autoApprove ? "warn" : "success"
          );
          return;
        case "/thinking":
          config.showThinking = !config.showThinking;
          pushSystem(
            config.showThinking
              ? "Tampilan thinking/reasoning model AKTIF."
              : "Tampilan thinking/reasoning model DISEMBUNYIKAN.",
            "info"
          );
          return;
        case "/tokens": {
          const cachedNote =
            usageTotals.cached > 0
              ? `, cached=${usageTotals.cached} (hemat ${Math.round(usageTotals.cached * 0.5)} / -50%)`
              : "";
          pushSystem(
            `Pemakaian token sesi: prompt=${usageTotals.prompt}, completion=${usageTotals.completion}, total=${usageTotals.total}${cachedNote}`,
            "info"
          );
          return;
        }
        case "/mcp": {
          const sub = arg.trim().toLowerCase();
          if (sub === "trust" || sub === "approve") {
            const ok = trustProjectMcp(workspaceRootRef.current);
            if (!ok) {
              pushSystem("Tidak ada konfigurasi MCP proyek (.mcp.json / .agentik/mcp.json) di workspace ini.", "info");
              return;
            }
            pushSystem("Konfigurasi MCP proyek disetujui. Menghubungkan ulang MCP servers...", "info");
          }
          if (sub === "trust" || sub === "approve" || sub === "reload" || sub === "reconnect") {
            const prev = mcpManagerRef.current;
            const nextMgr = createMcpManager({
              workspaceRoot: workspaceRootRef.current,
              extraServers: config.mcpServers,
            });
            mcpManagerRef.current = nextMgr;
            if (sub !== "trust" && sub !== "approve") {
              pushSystem("Menghubungkan ulang MCP servers...", "info");
            }
            Promise.resolve(prev?.closeAll?.())
              .catch(() => {})
              .then(() => {
                if (cleanedUpRef.current || mcpManagerRef.current !== nextMgr) return null;
                return nextMgr.connectAll();
              })
              .then((status) => {
                if (!status) return;
                if (cleanedUpRef.current || mcpManagerRef.current !== nextMgr) {
                  nextMgr.closeAll().catch(() => {});
                  return;
                }
                pushSystem(formatMcpStatusSummary(status), "info");
              })
              .catch((err) => {
                if (cleanedUpRef.current || mcpManagerRef.current !== nextMgr) return;
                pushSystem(`Gagal reload MCP: ${err?.message || String(err)}`, "error");
              });
            return;
          }
          const status = mcpManagerRef.current?.getStatus?.() || { servers: [], tools: [] };
          pushSystem(formatMcpStatusSummary(status), "info");
          return;
        }
        case "/diff": {
          const diffRes = collectWorkspaceGitDiff(workspaceRootRef.current, arg);
          if (!diffRes.ok) {
            pushSystem("(bukan repositori git atau git tidak tersedia)", "warn");
            return;
          }
          if (!diffRes.hasChanges) {
            pushSystem("(belum ada perubahan git)", "info");
            return;
          }
          st.timeline.push({
            kind: "tool",
            id: `git-diff-${Date.now()}`,
            name: "run_command",
            summary: `run_command(${diffRes.label})`,
            status: "ok",
            durationMs: 0,
            preview: diffRes.preview,
            fullPreview: diffRes.fullDiff,
          });
          st.scrollOffset = 0;
          st.hasUnreadBelow = false;
          bump();
          return;
        }
        case "/commit": {
          const gitOpts = {
            cwd: workspaceRootRef.current,
            encoding: "utf8",
            timeout: 8000,
            stdio: ["ignore", "pipe", "pipe"],
          };
          let statusText = "";
          try {
            statusText = execFileSync("git", ["status", "--short"], gitOpts).trim();
          } catch {
            pushSystem("(bukan repositori git atau git tidak tersedia)", "warn");
            return;
          }
          if (!statusText) {
            pushSystem("(tidak ada perubahan git untuk di-commit)", "info");
            return;
          }
          if (arg) {
            try {
              execFileSync("git", ["add", "-A"], gitOpts);
              const commitOut = execFileSync("git", ["commit", "-m", arg], gitOpts).trim();
              st.gitBranch = readGitBranch(workspaceRootRef.current);
              st.gitChangedFiles = readGitChangedFiles(workspaceRootRef.current);
              pushSystem(commitOut || `Committed: ${arg}`, "success");
              showToast("Perubahan berhasil di-commit.", 2600);
            } catch (err) {
              const errMsg = String(err?.stderr || err?.stdout || err?.message || "gagal commit").trim();
              pushSystem(`Gagal commit: ${errMsg.split(/\r?\n/).slice(0, 4).join(" | ")}`, "error");
            }
            return;
          }
          let statText = "";
          try {
            const unstaged = execFileSync("git", ["diff", "--stat"], gitOpts).trim();
            const staged = execFileSync("git", ["diff", "--staged", "--stat"], gitOpts).trim();
            statText = [staged, unstaged].filter(Boolean).join("\n");
          } catch {
            // ignore
          }
          return buildAutoCommitPrompt(statusText, statText);
        }
        case "/find": {
          const query = arg.trim();
          const plainLines = typeof layoutRef.current.getPlainLines === "function" ? layoutRef.current.getPlainLines() : [];
          if (plainLines.length === 0) {
            showToast("Timeline masih kosong.", 1800);
            return;
          }
          const matches = query ? findTimelineMatches(plainLines, query) : [];
          const matchIdx = matches.length > 0 ? matches.length - 1 : 0;
          st.search = { active: true, query, matchIdx };
          if (matches.length > 0) {
            const viewH = Math.max(3, (layoutRef.current.viewportHeight || 20) - 1);
            st.scrollOffset = computeScrollOffsetForRow(matches[matchIdx].row, plainLines.length, viewH);
            st.hasUnreadBelow = false;
            showToast(`Ditemukan ${matches.length} cocok untuk "${query}" (Enter/↓ lanjut · ↑ balik · Esc tutup)`, 2800);
          } else if (query) {
            showToast(`Tidak ditemukan: "${query}"`, 2200);
          }
          bump();
          return;
        }
        case "/clear":
          st.search = null;
          st.timeline = [];
          st.scrollOffset = 0;
          st.hasUnreadBelow = false;
          pushSystem("Layar dibersihkan — konteks percakapan masih aktif. Ketik /new untuk sesi baru.");
          showToast("Layar dibersihkan (konteks masih aktif).");
          return;
        case "/new":
          st.search = null;
          messagesRef.current.length = 1;
          sessionIdRef.current = createSessionId();
          sessionTitleRef.current = "";
          st.timeline = [];
          st.scrollOffset = 0;
          st.hasUnreadBelow = false;
          st.lastPromptTokens = 0;
          st.pendingAttachments = [];
          usageTotals.prompt = 0;
          usageTotals.completion = 0;
          usageTotals.total = 0;
          usageTotals.cached = 0;
          try {
            st.latestWorkspaceSession = getLatestSessionSummary(workspaceRootRef.current);
          } catch {
            st.latestWorkspaceSession = null;
          }
          st.workspaceFiles = collectWorkspaceFiles(workspaceRootRef.current);
          st.hasAgentsMd = hasProjectInstructions(workspaceRootRef.current);
          showToast("Sesi baru dimulai (konteks & token di-reset).");
          return;
        default:
          showToast(`Slash command tidak dikenal: ${cmd} (ketik /help)`);
      }
    },
    [
      bump,
      config,
      copyLatestOutput,
      openTrajectoryModal,
      openWorkspaceModal,
      pushSystem,
      quit,
      showToast,
      switchWorkspace,
      toggleCollapsedBlocks,
      usageTotals,
    ]
  );

  const confirmAction = useCallback(
    (toolName, args, opts = {}) => {
      const st = stateRef.current;
      return new Promise((resolve, reject) => {
        const toolEntry = st.timeline.find((e) => e.kind === "tool" && e.id === opts.id);
        if (toolEntry) toolEntry.status = "confirm";
        st.scrollOffset = 0;

        const onAbort = () => {
          st.pendingConfirm = null;
          bump();
          const err = new Error("Dibatalkan oleh user.");
          err.name = "AbortError";
          reject(err);
        };

        if (opts.signal?.aborted) {
          onAbort();
          return;
        }
        opts.signal?.addEventListener("abort", onAbort, { once: true });

        st.pendingConfirm = {
          toolId: opts.id,
          toolName,
          args,
          summary: opts.summary || toolName,
          dangerous: Boolean(opts.dangerous),
          commandPrefix: opts.commandPrefix || "",
          selectedIdx: 0,
          showFullDiff: false,
          toggleDiff: () => {
            if (!st.pendingConfirm) return;
            const next = !st.pendingConfirm.showFullDiff;
            st.pendingConfirm.showFullDiff = next;
            if (toolEntry) toolEntry.showFullDiff = next;
            st.scrollOffset = 0;
            st.hasUnreadBelow = false;
            showToast(next ? "Menampilkan diff penuh (PgUp/Dn untuk scroll)." : "Diff diringkas kembali.", 2400);
          },
          resolve: (decision) => {
            opts.signal?.removeEventListener("abort", onAbort);
            st.pendingConfirm = null;
            if (
              toolEntry &&
              (decision === true || decision === "always" || decision === "always_edits" || decision === "always_prefix")
            ) {
              toolEntry.status = "running";
            }
            bump();
            resolve(decision);
          },
          cancel: () => {
            opts.signal?.removeEventListener("abort", onAbort);
            st.pendingConfirm = null;
            if (activeControllerRef.current && !activeControllerRef.current.signal.aborted) {
              activeControllerRef.current.abort();
            }
            bump();
            const err = new Error("Dibatalkan oleh user.");
            err.name = "AbortError";
            reject(err);
          },
        };
        bump();
      });
    },
    [bump, showToast]
  );

  const submitPrompt = useCallback(
    async (text) => {
      const st = stateRef.current;
      const trimmed = text.trim();
      if (!trimmed) return;

      st.history.push(text);
      try {
        appendPromptHistory(trimmed);
      } catch {
        // ignore
      }
      st.historyIdx = -1;
      st.draftInput = "";
      st.input = "";
      st.cursor = 0;
      st.slashIdx = 0;
      st.fileIdx = 0;

      let effectivePrompt = trimmed;
      const isInitCmd = /^\/init(?:\s|$)/i.test(trimmed);
      if (trimmed.startsWith("/")) {
        const delegatedPrompt = handleSlashCommand(trimmed);
        if (!delegatedPrompt) return;
        effectivePrompt = delegatedPrompt;
      }

      if (st.busy) {
        st.queuedPrompts.push(effectivePrompt);
        showToast(
          `Masuk antrian (#${st.queuedPrompts.length}) — masuk di langkah berikutnya · Alt+Enter paksa sekarang · Esc tarik`,
          3200
        );
        return;
      }

      const queuedImages = st.pendingAttachments.map((a) => a.path);
      st.pendingAttachments = [];
      const expanded = expandFileMentions(effectivePrompt, workspaceRootRef.current, queuedImages);
      if (expanded.warnings?.length > 0) {
        showToast(expanded.warnings[0], 3500);
      }
      if (!sessionTitleRef.current) {
        sessionTitleRef.current = trimmed.split(/\r?\n/)[0].slice(0, 60);
      }

      st.timeline.push({ kind: "user", text: trimmed, attached: expanded.attached });
      st.scrollOffset = 0;
      st.hasUnreadBelow = false;
      st.busy = true;
      st.busyStartedAt = Date.now();
      st.stepStartedAt = st.busyStartedAt;
      st.currentStep = 0;
      st.statusText = `Menghubungi ${config.model}...`;
      bump();

      messagesRef.current.push({ role: "user", content: expanded.content });
      activeControllerRef.current = new AbortController();

      let currentAssistant = null;
      const toolEntries = new Map();
      let wasAborted = false;
      let turnFailed = false;

      try {
        await runAgentTurn({
          workspaceRoot: workspaceRootRef.current,
          messages: messagesRef.current,
          config,
          usageTotals,
          confirmAction,
          undoManager: undoManagerRef.current,
          mcpManager: mcpManagerRef.current,
          signal: activeControllerRef.current.signal,
          consumeSteerPrompts: () => {
            if (!Array.isArray(st.queuedPrompts) || st.queuedPrompts.length === 0) return [];
            const pending = st.queuedPrompts.splice(0, st.queuedPrompts.length);
            const items = [];
            for (const promptText of pending) {
              const expandedSteer = expandFileMentions(promptText, workspaceRootRef.current, []);
              if (expandedSteer.warnings?.length > 0) {
                showToast(expandedSteer.warnings[0], 3500);
              }
              items.push({
                text: promptText,
                content: expandedSteer.content,
                attached: expandedSteer.attached,
              });
            }
            return items;
          },
          io: { log: () => {}, error: () => {}, write: () => {} },
          onEvent: (ev) => {
            let isHighFreqDelta = false;
            let highFreqIntervalMs = 0;
            let skipRender = false;
            switch (ev.type) {
              case "step_start": {
                const stepNow = Date.now();
                st.currentStep = ev.step || (st.currentStep || 0) + 1;
                st.stepStartedAt = stepNow;
                currentAssistant = {
                  kind: "assistant",
                  step: st.currentStep,
                  startedAt: stepNow,
                  model: ev.model || config.model,
                  reasoning: "",
                  text: "",
                  streaming: true,
                };
                st.streamingTools = [];
                if (config.verbose) {
                  st.timeline.push(currentAssistant);
                }
                st.statusText = `Menunggu ${ev.model}...`;
                break;
              }
              case "retry":
                st.statusText = `Koneksi/limit (${ev.reason}), coba ulang ${ev.attempt}/${ev.maxRetries}...`;
                break;
              case "premature_retry":
                if (ev.reason !== "truncated_length" && currentAssistant) {
                  const idx = st.timeline.lastIndexOf(currentAssistant);
                  if (idx !== -1) st.timeline.splice(idx, 1);
                  currentAssistant = null;
                }
                st.statusText = `Respons terhenti dini (${ev.label}), lanjut otomatis ${ev.attempt}/${ev.maxRetries}...`;
                pushSystem(`↻ Respons terhenti dini (${ev.label}), lanjut otomatis (${ev.attempt}/${ev.maxRetries})...`, "info");
                break;
              case "reasoning_delta": {
                isHighFreqDelta = true;
                const thinkingStatus = `${config.model} sedang berpikir...`;
                const statusChanged = st.statusText !== thinkingStatus;
                if (currentAssistant) {
                  if (!st.timeline.includes(currentAssistant)) st.timeline.push(currentAssistant);
                  currentAssistant.reasoning += ev.chunk;
                  st.statusText = thinkingStatus;
                  if (st.scrollOffset > 0) st.hasUnreadBelow = true;
                }
                if (config.showThinking === false && !statusChanged) {
                  skipRender = true;
                } else {
                  highFreqIntervalMs = REASONING_BUMP_INTERVAL_MS;
                }
                break;
              }
              case "text_delta":
                isHighFreqDelta = true;
                if (currentAssistant) {
                  if (!st.timeline.includes(currentAssistant)) st.timeline.push(currentAssistant);
                  currentAssistant.text += ev.chunk;
                  st.statusText = `${config.model} menulis jawaban...`;
                  if (st.scrollOffset > 0) st.hasUnreadBelow = true;
                }
                break;
              case "tool_call_delta": {
                isHighFreqDelta = true;
                if (!Array.isArray(st.streamingTools)) st.streamingTools = [];
                let targetTool = st.streamingTools.find((t) => t.index === ev.index);
                if (targetTool) {
                  if (ev.id) targetTool.id = ev.id;
                  if (ev.name) targetTool.name = ev.name;
                  targetTool.rawArgs = ev.argumentsSoFar ?? targetTool.rawArgs;
                } else {
                  targetTool = {
                    index: ev.index,
                    id: ev.id,
                    name: ev.name || "tool",
                    rawArgs: ev.argumentsSoFar || "",
                    cachedPath: "",
                    startedAt: Date.now(),
                  };
                  st.streamingTools.push(targetTool);
                }
                const tName = ev.name || targetTool.name || "tool";
                if (!targetTool.cachedPath && tName !== "run_command" && ev.argumentsSoFar) {
                  const len = ev.argumentsSoFar.length;
                  if (len <= 512 || (ev.argumentsChunk && (ev.argumentsChunk.includes("path") || len - (targetTool.lastPathScanLen || 0) >= 2048))) {
                    targetTool.lastPathScanLen = len;
                    const parsedPath = extractPartialJsonString(ev.argumentsSoFar, "path");
                    if (parsedPath?.complete && parsedPath.value) {
                      targetTool.cachedPath = parsedPath.value;
                    } else if (parsedPath?.value) {
                      targetTool.cachedPath = "";
                    }
                  }
                }
                const tPath =
                  targetTool.cachedPath ||
                  (ev.argumentsSoFar && ev.argumentsSoFar.length < 256
                    ? extractPartialJsonString(ev.argumentsSoFar, "path")?.value || ""
                    : "");
                if (tName === "write_file") {
                  st.statusText = tPath ? `Menulis kode ${tPath}...` : "Menulis kode...";
                } else if (tName === "edit_file") {
                  st.statusText = tPath ? `Mengedit kode ${tPath}...` : "Mengedit kode...";
                } else if (tName === "run_command") {
                  st.statusText = "Menyiapkan perintah shell...";
                } else {
                  st.statusText = tPath ? `Menyiapkan ${tName} (${tPath})...` : `Menyiapkan ${tName}...`;
                }
                if (st.scrollOffset > 0) st.hasUnreadBelow = true;
                break;
              }
              case "assistant_done":
                st.streamingTools = [];
                if (ev.usage?.prompt_tokens > 0) {
                  st.lastPromptTokens = ev.usage.prompt_tokens;
                }
                if (currentAssistant) {
                  if (Array.isArray(ev.savedImages) && ev.savedImages.length > 0 && typeof ev.content === "string") {
                    currentAssistant.text = ev.content;
                    if (!st.timeline.includes(currentAssistant)) {
                      st.timeline.push(currentAssistant);
                    }
                  }
                  currentAssistant.streaming = false;
                  currentAssistant.telemetry = {
                    step: ev.step,
                    model: ev.model,
                    durationMs: ev.durationMs,
                    usage: ev.usage,
                  };
                  if (!st.timeline.includes(currentAssistant) && config.verbose) {
                    st.timeline.push(currentAssistant);
                  }
                  st.timelineVersion = (st.timelineVersion || 0) + 1;
                }
                currentAssistant = null;
                break;
              case "tool_start": {
                st.streamingTools = [];
                const entry = {
                  kind: "tool",
                  id: ev.id,
                  name: ev.name,
                  args: ev.args,
                  summary: ev.summary,
                  previousContent: ev.previousContent ?? null,
                  status: "running",
                  startedAt: Date.now(),
                  liveOutput: "",
                  preview: "",
                  fullPreview: "",
                  durationMs: undefined,
                };
                toolEntries.set(ev.id, entry);
                st.timeline.push(entry);
                st.statusText = `Menjalankan ${ev.name}...`;
                if (st.scrollOffset > 0) st.hasUnreadBelow = true;
                break;
              }
              case "tool_output_delta": {
                isHighFreqDelta = true;
                const entry = toolEntries.get(ev.id);
                if (entry) {
                  const next = (entry.liveOutput || "") + String(ev.chunk || "");
                  entry.liveOutput = next.length > 4000 ? next.slice(-4000) : next;
                  st.timelineVersion = (st.timelineVersion || 0) + 1;
                  if (st.scrollOffset > 0) st.hasUnreadBelow = true;
                }
                break;
              }
              case "tool_end": {
                const entry = toolEntries.get(ev.id);
                if (entry) {
                  entry.durationMs = ev.durationMs;
                  if (ev.ok) {
                    entry.status = "ok";
                    entry.completedAt = Date.now();
                    const fullText = String(ev.result || "");
                    entry.fullPreview = fullText.slice(0, 12000);
                    entry.preview = fullText.split(/\r?\n/).slice(0, 5).join("\n").slice(0, 400);
                  } else if (ev.declined) {
                    entry.status = "declined";
                  } else if (ev.aborted) {
                    entry.status = "aborted";
                  } else {
                    entry.status = "error";
                    const errText = String(ev.error || "Tool error");
                    entry.fullPreview = errText.slice(0, 12000);
                    entry.preview = errText.split(/\r?\n/).slice(0, 5).join("\n").slice(0, 400);
                  }
                  st.timelineVersion = (st.timelineVersion || 0) + 1;
                }
                if (st.scrollOffset > 0) st.hasUnreadBelow = true;
                break;
              }
              case "memory_updated": {
                const scopeLabel = ev.scope === "global" ? "global" : "proyek";
                const verb = ev.action === "delete" ? "dihapus" : ev.updated ? "diperbarui" : "disimpan";
                const snippet = String(ev.text || "").slice(0, 64);
                showToast(`🧠 Memori ${scopeLabel} ${verb}: ${snippet}`, 3600);
                st.memoryCounts = readMemoryCounts(workspaceRootRef.current, config.memoryHome);
                if (messagesRef.current?.[0]?.role === "system") {
                  messagesRef.current[0].content = buildSystemPrompt(workspaceRootRef.current, {
                    autoMemory: config.autoMemory !== false,
                    memoryHome: config.memoryHome,
                  });
                }
                break;
              }
              case "context_pruned":
                st.lastPromptTokens = estimateMessagesTokens(messagesRef.current);
                break;
              case "auto_compact_start": {
                st.stepStartedAt = Date.now();
                st.statusText =
                  ev.mode === "reactive"
                    ? "Batas konteks tercapai — meringkas konteks via LLM..."
                    : ev.mode === "emergency"
                      ? "Auto-compact darurat — meringkas konteks..."
                      : "Auto-compact — meringkas riwayat via LLM...";
                bump();
                break;
              }
              case "auto_compact": {
                st.lastPromptTokens = estimateMessagesTokens(messagesRef.current);
                const tag = ev.reactive
                  ? "Auto-compact reaktif"
                  : ev.emergency
                    ? "Auto-compact darurat"
                    : ev.method === "llm"
                      ? "Auto-compact (LLM)"
                      : "Auto-compact";
                showToast(
                  `⚡ ${tag}: ${ev.removedCount} pesan lama diringkas (hemat ~${Math.round((ev.savedChars || 0) / 4)} token).`,
                  3400
                );
                break;
              }
              case "hook_result": {
                const failed = (ev.results || []).filter((r) => !r.ok);
                if (failed.length > 0) {
                  showToast(`⚠ Hook gagal (${ev.path}): ${failed[0].command}`, 3500);
                } else if (ev.results?.length > 0) {
                  showToast(`✓ Post-edit hook OK (${ev.results.length}): ${ev.path}`, 2400);
                }
                break;
              }
              case "user_steer":
                st.timeline.push({ kind: "user", text: ev.text, attached: ev.attached, steered: true });
                st.timelineVersion = (st.timelineVersion || 0) + 1;
                st.statusText = "Mengarahkan ulang agent...";
                if (st.scrollOffset > 0) st.hasUnreadBelow = true;
                break;
              case "turn_aborted":
                wasAborted = true;
                st.streamingTools = [];
                if (currentAssistant) currentAssistant.streaming = false;
                pushSystem(
                  forcedSteerRef.current
                    ? "↪ Giliran dihentikan — langsung memproses pesan antrian."
                    : "■ Giliran dibatalkan (Ctrl+C).",
                  forcedSteerRef.current ? "info" : "warn"
                );
                break;
              case "max_steps":
                pushSystem(`Mencapai batas maksimum ${ev.maxSteps} langkah pada giliran ini.`, "warn");
                break;
              case "loop_detected":
                turnFailed = true;
                pushSystem(`⚠ Loop dihentikan otomatis (${ev.reason || "pembacaan berulang"}).`, "warn");
                break;
            }
            if (skipRender) {
              // Zero React/Yoga re-renders while thinking output is hidden
            } else if (isHighFreqDelta) {
              bumpStream(highFreqIntervalMs || STREAM_BUMP_INTERVAL_MS);
            } else {
              bump();
            }
          },
        });
      } catch (err) {
        turnFailed = true;
        pushSystem(`Error: ${err.message}`, "error");
      } finally {
        const aborted = wasAborted || Boolean(activeControllerRef.current?.signal?.aborted);
        const forcedSteer = forcedSteerRef.current;
        forcedSteerRef.current = false;
        activeControllerRef.current = null;
        if (currentAssistant) currentAssistant.streaming = false;
        st.streamingTools = [];
        st.busy = false;
        st.statusText = "";
        st.undoCount = undoManagerRef.current.count();
        if (isInitCmd && messagesRef.current.length > 0 && messagesRef.current[0].role === "system") {
          st.hasAgentsMd = hasProjectInstructions(workspaceRootRef.current);
          messagesRef.current[0].content = buildSystemPrompt(workspaceRootRef.current, {
            autoMemory: config.autoMemory !== false,
          });
        }
        pruneOldTimelinePayloads(st.timeline);
        // Render final assistant reply + token telemetry immediately before git/disk post-turn work
        bump();

        const refreshGen = ++postTurnRefreshGenRef.current;
        const refreshWs = workspaceRootRef.current;
        pendingSessionSaveRef.current = true;
        clearTimeout(postTurnTimerRef.current);
        postTurnTimerRef.current = setTimeout(() => {
          postTurnTimerRef.current = null;
          if (cleanedUpRef.current) return;
          pendingSessionSaveRef.current = false;
          try {
            saveSession({
              id: sessionIdRef.current,
              workspaceRoot: workspaceRootRef.current,
              model: config.model,
              title: sessionTitleRef.current,
              usageTotals,
              messages: messagesRef.current,
              timeline: st.timeline,
            });
          } catch {
            // ignore
          }
          if (refreshGen !== postTurnRefreshGenRef.current || workspaceRootRef.current !== refreshWs) return;
          st.workspaceFiles = collectWorkspaceFiles(refreshWs);
          const nextHasAgents = hasProjectInstructions(refreshWs);
          const agentsChanged = st.hasAgentsMd !== nextHasAgents;
          st.hasAgentsMd = nextHasAgents;
          if (agentsChanged) bump();
          Promise.all([readGitBranchAsync(refreshWs), readGitChangedFilesAsync(refreshWs)])
            .then(([branch, changedFiles]) => {
              if (cleanedUpRef.current || refreshGen !== postTurnRefreshGenRef.current || workspaceRootRef.current !== refreshWs) {
                return;
              }
              const prevFilesSig = (st.gitChangedFiles || []).map((f) => `${f.code}:${f.file}`).join("|");
              const nextFilesSig = changedFiles.map((f) => `${f.code}:${f.file}`).join("|");
              const gitChanged = st.gitBranch !== branch || prevFilesSig !== nextFilesSig;
              st.gitBranch = branch;
              st.gitChangedFiles = changedFiles;
              if (gitChanged) bump();
            })
            .catch(() => {});
        }, 16);
        postTurnTimerRef.current.unref?.();

        if (!cleanedUpRef.current && st.queuedPrompts.length > 0) {
          const queueDecision = resolveQueuedPromptsAfterTurn(st.queuedPrompts, {
            aborted,
            failed: turnFailed,
            forcedSteer,
            currentInput: st.input,
          });
          if (queueDecision.action === "restore") {
            if (queueDecision.restoredInput) {
              st.input = queueDecision.restoredInput;
              st.cursor = queueDecision.restoredInput.length;
            }
            const prefix = queueDecision.reason === "aborted" ? "Giliran dibatalkan" : "Giliran sebelumnya gagal";
            showToast(
              queueDecision.droppedCount > 0
                ? `${prefix} — 1 antrian dikembalikan ke chat box, ${queueDecision.droppedCount} lainnya dibersihkan.`
                : `${prefix} — pesan antrian dikembalikan ke chat box.`,
              3200
            );
          } else if (queueDecision.action === "run") {
            const nextPrompt = queueDecision.nextPrompt;
            setImmediate(() => {
              if (!cleanedUpRef.current && !st.busy && nextPrompt) {
                void submitPrompt(nextPrompt);
              }
            });
          }
        }
      }
    },
    [bump, bumpStream, config, confirmAction, handleSlashCommand, pushSystem, showToast, usageTotals]
  );

  const handleSigintKey = useCallback(() => {
    const st = stateRef.current;
    if (st.modal) {
      st.modal = null;
      bump();
      return;
    }
    if (st.pendingConfirm) {
      st.pendingConfirm.cancel();
      return;
    }
    if (activeControllerRef.current && !activeControllerRef.current.signal.aborted) {
      activeControllerRef.current.abort();
      return;
    }
    if (st.input.length > 0) {
      st.input = "";
      st.cursor = 0;
      showToast("Input dibersihkan.");
      return;
    }
    const now = Date.now();
    if (now - lastIdleSigintRef.current < 2000) {
      quit(0);
      return;
    }
    lastIdleSigintRef.current = now;
    showToast("Tekan Ctrl+C lagi dalam 2 detik atau ketik /exit untuk keluar", 2000);
  }, [bump, quit, showToast]);

  // Mouse wheel & scrollbar drag listener (from SGR mouse proxy in runTuiApp, active when /mouse is ON)
  useEffect(() => {
    if (!mouseEmitter || typeof mouseEmitter.on !== "function") return undefined;
    const WHEEL_FRAME_MS = 16;
    let pendingWheelDelta = 0;
    let wheelTimer = null;
    let lastWheelAt = 0;
    let lastWheelEventAt = 0;
    let lastWheelDir = "";
    let wheelStreak = 0;
    const flushWheel = () => {
      wheelTimer = null;
      if (pendingWheelDelta === 0) return;
      const st = stateRef.current;
      if (st.modal === "trajectory") {
        const view = trajectoryViewRef.current;
        if (view && view.maxScroll > 0) {
          const baseStart = typeof st.trajectoryScroll === "number" ? st.trajectoryScroll : view.start;
          st.trajectoryScroll = Math.max(0, Math.min(baseStart - pendingWheelDelta, view.maxScroll));
          bump();
        }
        pendingWheelDelta = 0;
        lastWheelAt = Date.now();
        return;
      }
      if (st.modal === "help") {
        const totalRows = buildHelpRows({ tab: st.helpTab, filter: st.helpFilter }).length;
        const helpModalH = helpViewRef.current?.modalHeight ?? Math.max(8, sizeRef.current.rows - 7);
        const { maxScroll: maxHelpScroll } = getHelpScrollMetrics(helpModalH, totalRows);
        const cur = Math.max(0, Math.min(Number(st.helpScroll) || 0, maxHelpScroll));
        st.helpScroll = Math.max(0, Math.min(cur - pendingWheelDelta, maxHelpScroll));
        pendingWheelDelta = 0;
        lastWheelAt = Date.now();
        bump();
        return;
      }
      if (st.modal) {
        pendingWheelDelta = 0;
        return;
      }
      const maxScroll = layoutRef.current.maxScroll || 0;
      if (maxScroll > 0) {
        scrollTimelineBy(pendingWheelDelta);
      }
      pendingWheelDelta = 0;
      lastWheelAt = Date.now();
    };
    const onWheel = (direction) => {
      const st = stateRef.current;
      if (st.modal === "workspace") {
        const entries = st.workspaceBrowser || [];
        if (entries.length > 0) {
          const step = direction === "up" ? -1 : 1;
          st.modalIdx = (st.modalIdx + step + entries.length) % entries.length;
          bump();
        }
        return;
      }
      if (st.modal && st.modal !== "trajectory" && st.modal !== "help") return;
      const now = Date.now();
      if (direction === lastWheelDir && now - lastWheelEventAt <= WHEEL_STREAK_WINDOW_MS) {
        wheelStreak = Math.min(20, wheelStreak + 1);
      } else {
        wheelStreak = 0;
        lastWheelDir = direction;
      }
      lastWheelEventAt = now;
      const delta = computeWheelScrollDelta(direction, wheelStreak);
      if (delta === 0) return;
      pendingWheelDelta += delta;
      const elapsed = now - lastWheelAt;
      if (elapsed >= WHEEL_FRAME_MS && !wheelTimer) {
        flushWheel();
        return;
      }
      if (!wheelTimer) {
        wheelTimer = setTimeout(flushWheel, Math.max(1, WHEEL_FRAME_MS - elapsed));
        wheelTimer.unref?.();
      }
    };
    const applyScrollbarY = (y) => {
      const st = stateRef.current;
      const maxScroll = layoutRef.current.maxScroll || 0;
      const vpHeight = Math.max(1, layoutRef.current.displayHeight || layoutRef.current.viewportHeight || 1);
      if (maxScroll <= 0) return;
      const trackTop = 4; // 1-indexed row right below 3-line Header
      const clamped = Math.max(0, Math.min(vpHeight - 1, y - trackTop));
      const ratio = vpHeight > 1 ? clamped / (vpHeight - 1) : 1;
      st.scrollOffset = Math.round((1 - ratio) * maxScroll);
      if (st.scrollOffset === 0) st.hasUnreadBelow = false;
      bump();
    };
    const onPointer = (ev) => {
      const st = stateRef.current;
      if (ev && st.modal === "trajectory") {
        draggingScrollbarRef.current = false;
        selectionDragRef.current = null;
        if (ev.action !== "down") return;
        const showSidebar = Boolean(st.sidebarOpen) && cols >= 104;
        const sidebarWidth = showSidebar ? 34 : 0;
        const modalRight = cols - sidebarWidth;
        const view = trajectoryViewRef.current;
        if (!view || ev.x < 1 || ev.x > modalRight) return;
        const relRow = ev.y - (view.listTopRow || 9);
        if (relRow < 0 || relRow >= view.visibleRows.length) return;
        const clicked = view.visibleRows[relRow];
        if (!clicked || typeof clicked.stepIdx !== "number") return;
        st.modalIdx = clicked.stepIdx;
        if (clicked.kind === "turn" || clicked.kind === "step" || clicked.kind === "detail_header") {
          const baseExpanded = st.trajectoryPeek
            ? toggleTrajectoryStep(st.trajectoryExpanded, view.selIdx, {
                mode: "expand",
                itemCount: view.items.length,
                parentTurnIdx: view.parentTurnByStep?.get(view.selIdx) ?? null,
              })
            : st.trajectoryExpanded;
          const isTurnRow = clicked.kind === "turn";
          const mode = isTurnRow
            ? (clicked.isExpanded ? "collapse" : "expand")
            : "toggle";
          st.trajectoryExpanded = toggleTrajectoryStep(baseExpanded, clicked.stepIdx, {
            mode,
            itemCount: view.items.length,
            childStepIdxs: isTurnRow ? (view.childrenByTurn?.get(clicked.stepIdx) || null) : null,
            parentTurnIdx: view.parentTurnByStep?.get(clicked.stepIdx) ?? null,
          });
          st.trajectoryPeek = false;
          st.trajectoryScroll = view.start;
        }
        bump();
        return;
      }
      if (!ev || st.modal) {
        draggingScrollbarRef.current = false;
        selectionDragRef.current = null;
        if (st.selection) {
          st.selection = null;
          bump();
        }
        return;
      }
      const maxScroll = layoutRef.current.maxScroll || 0;
      const showSidebar = Boolean(st.sidebarOpen) && cols >= 104;
      const sidebarWidth = showSidebar ? 34 : 0;
      const scrollbarCol = cols - sidebarWidth;
      const vpHeight = Math.max(1, layoutRef.current.displayHeight || layoutRef.current.viewportHeight || 1);
      const trackTop = 4;
      const trackBottom = trackTop + vpHeight - 1;
      const contentRight = maxScroll > 0 ? scrollbarCol - 4 : scrollbarCol;

      if (ev.action === "up") {
        draggingScrollbarRef.current = false;
        const drag = selectionDragRef.current;
        selectionDragRef.current = null;
        if (!drag) return;
        if (drag.moved && st.selection) {
          const plainLines = typeof layoutRef.current.getPlainLines === "function" ? layoutRef.current.getPlainLines() : [];
          const selectedText = extractSelectedTimelineText(plainLines, st.selection);
          st.selection = null;
          if (selectedText.trim().length > 0) {
            const res = copyToClipboard(selectedText);
            const ok = typeof res === "boolean" ? res : Boolean(res?.ok);
            const lineCount = selectedText.split("\n").length;
            showToast(
              ok
                ? `Disalin ${lineCount} baris (${selectedText.length} karakter) ke clipboard`
                : `Gagal menyalin ke clipboard${res?.error ? `: ${res.error}` : ""}`,
              2200
            );
          } else {
            bump();
          }
        } else {
          if (st.selection) {
            st.selection = null;
            bump();
          }
          const targets = layoutRef.current.visibleClickTargets;
          const target = Array.isArray(targets) ? targets[drag.rowIdx] : null;
          if (target?.kind === "copy_code") {
            const codeText = String(target.code || "");
            if (codeText.length > 0) {
              const res = copyToClipboard(codeText);
              const ok = typeof res === "boolean" ? res : Boolean(res?.ok);
              const lineCount = codeText.split(/\r?\n/).length;
              showToast(
                ok
                  ? `Blok kode (${target.lang || "code"}) disalin (${lineCount} baris)`
                  : `Gagal menyalin blok kode${res?.error ? `: ${res.error}` : ""}`,
                2200
              );
            } else {
              showToast("Blok kode kosong.", 1600);
            }
          } else if (target && toggleTimelineClickTarget(target, st)) {
            st.timelineVersion = (st.timelineVersion || 0) + 1;
            bump();
          }
        }
        return;
      }

      if (ev.action === "down") {
        if (st.selection) {
          st.selection = null;
          bump();
        }
        if (maxScroll > 0 && ev.x >= scrollbarCol - 3 && ev.x <= scrollbarCol + 1 && ev.y >= trackTop && ev.y <= trackBottom) {
          draggingScrollbarRef.current = true;
          selectionDragRef.current = null;
          applyScrollbarY(ev.y);
          return;
        }
        if (ev.x >= 1 && ev.x <= contentRight && ev.y >= trackTop && ev.y <= trackBottom) {
          const rowIdx = ev.y - trackTop;
          const absRow = (layoutRef.current.startIdx || 0) + rowIdx;
          const col = Math.max(0, ev.x - 2);
          selectionDragRef.current = {
            anchorRow: absRow,
            anchorCol: col,
            startX: ev.x,
            startY: ev.y,
            rowIdx,
            moved: false,
          };
        }
      } else if (ev.action === "drag") {
        if (draggingScrollbarRef.current && maxScroll > 0) {
          applyScrollbarY(ev.y);
          return;
        }
        const drag = selectionDragRef.current;
        if (drag) {
          if (ev.x !== drag.startX || ev.y !== drag.startY) {
            drag.moved = true;
          }
          if (drag.moved) {
            const clampedRowIdx = Math.max(0, Math.min(vpHeight - 1, ev.y - trackTop));
            const absRow = (layoutRef.current.startIdx || 0) + clampedRowIdx;
            const col = Math.max(0, Math.min(Math.max(0, contentRight - 2), ev.x - 2));
            st.selection = {
              anchorRow: drag.anchorRow,
              anchorCol: drag.anchorCol,
              focusRow: absRow,
              focusCol: col,
            };
            bump();
          }
        }
      }
    };
    mouseEmitter.on("wheel", onWheel);
    mouseEmitter.on("pointer", onPointer);
    return () => {
      if (wheelTimer) {
        clearTimeout(wheelTimer);
        wheelTimer = null;
      }
      draggingScrollbarRef.current = false;
      selectionDragRef.current = null;
      mouseEmitter.off?.("wheel", onWheel);
      mouseEmitter.off?.("pointer", onPointer);
    };
  }, [mouseEmitter, cols, bump, showToast]);

  // Native Ink v8 bracketed paste handler (fixes Windows Ctrl+V, multi-line paste & image drag-drop)
  usePaste((pasted) => {
    const st = stateRef.current;
    if (st.modal || st.pendingConfirm || !pasted) return;
    const autoImg = tryAutoAttachPastedImages(pasted, workspaceRootRef.current, st.pendingAttachments);
    if (autoImg.handled) {
      const labels = autoImg.attached.map((a) => a.label).join(", ");
      const extra = autoImg.skippedLimit > 0 ? ` (${autoImg.skippedLimit} dilewati, maks 4)` : "";
      showToast(`Gambar dilampirkan: ${labels}${extra}`, 2800);
      bump();
      return;
    }
    const normalized = String(pasted).replace(/\r\n/g, "\n").replace(/\r/g, "\n");
    st.input = st.input.slice(0, st.cursor) + normalized + st.input.slice(st.cursor);
    st.cursor += normalized.length;
    bump();
  });

  // Native Ink keyboard handler
  useInput((input, key) => {
    const st = stateRef.current;
    const maxScroll = layoutRef.current.maxScroll || 0;

    if (key.ctrl && input === "c") {
      handleSigintKey();
      return;
    }

    if (!st.modal) {
      if (key.pageUp || (key.shift && key.upArrow)) {
        scrollTimelineBy(8);
        return;
      }
      if (key.pageDown || (key.shift && key.downArrow)) {
        scrollTimelineBy(-8);
        return;
      }
      if (key.ctrl && key.upArrow) {
        scrollTimelineBy(3);
        return;
      }
      if (key.ctrl && key.downArrow) {
        st.scrollOffset = 0;
        st.hasUnreadBelow = false;
        bump();
        return;
      }
    }

    if (key.ctrl && input === "f" && !st.modal && !st.pendingConfirm) {
      const plainLines = typeof layoutRef.current.getPlainLines === "function" ? layoutRef.current.getPlainLines() : [];
      if (plainLines.length === 0) {
        showToast("Timeline masih kosong.", 1800);
        return;
      }
      if (st.search?.active) {
        const matches = st.search.query ? findTimelineMatches(plainLines, st.search.query) : [];
        if (matches.length > 0) {
          st.search.matchIdx = (st.search.matchIdx + 1) % matches.length;
          const viewH = Math.max(3, (layoutRef.current.viewportHeight || 20) - 1);
          st.scrollOffset = computeScrollOffsetForRow(matches[st.search.matchIdx].row, plainLines.length, viewH);
          st.hasUnreadBelow = false;
        }
      } else {
        st.search = { active: true, query: st.search?.query || "", matchIdx: 0 };
      }
      bump();
      return;
    }

    // Timeline search bar input handler (Ctrl+F / /find)
    if (st.search?.active && !st.modal && !st.pendingConfirm) {
      const plainLines = typeof layoutRef.current.getPlainLines === "function" ? layoutRef.current.getPlainLines() : [];
      const viewH = Math.max(3, (layoutRef.current.viewportHeight || 20) - 1);
      const jumpToMatch = (matches, idx) => {
        if (matches.length === 0) {
          st.search.matchIdx = 0;
          return;
        }
        const nextIdx = ((idx % matches.length) + matches.length) % matches.length;
        st.search.matchIdx = nextIdx;
        st.scrollOffset = computeScrollOffsetForRow(matches[nextIdx].row, plainLines.length, viewH);
        st.hasUnreadBelow = false;
      };
      if (key.escape) {
        st.search = null;
        bump();
        return;
      }
      if (key.return || key.downArrow) {
        const matches = st.search.query ? findTimelineMatches(plainLines, st.search.query) : [];
        jumpToMatch(matches, (st.search.matchIdx || 0) + 1);
        bump();
        return;
      }
      if (key.upArrow) {
        const matches = st.search.query ? findTimelineMatches(plainLines, st.search.query) : [];
        jumpToMatch(matches, (st.search.matchIdx || 0) - 1);
        bump();
        return;
      }
      if (key.backspace || key.delete) {
        st.search.query = st.search.query.slice(0, -1);
        const matches = st.search.query ? findTimelineMatches(plainLines, st.search.query) : [];
        jumpToMatch(matches, matches.length > 0 ? matches.length - 1 : 0);
        bump();
        return;
      }
      if (input && !key.ctrl && !key.meta) {
        st.search.query += input;
        const matches = findTimelineMatches(plainLines, st.search.query);
        jumpToMatch(matches, matches.length > 0 ? matches.length - 1 : 0);
        bump();
        return;
      }
      return;
    }

    // Modal handlers
    if (st.modal === "models") {
      const list = getPickerModels();
      if (key.escape || (key.ctrl && input === "p")) {
        st.modal = null;
      } else if (key.upArrow) {
        st.modalIdx = (st.modalIdx - 1 + list.length) % list.length;
      } else if (key.downArrow) {
        st.modalIdx = (st.modalIdx + 1) % list.length;
      } else if (key.return) {
        const picked = list[st.modalIdx % list.length];
        if (picked) {
          config.model = picked.id;
          try {
            if (config.isLocal && config.localProvider?.enabled) {
              config.localProvider = { ...config.localProvider, model: picked.id };
              saveConfig({ localProvider: config.localProvider });
            } else {
              saveConfig({ model: picked.id });
            }
          } catch {
            // ignore
          }
          showToast(`Model aktif & tersimpan: ${picked.id}`);
        }
        st.modal = null;
      }
      bump();
      return;
    }

    if (st.modal === "themes") {
      if (key.escape) {
        st.modal = null;
      } else if (key.upArrow) {
        st.modalIdx = (st.modalIdx - 1 + THEME_PRESETS.length) % THEME_PRESETS.length;
      } else if (key.downArrow) {
        st.modalIdx = (st.modalIdx + 1) % THEME_PRESETS.length;
      } else if (key.return) {
        const picked = THEME_PRESETS[st.modalIdx % THEME_PRESETS.length];
        if (picked) {
          config.theme = picked.id;
          try {
            saveConfig({ theme: picked.id });
          } catch {
            // ignore
          }
          showToast(`Tema aktif & tersimpan: ${picked.label}`);
        }
        st.modal = null;
      }
      bump();
      return;
    }

    if (st.modal === "workspace") {
      const entries = st.workspaceBrowser || [];
      if (key.escape || (key.ctrl && input === "o")) {
        st.modal = null;
      } else if (key.upArrow && entries.length > 0) {
        st.modalIdx = (st.modalIdx - 1 + entries.length) % entries.length;
      } else if (key.downArrow && entries.length > 0) {
        st.modalIdx = (st.modalIdx + 1) % entries.length;
      } else if (key.pageUp && entries.length > 0) {
        st.modalIdx = Math.max(0, (st.modalIdx % entries.length) - 8);
      } else if (key.pageDown && entries.length > 0) {
        st.modalIdx = Math.min(entries.length - 1, (st.modalIdx % entries.length) + 8);
      } else if (key.leftArrow || key.backspace) {
        const parent = dirname(st.browseDir || workspaceRootRef.current);
        if (parent && parent !== st.browseDir) {
          openWorkspaceModal(parent);
          return;
        }
      } else if (key.rightArrow && entries.length > 0) {
        const picked = entries[st.modalIdx % entries.length];
        if (picked?.path) {
          openWorkspaceModal(picked.path);
          return;
        }
      } else if (key.return && entries.length > 0) {
        const picked = entries[st.modalIdx % entries.length];
        if (picked) {
          if (picked.kind === "parent" || picked.kind === "drive") {
            openWorkspaceModal(picked.path);
            return;
          }
          switchWorkspace(picked.path);
          return;
        }
      }
      bump();
      return;
    }

    if (st.modal === "sessions") {
      const list = st.sessionList || [];
      const cap = Math.min(list.length, 10);
      if (st.confirmDeleteAllSessions) {
        if (input === "y" || input === "Y") {
          const res = clearAllSessions();
          sessionIdRef.current = createSessionId();
          st.sessionList = [];
          st.modalIdx = 0;
          st.latestWorkspaceSession = null;
          st.confirmDeleteAllSessions = false;
          showToast(`Semua sesi (${res.deletedCount}) dihapus.`, 2400);
        } else {
          st.confirmDeleteAllSessions = false;
          showToast("Penghapusan semua sesi dibatalkan.", 1800);
        }
        bump();
        return;
      }
      if (key.escape) {
        st.modal = null;
        st.confirmDeleteAllSessions = false;
      } else if (key.upArrow && cap > 0) {
        st.modalIdx = (st.modalIdx - 1 + cap) % cap;
      } else if (key.downArrow && cap > 0) {
        st.modalIdx = (st.modalIdx + 1) % cap;
      } else if ((input === "d" || input === "D" || key.delete || key.backspace) && cap > 0) {
        const picked = list[st.modalIdx % cap];
        if (picked) {
          const res = deleteSession(picked.id);
          if (res.deleted) {
            if (picked.id === sessionIdRef.current) {
              sessionIdRef.current = createSessionId();
            }
            st.sessionList = listSessions(undefined, 15);
            const nextCap = Math.min(st.sessionList.length, 10);
            st.modalIdx = nextCap > 0 ? Math.min(st.modalIdx, nextCap - 1) : 0;
            st.latestWorkspaceSession = getLatestSessionSummary(workspaceRootRef.current);
            showToast(`Sesi dihapus: ${picked.title || picked.id}`, 2400);
          }
        }
      } else if ((input === "c" || input === "C") && cap > 0) {
        st.confirmDeleteAllSessions = true;
      } else if (key.return && cap > 0) {
        const picked = list[st.modalIdx % cap];
        if (picked) {
          const loaded = loadSession(picked.id);
          applyLoadedSession(loaded);
        }
        st.modal = null;
      }
      bump();
      return;
    }

    if (st.modal === "trajectory") {
      const view = buildTrajectoryView(st);
      const { items, selIdx, selectableStepIdxs, expandedSet, expandedTurns, childrenByTurn, parentTurnByStep } = view;
      if (key.escape || (key.ctrl && input === "t")) {
        st.modal = null;
        st.trajectoryPeek = false;
        st.trajectoryExpanded = [];
        st.trajectoryScroll = null;
      } else if (key.upArrow && selectableStepIdxs.length > 0) {
        const pos = selectableStepIdxs.indexOf(selIdx);
        const nextPos = pos >= 0 ? (pos - 1 + selectableStepIdxs.length) % selectableStepIdxs.length : selectableStepIdxs.length - 1;
        st.modalIdx = selectableStepIdxs[nextPos];
        st.trajectoryScroll = null;
      } else if (key.downArrow && selectableStepIdxs.length > 0) {
        const pos = selectableStepIdxs.indexOf(selIdx);
        const nextPos = pos >= 0 ? (pos + 1) % selectableStepIdxs.length : 0;
        st.modalIdx = selectableStepIdxs[nextPos];
        st.trajectoryScroll = null;
      } else if ((input === " " || key.rightArrow || key.leftArrow) && items.length > 0) {
        const isTurnRow = childrenByTurn.has(selIdx);
        const parentTurnIdx = parentTurnByStep.get(selIdx) ?? null;
        const baseExpanded = st.trajectoryPeek
          ? toggleTrajectoryStep(st.trajectoryExpanded, selIdx, {
              mode: "expand",
              itemCount: items.length,
              parentTurnIdx,
            })
          : st.trajectoryExpanded;
        if (key.leftArrow && !isTurnRow && !expandedSet.has(selIdx) && parentTurnIdx !== null) {
          st.trajectoryExpanded = toggleTrajectoryStep(baseExpanded, parentTurnIdx, {
            mode: "collapse",
            itemCount: items.length,
            childStepIdxs: childrenByTurn.get(parentTurnIdx) || null,
          });
          st.modalIdx = parentTurnIdx;
        } else {
          const mode = key.rightArrow
            ? "expand"
            : key.leftArrow
              ? "collapse"
              : isTurnRow
                ? (expandedTurns.has(selIdx) ? "collapse" : "expand")
                : "toggle";
          st.trajectoryExpanded = toggleTrajectoryStep(baseExpanded, selIdx, {
            mode,
            itemCount: items.length,
            childStepIdxs: isTurnRow ? (childrenByTurn.get(selIdx) || null) : null,
            parentTurnIdx,
          });
        }
        st.trajectoryPeek = false;
        st.trajectoryScroll = null;
      } else if (key.return && items.length > 0) {
        const picked = items[selIdx];
        const layout = layoutRef.current;
        if (picked && layout.entryLineOffsets?.has(picked.timelineIndex)) {
          const lineIdx = layout.entryLineOffsets.get(picked.timelineIndex);
          const desiredEnd = Math.min(layout.totalContentLines, lineIdx + layout.viewportHeight - 1);
          st.scrollOffset = Math.max(0, Math.min(layout.totalContentLines - desiredEnd, layout.maxScroll));
          if (st.scrollOffset === 0) st.hasUnreadBelow = false;
          showToast(`Lompat ke: ${picked.label.slice(0, 56)}`, 2400);
        }
        st.modal = null;
        st.trajectoryPeek = false;
        st.trajectoryExpanded = [];
        st.trajectoryScroll = null;
      }
      bump();
      return;
    }

    if (st.modal === "help") {
      const totalRows = buildHelpRows({ tab: st.helpTab, filter: st.helpFilter }).length;
      const helpModalH = helpViewRef.current?.modalHeight ?? Math.max(8, sizeRef.current.rows - 7);
      const { maxScroll: maxHelpScroll } = getHelpScrollMetrics(helpModalH, totalRows);
      const cur = Math.max(0, Math.min(Number(st.helpScroll) || 0, maxHelpScroll));
      const tabIds = HELP_TABS.map((t) => t.id);
      const curTabIdx = Math.max(0, tabIds.indexOf(st.helpTab || "all"));
      if (key.escape) {
        if (st.helpFilter) {
          st.helpFilter = "";
          st.helpScroll = 0;
        } else {
          st.modal = null;
          st.helpScroll = 0;
          st.helpTab = "all";
        }
        bump();
      } else if (key.return) {
        st.modal = null;
        st.helpScroll = 0;
        st.helpFilter = "";
        st.helpTab = "all";
        bump();
      } else if ((key.tab && key.shift) || key.leftArrow) {
        st.helpTab = tabIds[(curTabIdx - 1 + tabIds.length) % tabIds.length];
        st.helpFilter = "";
        st.helpScroll = 0;
        bump();
      } else if (key.tab || key.rightArrow) {
        st.helpTab = tabIds[(curTabIdx + 1) % tabIds.length];
        st.helpFilter = "";
        st.helpScroll = 0;
        bump();
      } else if (key.upArrow) {
        st.helpScroll = Math.max(0, cur - 1);
        bump();
      } else if (key.downArrow) {
        st.helpScroll = Math.min(maxHelpScroll, cur + 1);
        bump();
      } else if (key.pageUp) {
        st.helpScroll = Math.max(0, cur - 8);
        bump();
      } else if (key.pageDown) {
        st.helpScroll = Math.min(maxHelpScroll, cur + 8);
        bump();
      } else if (key.home) {
        st.helpScroll = 0;
        bump();
      } else if (key.end) {
        st.helpScroll = maxHelpScroll;
        bump();
      } else if (key.backspace || key.delete) {
        if (st.helpFilter) {
          st.helpFilter = st.helpFilter.slice(0, -1);
          st.helpScroll = 0;
          bump();
        }
      } else if (input && !key.ctrl && !key.meta && !/[\x00-\x1f\x7f]/.test(input)) {
        st.helpFilter = `${st.helpFilter || ""}${input}`.slice(0, 40);
        st.helpScroll = 0;
        bump();
      }
      return;
    }

    // SAFE mode confirmation bar
    if (st.pendingConfirm) {
      const confirmOptions = getConfirmOptions(st.pendingConfirm);
      const total = confirmOptions.length;
      const cur = st.pendingConfirm.selectedIdx ?? 0;
      const applyConfirmAction = (action) => {
        if (action === "allow") {
          st.pendingConfirm.resolve(true);
        } else if (action === "deny") {
          st.pendingConfirm.resolve(false);
        } else if (action === "always") {
          st.pendingConfirm.resolve("always");
          showToast("Mode AUTO-APPROVE aktif untuk sesi ini.");
        } else if (action === "always_edits") {
          st.pendingConfirm.resolve("always_edits");
          showToast("Semua edit/tulis file diizinkan otomatis di sesi ini.");
        } else if (action === "always_prefix") {
          const pfx = st.pendingConfirm.commandPrefix || "command";
          st.pendingConfirm.resolve("always_prefix");
          showToast(`Perintah '${pfx}' diizinkan otomatis di sesi ini.`);
        } else if (action === "toggle_diff") {
          st.pendingConfirm.toggleDiff?.();
        } else if (action === "cancel") {
          st.pendingConfirm.cancel();
        }
      };

      const lower = (input || "").toLowerCase();
      if (key.upArrow || key.leftArrow || (key.tab && key.shift)) {
        st.pendingConfirm.selectedIdx = (cur - 1 + total) % total;
        bump();
      } else if (key.downArrow || key.rightArrow || key.tab) {
        st.pendingConfirm.selectedIdx = (cur + 1) % total;
        bump();
      } else if (key.return) {
        applyConfirmAction(confirmOptions[cur % total].action);
      } else if (key.end) {
        st.scrollOffset = 0;
        st.hasUnreadBelow = false;
        bump();
      } else if (lower === "y") {
        applyConfirmAction("allow");
      } else if (lower === "n") {
        applyConfirmAction("deny");
      } else if (lower === "e" && confirmOptions.some((o) => o.action === "always_edits")) {
        applyConfirmAction("always_edits");
      } else if (lower === "p" && confirmOptions.some((o) => o.action === "always_prefix")) {
        applyConfirmAction("always_prefix");
      } else if (lower === "a" && confirmOptions.some((o) => o.action === "always")) {
        applyConfirmAction("always");
      } else if (lower === "d" && confirmOptions.some((o) => o.action === "toggle_diff")) {
        applyConfirmAction("toggle_diff");
      } else if (key.escape) {
        applyConfirmAction("cancel");
      }
      return;
    }

    // Global shortcuts
    if (key.ctrl && input === "p") {
      const list = getPickerModels();
      st.modal = "models";
      st.modalIdx = Math.max(list.findIndex((m) => m.id === config.model), 0);
      bump();
      if (!st.modelsSynced) syncAvailableModels();
      return;
    }
    if (key.ctrl && input === "o" && !st.busy) {
      openWorkspaceModal(workspaceRootRef.current);
      return;
    }
    if (key.ctrl && input === "b") {
      st.sidebarOpen = !st.sidebarOpen;
      showToast(st.sidebarOpen ? "Sidebar kanan AKTIF" : "Sidebar kanan DISEMBUNYIKAN");
      return;
    }
    if (key.ctrl && input === "y") {
      copyLatestOutput("all");
      return;
    }
    if (key.ctrl && input === "t") {
      openTrajectoryModal();
      return;
    }
    if (key.ctrl && input === "r" && !st.busy && st.timeline.length === 0 && st.latestWorkspaceSession) {
      const loaded = loadSession(st.latestWorkspaceSession.id);
      if (!applyLoadedSession(loaded)) {
        st.latestWorkspaceSession = null;
        showToast("Sesi sebelumnya tidak dapat dimuat.");
      }
      return;
    }
    if (key.ctrl && input === "l") {
      bump();
      return;
    }
    if (key.ctrl && input === "d" && !st.busy && st.input.length === 0) {
      quit(0);
      return;
    }

    // Slash suggestions navigation
    const suggestions = getSlashSuggestions(st.input);
    if (suggestions.length > 0) {
      const shownCount = Math.min(suggestions.length, MAX_SLASH_SUGGESTIONS);
      if (key.tab) {
        const pick = suggestions[st.slashIdx % shownCount];
        st.input = pick.args ? `${pick.cmd} ` : pick.cmd;
        st.cursor = st.input.length;
        st.slashIdx = 0;
        bump();
        return;
      }
      if (key.upArrow) {
        st.slashIdx = (st.slashIdx - 1 + shownCount) % shownCount;
        bump();
        return;
      }
      if (key.downArrow) {
        st.slashIdx = (st.slashIdx + 1) % shownCount;
        bump();
        return;
      }
      if (key.return && !key.shift && !key.meta) {
        const resolved = resolveSlashEnter(st.input, st.slashIdx);
        st.input = resolved;
        st.cursor = st.input.length;
        st.slashIdx = 0;
        void submitPrompt(st.input);
        return;
      }
    }

    // @file suggestions navigation
    const filePopup = getFileSuggestions(st);
    if (filePopup.items.length > 0 && filePopup.ctx) {
      const count = filePopup.items.length;
      if (key.upArrow) {
        st.fileIdx = (st.fileIdx - 1 + count) % count;
        bump();
        return;
      }
      if (key.downArrow) {
        st.fileIdx = (st.fileIdx + 1) % count;
        bump();
        return;
      }
      if (key.tab || (key.return && !key.shift && !key.meta)) {
        const chosen = filePopup.items[st.fileIdx % count];
        const insertion = `@${chosen} `;
        st.input = st.input.slice(0, filePopup.ctx.start) + insertion + st.input.slice(filePopup.ctx.end);
        st.cursor = filePopup.ctx.start + insertion.length;
        st.fileIdx = 0;
        bump();
        return;
      }
    }

    // Force-send queued prompt immediately (hard interrupt active turn)
    if (key.return && key.meta && st.busy && !st.input.trim() && st.queuedPrompts.length > 0) {
      if (activeControllerRef.current && !activeControllerRef.current.signal.aborted) {
        forcedSteerRef.current = true;
        st.statusText = "Menginterupsi giliran untuk pesan antrian...";
        bump();
        activeControllerRef.current.abort();
      }
      return;
    }

    // Multiline & input editing
    if ((key.return && (key.shift || key.meta)) || (key.ctrl && input === "j")) {
      st.input = st.input.slice(0, st.cursor) + "\n" + st.input.slice(st.cursor);
      st.cursor++;
      bump();
    } else if (key.return) {
      void submitPrompt(st.input);
    } else if (key.escape && !st.input && st.queuedPrompts.length > 0) {
      const popped = st.queuedPrompts.pop();
      st.input = popped;
      st.cursor = popped.length;
      showToast("Pesan antrian dikembalikan ke chat box.");
    } else if (key.backspace || key.delete) {
      if (key.delete && !key.backspace && st.cursor < st.input.length) {
        st.input = st.input.slice(0, st.cursor) + st.input.slice(st.cursor + 1);
        bump();
      } else if (st.cursor > 0) {
        st.input = st.input.slice(0, st.cursor - 1) + st.input.slice(st.cursor);
        st.cursor--;
        st.slashIdx = 0;
        bump();
      }
    } else if (key.leftArrow) {
      if (st.cursor > 0) {
        st.cursor--;
        bump();
      }
    } else if (key.rightArrow) {
      if (st.cursor < st.input.length) {
        st.cursor++;
        bump();
      }
    } else if (key.home || (key.ctrl && input === "a")) {
      if (key.home && st.input.length === 0) {
        st.scrollOffset = maxScroll;
      } else {
        st.cursor = 0;
      }
      bump();
    } else if (key.ctrl && input === "e" && st.input.length === 0) {
      toggleCollapsedBlocks();
    } else if (key.end || (key.ctrl && input === "e")) {
      st.cursor = st.input.length;
      st.scrollOffset = 0;
      st.hasUnreadBelow = false;
      bump();
    } else if (key.ctrl && input === "u") {
      st.input = st.input.slice(st.cursor);
      st.cursor = 0;
      bump();
    } else if (key.ctrl && input === "w") {
      const before = st.input.slice(0, st.cursor).replace(/\S+\s*$/, "");
      st.input = before + st.input.slice(st.cursor);
      st.cursor = before.length;
      bump();
    } else if (key.upArrow) {
      if (st.history.length > 0) {
        if (st.historyIdx === -1) {
          st.draftInput = st.input;
          st.historyIdx = st.history.length - 1;
        } else if (st.historyIdx > 0) {
          st.historyIdx--;
        }
        st.input = st.history[st.historyIdx];
        st.cursor = st.input.length;
        bump();
      }
    } else if (key.downArrow) {
      if (st.historyIdx !== -1) {
        if (st.historyIdx < st.history.length - 1) {
          st.historyIdx++;
          st.input = st.history[st.historyIdx];
        } else {
          st.historyIdx = -1;
          st.input = st.draftInput;
        }
        st.cursor = st.input.length;
        bump();
      }
    } else if (input && !key.ctrl && !key.meta) {
      const clean = input.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
      st.input = st.input.slice(0, st.cursor) + clean + st.input.slice(st.cursor);
      st.cursor += clean.length;
      st.slashIdx = 0;
      bump();
    }
  });

  const curState = stateRef.current;
  const previewThemeId =
    curState.modal === "themes"
      ? THEME_PRESETS[((curState.modalIdx % THEME_PRESETS.length) + THEME_PRESETS.length) % THEME_PRESETS.length]?.id
      : null;
  const activePalette = getInkPalette(previewThemeId || curState.config?.theme || DEFAULT_THEME);
  useEffect(() => {
    if (!process.stdout.isTTY || !activePalette?.bg) return;
    try {
      const oscBg = `\x1b]11;${activePalette.bg}\x07`;
      const oscFg = activePalette.text ? `\x1b]10;${activePalette.text}\x07` : "";
      const bottomRowFill = buildBottomRowFillEscape(rawRows, rows, activePalette.bg);
      process.stdout.write(`${oscBg}${oscFg}${bottomRowFill}`);
    } catch {
      // ignore
    }
  }, [activePalette?.bg, activePalette?.text, rawRows, rows, cols]);

  const handleLayout = useCallback((layout) => {
    layoutRef.current = layout;
    stateRef.current.maxScroll = layout.maxScroll;
    if (stateRef.current.scrollOffset > 0 && typeof layout.adjustedScrollOffset === "number") {
      stateRef.current.scrollOffset = layout.adjustedScrollOffset;
    }
  }, []);

  const handleTrajectoryView = useCallback((view) => {
    trajectoryViewRef.current = view;
  }, []);

  const handleHelpView = useCallback((view) => {
    helpViewRef.current = view;
  }, []);

  return h(AgentikTuiView, {
    state: stateRef.current,
    cols,
    rows,
    onLayout: handleLayout,
    onTrajectoryView: handleTrajectoryView,
    onHelpView: handleHelpView,
  });
}

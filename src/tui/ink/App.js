import { execSync } from "node:child_process";
import { basename, dirname } from "node:path";
import React, { useCallback, useEffect, useRef, useState } from "react";
import { Box, useApp, useInput, usePaste, useWindowSize } from "ink";
import { buildSystemPrompt, readGitBranch, readGitChangedFiles, runAgentTurn } from "../../agent.js";
import { fetchAvailableModels } from "../../client.js";
import { resolveModelAlias, saveConfig, VERIFIED_MODELS, VERSION } from "../../config.js";
import { initAgentsMd } from "../../init.js";
import {
  appendPromptHistory,
  clearAllSessions,
  collectWorkspaceFiles,
  compactConversation,
  createSessionId,
  createUndoManager,
  deleteSession,
  expandFileMentions,
  getLatestSessionSummary,
  listSessions,
  listWorkspaceBrowserEntries,
  loadImageAttachment,
  loadPromptHistory,
  loadRecentWorkspaces,
  loadSession,
  recordRecentWorkspace,
  resolveResumedWorkspaceRoot,
  resolveWorkspaceTarget,
  saveSession,
} from "../../session.js";
import { checkForUpdates, formatUpdateNotice } from "../../update.js";
import { copyToClipboard } from "../console.js";
import {
  buildTrajectoryItems,
  extractCopyTarget,
  extractPartialJsonString,
  getConfirmOptions,
  getFileSuggestions,
  getSlashSuggestions,
  resolveSlashEnter,
} from "../constants.js";
import { ConfirmBar } from "./ConfirmBar.js";
import { Header } from "./Header.js";
import { InputBar } from "./InputBar.js";
import { ModalOverlay } from "./Modals.js";
import { Sidebar } from "./Sidebar.js";
import {
  DEFAULT_ICON_MODE,
  DEFAULT_THEME,
  getInkPalette,
  resolveIconMode,
  resolveThemeName,
  THEME_PRESETS,
} from "./theme.js";
import { DIFF_REVEAL_DURATION_MS, extractSelectedTimelineText, Timeline, toggleTimelineClickTarget } from "./Timeline.js";

const h = React.createElement;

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

export function AgentikTuiView({ state, cols = 100, rows = 30, onLayout }) {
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
  const slashItems = isFocused ? getSlashSuggestions(state.input).slice(0, 6) : [];
  const filePopup = isFocused && slashItems.length === 0 ? getFileSuggestions(state) : { items: [] };
  const slashPopupCount = slashItems.length;
  const filePopupCount = filePopup.items.length;
  const popupHeight = slashPopupCount > 0 ? slashPopupCount + 2 : filePopupCount > 0 ? filePopupCount + 2 : 0;
  const headerHeight = 3;
  const inputBoxHeight = Math.min(inputLines, 6) + 3;
  const bottomBarHeight = state.pendingConfirm ? confirmHeight : inputBoxHeight;
  const viewportHeight = Math.max(5, rows - headerHeight - bottomBarHeight - popupHeight - 2);

  const headerRenderKey = [
    state.config?.model || "",
    state.config?.icons || "",
    state.config?.autoApprove ? 1 : 0,
    state.config?.verbose ? 1 : 0,
    state.gitBranch || "",
    state.workspaceName || "",
    state.sidebarOpen ? 1 : 0,
    state.collapsedBlocks ? 1 : 0,
    state.updateInfo?.latestVersion || "",
  ].join("|");

  const lastTl = Array.isArray(state.timeline) && state.timeline.length > 0
    ? state.timeline[state.timeline.length - 1]
    : null;
  const changed = Array.isArray(state.gitChangedFiles) ? state.gitChangedFiles : [];
  const usage = state.usageTotals || {};
  const sidebarHeight = Math.max(10, rows - headerHeight - bottomBarHeight);
  const sidebarRenderKey = showSidebar
    ? [
        state.config?.model || "",
        state.config?.icons || "",
        state.config?.verbose ? 1 : 0,
        state.config?.autoApprove ? 1 : 0,
        state.config?.planMode ? 1 : 0,
        Array.isArray(state.pendingAttachments) ? state.pendingAttachments.length : 0,
        state.hasAgentsMd ? 1 : 0,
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
        state.lastPromptTokens || 0,
        Array.isArray(state.timeline) ? state.timeline.length : 0,
        lastTl?.kind || "",
        lastTl?.status || "",
        lastTl?.reasoning ? 1 : 0,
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
      { flexDirection: "row", flexGrow: 1, width: "100%" },
      h(
        Box,
        { flexDirection: "column", flexGrow: 1 },
        state.modal
          ? h(ModalOverlay, { state, palette })
          : h(Timeline, { state, palette, contentWidth, viewportHeight, onLayout })
      ),
      showSidebar
        ? h(Sidebar, { state, palette, height: sidebarHeight, renderKey: sidebarRenderKey })
        : null
    ),
    state.pendingConfirm
      ? h(ConfirmBar, { pendingConfirm: state.pendingConfirm, palette })
      : h(InputBar, { state, palette, slashItems, filePopup })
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
  const winSize = useWindowSize();
  const cols = winSize?.columns || process.stdout.columns || 100;
  const rows = resolveRenderRows(winSize?.rows || process.stdout.rows || 30);

  const workspaceRootRef = useRef(initialWorkspaceRoot);
  const undoManagerRef = useRef(createUndoManager(initialWorkspaceRoot));
  const sessionIdRef = useRef(initialSession?.id || createSessionId());
  const sessionTitleRef = useRef(initialSession?.title || "");
  const messagesRef = useRef(
    initialSession?.messages?.length
      ? initialSession.messages
      : [{ role: "system", content: buildSystemPrompt(initialWorkspaceRoot) }]
  );

  const activeControllerRef = useRef(null);
  const toastTimerRef = useRef(null);
  const streamBumpTimerRef = useRef(null);
  const lastBumpAtRef = useRef(0);
  const lastIdleSigintRef = useRef(0);
  const cleanedUpRef = useRef(false);
  const layoutRef = useRef({
    entryLineOffsets: new Map(),
    totalContentLines: 0,
    viewportHeight: 1,
    displayHeight: 1,
    maxScroll: 0,
    startIdx: 0,
    visibleClickTargets: [],
    getPlainLines: () => [],
  });
  const draggingScrollbarRef = useRef(false);
  const selectionDragRef = useRef(null);

  // Mutable state ref + tick counter for fast batched Ink re-renders
  const stateRef = useRef(null);
  if (!stateRef.current) {
    if (initialSession?.usageTotals) {
      usageTotals.prompt += initialSession.usageTotals.prompt || 0;
      usageTotals.completion += initialSession.usageTotals.completion || 0;
      usageTotals.total += initialSession.usageTotals.total || 0;
    }
    stateRef.current = {
      workspaceRoot: initialWorkspaceRoot,
      workspaceName: basename(initialWorkspaceRoot) || initialWorkspaceRoot,
      gitBranch: readGitBranch(initialWorkspaceRoot),
      gitChangedFiles: readGitChangedFiles(initialWorkspaceRoot),
      workspaceFiles: collectWorkspaceFiles(initialWorkspaceRoot),
      undoCount: 0,
      sidebarOpen: true,
      mouseMode: true,
      browseDir: initialWorkspaceRoot,
      workspaceBrowser: [],
      config,
      usageTotals,
      timeline: Array.isArray(initialSession?.timeline) ? [...initialSession.timeline] : [],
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
      busy: false,
      busyStartedAt: 0,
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

  const STREAM_BUMP_INTERVAL_MS = 240;
  const [, setTick] = useState(0);
  const bump = useCallback(() => {
    if (streamBumpTimerRef.current) {
      clearTimeout(streamBumpTimerRef.current);
      streamBumpTimerRef.current = null;
    }
    if (!cleanedUpRef.current) {
      lastBumpAtRef.current = Date.now();
      setTick((t) => (t + 1) % 1_000_000);
    }
  }, []);

  const bumpStream = useCallback(() => {
    if (cleanedUpRef.current) return;
    const elapsed = Date.now() - lastBumpAtRef.current;
    if (elapsed >= STREAM_BUMP_INTERVAL_MS) {
      bump();
      return;
    }
    if (!streamBumpTimerRef.current) {
      streamBumpTimerRef.current = setTimeout(() => {
        streamBumpTimerRef.current = null;
        bump();
      }, Math.max(16, STREAM_BUMP_INTERVAL_MS - elapsed));
      streamBumpTimerRef.current.unref?.();
    }
  }, [bump]);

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

  const quit = useCallback(
    (code = 0) => {
      if (cleanedUpRef.current) return;
      cleanedUpRef.current = true;
      clearTimeout(toastTimerRef.current);
      clearTimeout(streamBumpTimerRef.current);
      streamBumpTimerRef.current = null;
      if (activeControllerRef.current && !activeControllerRef.current.signal.aborted) {
        activeControllerRef.current.abort();
      }
      onExitCode?.(code);
      exit();
    },
    [exit, onExitCode]
  );

  // Low-CPU spinner ticker: 600ms (~1.7 FPS) during normal busy wait, 200ms during brief 420ms diff reveal
  useEffect(() => {
    let tick = 0;
    const timer = setInterval(() => {
      const st = stateRef.current;
      if (!st || cleanedUpRef.current) return;
      const revealing = hasActiveDiffReveal(st.timeline);
      if (!st.busy && !revealing) return;
      tick++;
      if (!revealing && tick % 3 !== 0) return;
      st.spinnerFrame = (st.spinnerFrame + 1) % 1000;
      // Skip redundant render if streaming already refreshed recently
      if (!revealing && Date.now() - lastBumpAtRef.current < STREAM_BUMP_INTERVAL_MS) return;
      bump();
    }, 200);
    timer.unref?.();
    return () => clearInterval(timer);
  }, [bump]);

  const getPickerModels = useCallback(() => {
    const list = stateRef.current?.availableModels;
    return Array.isArray(list) && list.length > 0 ? list : VERIFIED_MODELS;
  }, []);

  const syncAvailableModels = useCallback(() => {
    const st = stateRef.current;
    if (!st || cleanedUpRef.current || st.modelsLoading) return;
    if (!config?.baseUrl || !config?.apiKey) return;
    st.modelsLoading = true;
    if (st.modal === "models") bump();
    fetchAvailableModels({ baseUrl: config.baseUrl, apiKey: config.apiKey, timeoutMs: 5000 })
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

  // Background npm update check & live /models sync sesuai paket API key
  useEffect(() => {
    syncAvailableModels();
    checkForUpdates()
      .then((info) => {
        if (cleanedUpRef.current || !info) return;
        stateRef.current.updateInfo = info;
        showToast(formatUpdateNotice(info), 6500);
      })
      .catch(() => {});
    return () => {
      clearTimeout(toastTimerRef.current);
      clearTimeout(streamBumpTimerRef.current);
      streamBumpTimerRef.current = null;
    };
  }, [showToast]);

  const pushSystem = useCallback(
    (text, level = "info") => {
      const st = stateRef.current;
      st.timeline.push({ kind: "system", text, level });
      st.scrollOffset = 0;
      st.hasUnreadBelow = false;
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
    st.modal = "trajectory";
    st.modalIdx = Math.max(items.length - 1, 0);
    st.trajectoryPeek = false;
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
      messagesRef.current.push({ role: "system", content: buildSystemPrompt(nextRoot) });

      st.workspaceRoot = nextRoot;
      st.workspaceName = basename(nextRoot) || nextRoot;
      st.gitBranch = readGitBranch(nextRoot);
      st.gitChangedFiles = readGitChangedFiles(nextRoot);
      st.workspaceFiles = collectWorkspaceFiles(nextRoot);
      st.undoCount = 0;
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
        st.undoCount = 0;
      }
      sessionIdRef.current = loaded.id;
      sessionTitleRef.current = loaded.title || "";
      messagesRef.current.length = 0;
      messagesRef.current.push(...loaded.messages);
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
    [config, showToast]
  );

  const handleSlashCommand = useCallback(
    (rawInput) => {
      const st = stateRef.current;
      const [cmd, ...rest] = rawInput.trim().split(/\s+/);
      const arg = rest.join(" ").trim();
      const normalizedCmd = cmd.toLowerCase();

      if (st.busy && ["/cd", "/workspace", "/ws", "/sessions", "/undo", "/compact", "/clear"].includes(normalizedCmd)) {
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
            config.model = resolveModelAlias(arg);
            try {
              saveConfig({ model: config.model });
            } catch {
              // ignore
            }
            if (st.timeline.length > 0) {
              pushSystem(`Model aktif diganti & disimpan sebagai default: ${config.model}`, "success");
            }
            showToast(`Model aktif & tersimpan: ${config.model}`);
          }
          return;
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
          const force = /--force|-f/i.test(arg);
          const res = initAgentsMd(workspaceRootRef.current, { force });
          if (res.created) {
            st.workspaceFiles = collectWorkspaceFiles(workspaceRootRef.current);
            st.gitChangedFiles = readGitChangedFiles(workspaceRootRef.current);
            if (messagesRef.current.length > 0 && messagesRef.current[0].role === "system") {
              messagesRef.current[0].content = buildSystemPrompt(workspaceRootRef.current);
            }
          }
          pushSystem(res.message, res.created ? "success" : "warn");
          return;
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
          const res = compactConversation(messagesRef.current);
          if (res.compacted) {
            st.lastPromptTokens = estimateMessagesTokens(messagesRef.current);
          }
          pushSystem(
            res.compacted
              ? `Riwayat diringkas (${res.removedCount} pesan lama di-compact, hemat ~${res.savedChars} karakter).`
              : "Riwayat percakapan masih singkat, belum perlu di-compact.",
            res.compacted ? "success" : "info"
          );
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
        case "/tokens":
          pushSystem(
            `Pemakaian token sesi: prompt=${usageTotals.prompt}, completion=${usageTotals.completion}, total=${usageTotals.total}`,
            "info"
          );
          return;
        case "/diff":
          try {
            const diff = execSync("git diff --stat", { cwd: workspaceRootRef.current, encoding: "utf8" }).trim();
            pushSystem(diff || "(belum ada perubahan git)", "info");
          } catch {
            pushSystem("(bukan repositori git atau git tidak tersedia)", "warn");
          }
          return;
        case "/clear":
          messagesRef.current.length = 1;
          sessionIdRef.current = createSessionId();
          sessionTitleRef.current = "";
          st.timeline = [];
          st.scrollOffset = 0;
          st.hasUnreadBelow = false;
          st.lastPromptTokens = 0;
          try {
            st.latestWorkspaceSession = getLatestSessionSummary(workspaceRootRef.current);
          } catch {
            st.latestWorkspaceSession = null;
          }
          st.workspaceFiles = collectWorkspaceFiles(workspaceRootRef.current);
          showToast("Riwayat percakapan di-reset (sesi baru dimulai).");
          return;
        case "/update":
          showToast("Mengecek versi terbaru di npm...", 3000);
          checkForUpdates({ force: true })
            .then((info) => {
              if (cleanedUpRef.current) return;
              if (info) {
                st.updateInfo = info;
                pushSystem(formatUpdateNotice(info), "warn");
                showToast(`Update tersedia: v${info.latestVersion}`, 4500);
              } else {
                st.updateInfo = null;
                pushSystem(
                  `Agentik Code v${VERSION} sudah versi terbaru (atau registry npm tidak terjangkau).`,
                  "success"
                );
                showToast("Sudah versi terbaru.", 2500);
              }
            })
            .catch(() => {
              if (!cleanedUpRef.current) showToast("Gagal mengecek update.", 2500);
            });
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

      if (trimmed.startsWith("/")) {
        handleSlashCommand(trimmed);
        return;
      }

      if (st.busy) {
        st.queuedPrompts.push(trimmed);
        showToast(
          `Masuk antrian (#${st.queuedPrompts.length}) — otomatis dikirim setelah giliran selesai · Esc tarik kembali`,
          3200
        );
        return;
      }

      const queuedImages = st.pendingAttachments.map((a) => a.path);
      st.pendingAttachments = [];
      const expanded = expandFileMentions(trimmed, workspaceRootRef.current, queuedImages);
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
      st.currentStep = 0;
      st.statusText = `Menghubungi ${config.model}...`;
      bump();

      messagesRef.current.push({ role: "user", content: expanded.content });
      activeControllerRef.current = new AbortController();

      let currentAssistant = null;
      const toolEntries = new Map();
      let wasAborted = false;

      try {
        await runAgentTurn({
          workspaceRoot: workspaceRootRef.current,
          messages: messagesRef.current,
          config,
          usageTotals,
          confirmAction,
          undoManager: undoManagerRef.current,
          signal: activeControllerRef.current.signal,
          io: { log: () => {}, error: () => {}, write: () => {} },
          onEvent: (ev) => {
            let isHighFreqDelta = false;
            switch (ev.type) {
              case "step_start":
                st.currentStep = ev.step || (st.currentStep || 0) + 1;
                currentAssistant = {
                  kind: "assistant",
                  step: st.currentStep,
                  startedAt: Date.now(),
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
              case "retry":
                st.statusText = `Koneksi/limit (${ev.reason}), coba ulang ${ev.attempt}/${ev.maxRetries}...`;
                break;
              case "reasoning_delta":
                isHighFreqDelta = true;
                if (currentAssistant) {
                  if (!st.timeline.includes(currentAssistant)) st.timeline.push(currentAssistant);
                  currentAssistant.reasoning += ev.chunk;
                  st.statusText = `${config.model} sedang berpikir...`;
                  if (st.scrollOffset > 0) st.hasUnreadBelow = true;
                }
                break;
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
                }
                if (st.scrollOffset > 0) st.hasUnreadBelow = true;
                break;
              }
              case "context_pruned":
                st.lastPromptTokens = estimateMessagesTokens(messagesRef.current);
                break;
              case "auto_compact":
                st.lastPromptTokens = estimateMessagesTokens(messagesRef.current);
                showToast(
                  `⚡ Auto-compact: ${ev.removedCount} pesan lama diringkas (hemat ~${Math.round((ev.savedChars || 0) / 4)} token).`,
                  3200
                );
                break;
              case "hook_result": {
                const failed = (ev.results || []).filter((r) => !r.ok);
                if (failed.length > 0) {
                  showToast(`⚠ Hook gagal (${ev.path}): ${failed[0].command}`, 3500);
                } else if (ev.results?.length > 0) {
                  showToast(`✓ Post-edit hook OK (${ev.results.length}): ${ev.path}`, 2400);
                }
                break;
              }
              case "turn_aborted":
                wasAborted = true;
                st.streamingTools = [];
                if (currentAssistant) currentAssistant.streaming = false;
                pushSystem("■ Giliran dibatalkan (Ctrl+C).", "warn");
                break;
              case "max_steps":
                pushSystem(`Mencapai batas maksimum ${ev.maxSteps} langkah pada giliran ini.`, "warn");
                break;
              case "loop_detected":
                pushSystem(`⚠ Loop dihentikan otomatis (${ev.reason || "pembacaan berulang"}).`, "warn");
                break;
            }
            if (isHighFreqDelta) {
              bumpStream();
            } else {
              bump();
            }
          },
        });
      } catch (err) {
        pushSystem(`Error: ${err.message}`, "error");
      } finally {
        const aborted = wasAborted || Boolean(activeControllerRef.current?.signal?.aborted);
        activeControllerRef.current = null;
        if (currentAssistant) currentAssistant.streaming = false;
        st.streamingTools = [];
        st.busy = false;
        st.statusText = "";
        st.gitBranch = readGitBranch(workspaceRootRef.current);
        st.gitChangedFiles = readGitChangedFiles(workspaceRootRef.current);
        st.workspaceFiles = collectWorkspaceFiles(workspaceRootRef.current);
        st.undoCount = undoManagerRef.current.count();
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
        bump();

        if (!cleanedUpRef.current && st.queuedPrompts.length > 0) {
          if (aborted) {
            if (!st.input) {
              const restored = st.queuedPrompts.shift();
              st.input = restored;
              st.cursor = restored.length;
            }
            const dropped = st.queuedPrompts.length;
            st.queuedPrompts.length = 0;
            showToast(
              dropped > 0
                ? `Giliran dibatalkan — 1 antrian dikembalikan ke chat box, ${dropped} lainnya dibersihkan.`
                : "Giliran dibatalkan — pesan antrian dikembalikan ke chat box.",
              3200
            );
          } else {
            const nextPrompt = st.queuedPrompts.shift();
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
    const onWheel = (direction) => {
      const st = stateRef.current;
      if (st.modal) return;
      const maxScroll = layoutRef.current.maxScroll || 0;
      if (direction === "up") {
        st.scrollOffset = Math.min(st.scrollOffset + 3, maxScroll);
      } else if (direction === "down") {
        st.scrollOffset = Math.max(st.scrollOffset - 3, 0);
        if (st.scrollOffset === 0) st.hasUnreadBelow = false;
      }
      bump();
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
          if (target && toggleTimelineClickTarget(target, st)) {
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
      draggingScrollbarRef.current = false;
      selectionDragRef.current = null;
      mouseEmitter.off?.("wheel", onWheel);
      mouseEmitter.off?.("pointer", onPointer);
    };
  }, [mouseEmitter, cols, bump, showToast]);

  // Native Ink v8 bracketed paste handler (fixes Windows Ctrl+V & multi-line paste)
  usePaste((pasted) => {
    const st = stateRef.current;
    if (st.modal || st.pendingConfirm || !pasted) return;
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

    if (key.pageUp || (key.shift && key.upArrow)) {
      st.scrollOffset = Math.min(st.scrollOffset + 8, maxScroll);
      bump();
      return;
    }
    if (key.pageDown || (key.shift && key.downArrow)) {
      st.scrollOffset = Math.max(st.scrollOffset - 8, 0);
      if (st.scrollOffset === 0) st.hasUnreadBelow = false;
      bump();
      return;
    }
    if (key.ctrl && key.upArrow) {
      st.scrollOffset = Math.min(st.scrollOffset + 3, maxScroll);
      bump();
      return;
    }
    if (key.ctrl && key.downArrow) {
      st.scrollOffset = 0;
      st.hasUnreadBelow = false;
      bump();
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
            saveConfig({ model: picked.id });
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
          if (picked.kind === "parent") {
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
      const items = buildTrajectoryItems(st.timeline);
      if (key.escape || (key.ctrl && input === "t")) {
        st.modal = null;
        st.trajectoryPeek = false;
      } else if (key.upArrow && items.length > 0) {
        st.modalIdx = (st.modalIdx - 1 + items.length) % items.length;
      } else if (key.downArrow && items.length > 0) {
        st.modalIdx = (st.modalIdx + 1) % items.length;
      } else if (input === " " && items.length > 0) {
        st.trajectoryPeek = !st.trajectoryPeek;
      } else if (key.return && items.length > 0) {
        const picked = items[st.modalIdx % items.length];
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
      }
      bump();
      return;
    }

    if (st.modal === "help") {
      if (key.escape || key.return || input === "q") {
        st.modal = null;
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
      const shownCount = Math.min(suggestions.length, 6);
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
      process.stdout.write(`${oscBg}${oscFg}`);
    } catch {
      // ignore
    }
  }, [activePalette?.bg, activePalette?.text]);

  const handleLayout = useCallback((layout) => {
    layoutRef.current = layout;
    stateRef.current.maxScroll = layout.maxScroll;
  }, []);

  return h(AgentikTuiView, {
    state: stateRef.current,
    cols,
    rows,
    onLayout: handleLayout,
  });
}

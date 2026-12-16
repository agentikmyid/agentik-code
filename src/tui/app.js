import { execSync } from "node:child_process";
import { basename, dirname } from "node:path";
import { buildSystemPrompt, readGitBranch, readGitChangedFiles, runAgentTurn } from "../agent.js";
import { resolveModelAlias, VERIFIED_MODELS, VERSION } from "../config.js";
import {
  appendPromptHistory,
  collectWorkspaceFiles,
  compactConversation,
  createSessionId,
  createUndoManager,
  expandFileMentions,
  listSessions,
  listWorkspaceBrowserEntries,
  loadPromptHistory,
  loadRecentWorkspaces,
  loadSession,
  recordRecentWorkspace,
  resolveWorkspaceTarget,
  saveSession,
} from "../session.js";
import { checkForUpdates, formatUpdateNotice } from "../update.js";
import { applyClassicWindowsConsoleFont, copyToClipboard } from "./console.js";
import {
  buildTrajectoryItems,
  extractCopyTarget,
  getAtMentionContext,
  getConfirmOptions,
  getFileSuggestions,
  getModelContextLimit,
  getSlashSuggestions,
  resolveSlashEnter,
} from "./constants.js";
import { createInputParser } from "./input.js";
import { renderTuiFrame } from "./render.js";
import { theme } from "./text.js";

export {
  buildTrajectoryItems,
  extractCopyTarget,
  getAtMentionContext,
  getModelContextLimit,
  getSlashSuggestions,
  resolveSlashEnter,
  renderTuiFrame,
};

/**
 * Run the full-screen OpenCode-style TUI with AGENTIK Executive Command Center theme.
 */
export async function runTuiApp({ workspaceRoot, config, usageTotals, initialSession = null }) {
  const stdin = process.stdin;
  const stdout = process.stdout;
  const parseInput = createInputParser();
  let undoManager = createUndoManager(workspaceRoot);

  let sessionId = initialSession?.id || createSessionId();
  let sessionTitle = initialSession?.title || "";
  const messages = initialSession?.messages?.length
    ? initialSession.messages
    : [{ role: "system", content: buildSystemPrompt(workspaceRoot) }];

  if (initialSession?.usageTotals) {
    usageTotals.prompt += initialSession.usageTotals.prompt || 0;
    usageTotals.completion += initialSession.usageTotals.completion || 0;
    usageTotals.total += initialSession.usageTotals.total || 0;
  }

  const getLatestPromptTokens = (timeline) => {
    if (!Array.isArray(timeline)) return 0;
    for (let i = timeline.length - 1; i >= 0; i--) {
      const pt = timeline[i]?.telemetry?.usage?.prompt_tokens;
      if (typeof pt === "number" && pt > 0) return pt;
    }
    return 0;
  };

  const estimateMessagesTokens = (msgs) => {
    let chars = 0;
    for (const m of msgs) {
      chars += typeof m.content === "string" ? m.content.length : JSON.stringify(m.content || "").length;
      if (m.tool_calls) chars += JSON.stringify(m.tool_calls).length;
    }
    return Math.ceil(chars / 4);
  };

  const state = {
    workspaceRoot,
    workspaceName: basename(workspaceRoot) || workspaceRoot,
    gitBranch: readGitBranch(workspaceRoot),
    gitChangedFiles: readGitChangedFiles(workspaceRoot),
    workspaceFiles: collectWorkspaceFiles(workspaceRoot),
    undoCount: 0,
    sidebarOpen: true,
    browseDir: workspaceRoot,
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
    queuedPrompts: [],
    statusText: "",
    spinnerFrame: 0,
    modal: null,
    modalIdx: Math.max(
      VERIFIED_MODELS.findIndex((m) => m.id === config.model),
      0
    ),
    sessionList: [],
    slashIdx: 0,
    fileIdx: 0,
    pendingConfirm: null,
    updateInfo: null,
    toast: initialSession ? `Melanjutkan sesi: ${initialSession.title || initialSession.id}` : "",
  };

  let activeController = null;
  let toastTimer = null;
  let spinnerTimer = null;
  let renderScheduled = false;
  let lastIdleSigintAt = 0;
  let cleanedUp = false;
  let resolveExit;
  let lastLayout = { entryLineOffsets: new Map(), totalContentLines: 0, viewportHeight: 1 };

  const exitPromise = new Promise((resolve) => {
    resolveExit = resolve;
  });

  const showToast = (msg, durationMs = 2600) => {
    state.toast = msg;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      state.toast = "";
      scheduleRender();
    }, durationMs);
    toastTimer.unref?.();
    scheduleRender();
  };

  const renderNow = () => {
    renderScheduled = false;
    if (cleanedUp) return;
    const cols = stdout.columns || 100;
    const rows = stdout.rows || 30;
    const { frame, maxScroll, entryLineOffsets, totalContentLines, viewportHeight } = renderTuiFrame(
      state,
      cols,
      rows
    );
    state.maxScroll = maxScroll;
    lastLayout = { entryLineOffsets, totalContentLines, viewportHeight };
    if (state.scrollOffset > maxScroll) state.scrollOffset = maxScroll;
    stdout.write(frame);
  };

  const scheduleRender = () => {
    if (renderScheduled || cleanedUp) return;
    renderScheduled = true;
    setImmediate(renderNow);
  };

  const startSpinnerTicker = () => {
    if (spinnerTimer) return;
    spinnerTimer = setInterval(() => {
      state.spinnerFrame++;
      scheduleRender();
    }, 100);
    spinnerTimer.unref?.();
  };

  const stopSpinnerTicker = () => {
    if (!spinnerTimer) return;
    clearInterval(spinnerTimer);
    spinnerTimer = null;
  };

  const restoreTerminal = () => {
    try {
      if (stdin.isTTY && stdin.setRawMode) stdin.setRawMode(false);
    } catch {
      // ignore
    }
    try {
      // Restore mouse, bracketed paste, cursor, OSC 11/10 default colors, and exit alternate screen
      stdout.write("\x1b[?1000l\x1b[?1006l\x1b[?2004l\x1b[?25h\x1b]111\x07\x1b]110\x07\x1b[?1049l");
    } catch {
      // ignore
    }
  };

  const cleanup = () => {
    if (cleanedUp) return;
    cleanedUp = true;
    stopSpinnerTicker();
    clearTimeout(toastTimer);
    stdin.off("data", onData);
    stdout.off("resize", onResize);
    process.off("SIGINT", onSigint);
    process.off("exit", restoreTerminal);
    restoreTerminal();
  };

  const quit = (code = 0) => {
    if (activeController && !activeController.signal.aborted) {
      activeController.abort();
    }
    cleanup();
    resolveExit(code);
  };

  const pushSystem = (text, level = "info") => {
    state.timeline.push({ kind: "system", text, level });
    state.scrollOffset = 0;
    state.hasUnreadBelow = false;
    scheduleRender();
  };

  const copyLatestOutput = (mode = "all") => {
    const target = extractCopyTarget(state.timeline, mode);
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
  };

  const openWorkspaceModal = (startDir = workspaceRoot) => {
    state.browseDir = startDir;
    state.workspaceBrowser = listWorkspaceBrowserEntries(
      startDir,
      workspaceRoot,
      loadRecentWorkspaces()
    );
    state.modal = "workspace";
    state.modalIdx = 0;
    scheduleRender();
  };

  const openTrajectoryModal = () => {
    const items = buildTrajectoryItems(state.timeline);
    state.modal = "trajectory";
    state.modalIdx = Math.max(items.length - 1, 0);
    state.trajectoryPeek = false;
    scheduleRender();
  };

  const toggleCollapsedBlocks = () => {
    state.collapsedBlocks = !state.collapsedBlocks;
    showToast(
      state.collapsedBlocks
        ? "Blok thinking & tool diringkas (/collapse untuk buka)"
        : "Blok thinking & tool ditampilkan penuh",
      2600
    );
  };

  const switchWorkspace = (rawTarget) => {
    let nextRoot;
    try {
      nextRoot = resolveWorkspaceTarget(workspaceRoot, rawTarget);
    } catch (err) {
      showToast(err.message, 3200);
      return false;
    }
    if (!nextRoot) return false;

    // Auto-save current session before switching if there was conversation
    if (messages.length > 1) {
      try {
        saveSession({
          id: sessionId,
          workspaceRoot,
          model: config.model,
          title: sessionTitle || basename(workspaceRoot),
          usageTotals,
          messages,
          timeline: state.timeline,
        });
      } catch {
        // ignore save errors
      }
    }

    workspaceRoot = nextRoot;
    try {
      recordRecentWorkspace(workspaceRoot);
    } catch {
      // ignore disk errors
    }

    undoManager = createUndoManager(workspaceRoot);
    sessionId = createSessionId();
    sessionTitle = "";
    messages.length = 0;
    messages.push({ role: "system", content: buildSystemPrompt(workspaceRoot) });

    state.workspaceRoot = workspaceRoot;
    state.workspaceName = basename(workspaceRoot) || workspaceRoot;
    state.gitBranch = readGitBranch(workspaceRoot);
    state.gitChangedFiles = readGitChangedFiles(workspaceRoot);
    state.workspaceFiles = collectWorkspaceFiles(workspaceRoot);
    state.undoCount = 0;
    state.timeline = [];
    state.scrollOffset = 0;
    state.hasUnreadBelow = false;
    state.lastPromptTokens = 0;
    state.modal = null;
    showToast(`Workspace pindah ke: ${workspaceRoot}`, 3200);
    scheduleRender();
    return true;
  };

  const handleSlashCommand = (rawInput) => {
    const [cmd, ...rest] = rawInput.trim().split(/\s+/);
    const arg = rest.join(" ").trim();
    const normalizedCmd = cmd.toLowerCase();
    if (state.busy && ["/cd", "/workspace", "/ws", "/sessions", "/undo", "/compact", "/clear"].includes(normalizedCmd)) {
      showToast(`Tunggu agent selesai (atau Ctrl+C) sebelum menjalankan ${normalizedCmd}`, 3000);
      return;
    }
    switch (normalizedCmd) {
      case "/exit":
      case "/quit":
        quit(0);
        return;
      case "/help":
        state.modal = "help";
        scheduleRender();
        return;
      case "/models":
        state.modal = "models";
        state.modalIdx = Math.max(
          VERIFIED_MODELS.findIndex((m) => m.id === config.model),
          0
        );
        scheduleRender();
        return;
      case "/model":
        if (!arg) {
          state.modal = "models";
          state.modalIdx = Math.max(
            VERIFIED_MODELS.findIndex((m) => m.id === config.model),
            0
          );
          scheduleRender();
        } else {
          config.model = resolveModelAlias(arg);
          if (state.timeline.length > 0) {
            pushSystem(`Model aktif diganti ke: ${config.model}`, "success");
          }
          showToast(`Model aktif: ${config.model}`);
        }
        return;
      case "/cd":
      case "/workspace":
      case "/ws":
        if (!arg) {
          openWorkspaceModal(workspaceRoot);
        } else {
          switchWorkspace(arg);
        }
        return;
      case "/sessions":
        state.sessionList = listSessions(undefined, 15);
        state.modal = "sessions";
        state.modalIdx = 0;
        scheduleRender();
        return;
      case "/undo": {
        const undone = undoManager.undoLast();
        state.undoCount = undoManager.count();
        state.gitChangedFiles = readGitChangedFiles(workspaceRoot);
        pushSystem(undone.message, undone.ok ? "success" : "warn");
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
        state.sidebarOpen = !state.sidebarOpen;
        showToast(state.sidebarOpen ? "Sidebar kanan AKTIF (Ctrl+B)" : "Sidebar kanan DISEMBUNYIKAN (Ctrl+B)");
        return;
      case "/compact": {
        const res = compactConversation(messages);
        if (res.compacted) {
          state.lastPromptTokens = estimateMessagesTokens(messages);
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
        if (state.timeline.length > 0) {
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
          const diff = execSync("git diff --stat", { cwd: workspaceRoot, encoding: "utf8" }).trim();
          pushSystem(diff || "(belum ada perubahan git)", "info");
        } catch {
          pushSystem("(bukan repositori git atau git tidak tersedia)", "warn");
        }
        return;
      case "/clear":
        messages.length = 1;
        sessionId = createSessionId();
        sessionTitle = "";
        state.timeline = [];
        state.scrollOffset = 0;
        state.hasUnreadBelow = false;
        state.lastPromptTokens = 0;
        state.workspaceFiles = collectWorkspaceFiles(workspaceRoot);
        showToast("Riwayat percakapan di-reset (sesi baru dimulai).");
        return;
      case "/update":
        showToast("Mengecek versi terbaru di npm...", 3000);
        checkForUpdates({ force: true })
          .then((info) => {
            if (cleanedUp) return;
            if (info) {
              state.updateInfo = info;
              pushSystem(formatUpdateNotice(info), "warn");
              showToast(`Update tersedia: v${info.latestVersion}`, 4500);
            } else {
              state.updateInfo = null;
              pushSystem(
                `Agentik Code v${VERSION} sudah versi terbaru (atau registry npm tidak terjangkau).`,
                "success"
              );
              showToast("Sudah versi terbaru.", 2500);
            }
          })
          .catch(() => {
            if (!cleanedUp) showToast("Gagal mengecek update.", 2500);
          });
        return;
      default:
        showToast(`Slash command tidak dikenal: ${cmd} (ketik /help)`);
    }
  };

  const confirmAction = (toolName, args, opts = {}) => {
    return new Promise((resolve, reject) => {
      const toolEntry = state.timeline.find((e) => e.kind === "tool" && e.id === opts.id);
      if (toolEntry) toolEntry.status = "confirm";
      state.scrollOffset = 0;

      const onAbort = () => {
        state.pendingConfirm = null;
        scheduleRender();
        const err = new Error("Dibatalkan oleh user.");
        err.name = "AbortError";
        reject(err);
      };

      if (opts.signal?.aborted) {
        onAbort();
        return;
      }
      opts.signal?.addEventListener("abort", onAbort, { once: true });

      state.pendingConfirm = {
        toolId: opts.id,
        toolName,
        args,
        summary: opts.summary || toolName,
        selectedIdx: 0,
        showFullDiff: false,
        toggleDiff: () => {
          if (!state.pendingConfirm) return;
          const next = !state.pendingConfirm.showFullDiff;
          state.pendingConfirm.showFullDiff = next;
          if (toolEntry) toolEntry.showFullDiff = next;
          state.scrollOffset = 0;
          state.hasUnreadBelow = false;
          showToast(next ? "Menampilkan diff penuh (PgUp/Dn untuk scroll)." : "Diff diringkas kembali.", 2400);
          scheduleRender();
        },
        resolve: (decision) => {
          opts.signal?.removeEventListener("abort", onAbort);
          state.pendingConfirm = null;
          if (toolEntry && (decision === true || decision === "always")) {
            toolEntry.status = "running";
          }
          scheduleRender();
          resolve(decision);
        },
        cancel: () => {
          opts.signal?.removeEventListener("abort", onAbort);
          state.pendingConfirm = null;
          if (activeController && !activeController.signal.aborted) {
            activeController.abort();
          }
          scheduleRender();
          const err = new Error("Dibatalkan oleh user.");
          err.name = "AbortError";
          reject(err);
        },
      };
      scheduleRender();
    });
  };

  const submitPrompt = async (text) => {
    const trimmed = text.trim();
    if (!trimmed) return;

    state.history.push(text);
    try {
      appendPromptHistory(trimmed);
    } catch {
      // ignore disk write issues
    }
    state.historyIdx = -1;
    state.draftInput = "";
    state.input = "";
    state.cursor = 0;
    state.slashIdx = 0;
    state.fileIdx = 0;

    if (trimmed.startsWith("/")) {
      handleSlashCommand(trimmed);
      return;
    }

    if (state.busy) {
      state.queuedPrompts.push(trimmed);
      showToast(
        `Masuk antrian (#${state.queuedPrompts.length}) — otomatis dikirim setelah giliran selesai · Esc tarik kembali`,
        3200
      );
      scheduleRender();
      return;
    }

    const expanded = expandFileMentions(trimmed, workspaceRoot);
    if (!sessionTitle) {
      sessionTitle = trimmed.split(/\r?\n/)[0].slice(0, 60);
    }

    state.timeline.push({ kind: "user", text: trimmed, attached: expanded.attached });
    state.scrollOffset = 0;
    state.hasUnreadBelow = false;
    state.busy = true;
    state.busyStartedAt = Date.now();
    state.statusText = `Menghubungi ${config.model}...`;
    startSpinnerTicker();
    scheduleRender();

    messages.push({ role: "user", content: expanded.content });
    activeController = new AbortController();

    let currentAssistant = null;
    const toolEntries = new Map();
    let wasAborted = false;

    try {
      await runAgentTurn({
        workspaceRoot,
        messages,
        config,
        usageTotals,
        confirmAction,
        undoManager,
        signal: activeController.signal,
        io: { log: () => {}, error: () => {}, write: () => {} },
        onEvent: (ev) => {
          switch (ev.type) {
            case "step_start":
              currentAssistant = { kind: "assistant", model: ev.model || config.model, reasoning: "", text: "" };
              state.statusText = `Menunggu ${ev.model}...`;
              break;
            case "retry":
              state.statusText = `Koneksi/limit (${ev.reason}), coba ulang ${ev.attempt}/${ev.maxRetries}...`;
              break;
            case "reasoning_delta":
              if (currentAssistant) {
                if (!state.timeline.includes(currentAssistant)) {
                  state.timeline.push(currentAssistant);
                }
                currentAssistant.reasoning += ev.chunk;
                state.statusText = `${config.model} sedang berpikir...`;
                if (state.scrollOffset > 0) state.hasUnreadBelow = true;
              }
              break;
            case "text_delta":
              if (currentAssistant) {
                if (!state.timeline.includes(currentAssistant)) {
                  state.timeline.push(currentAssistant);
                }
                currentAssistant.text += ev.chunk;
                state.statusText = `${config.model} menulis jawaban...`;
                if (state.scrollOffset > 0) state.hasUnreadBelow = true;
              }
              break;
            case "assistant_done":
              if (ev.usage?.prompt_tokens > 0) {
                state.lastPromptTokens = ev.usage.prompt_tokens;
              }
              if (currentAssistant) {
                currentAssistant.telemetry = {
                  step: ev.step,
                  model: ev.model,
                  durationMs: ev.durationMs,
                  usage: ev.usage,
                };
                if (!state.timeline.includes(currentAssistant) && config.verbose) {
                  state.timeline.push(currentAssistant);
                }
              }
              currentAssistant = null;
              break;
            case "tool_start": {
              const entry = {
                kind: "tool",
                id: ev.id,
                name: ev.name,
                args: ev.args,
                summary: ev.summary,
                previousContent: ev.previousContent ?? null,
                status: "running",
                preview: "",
                fullPreview: "",
                durationMs: undefined,
              };
              toolEntries.set(ev.id, entry);
              state.timeline.push(entry);
              state.statusText = `Menjalankan ${ev.name}...`;
              if (state.scrollOffset > 0) state.hasUnreadBelow = true;
              break;
            }
            case "tool_end": {
              const entry = toolEntries.get(ev.id);
              if (entry) {
                entry.durationMs = ev.durationMs;
                if (ev.ok) {
                  entry.status = "ok";
                  const fullText = String(ev.result || "");
                  entry.fullPreview = fullText.slice(0, 3000);
                  entry.preview = fullText
                    .split(/\r?\n/)
                    .slice(0, 5)
                    .join("\n")
                    .slice(0, 400);
                } else if (ev.declined) {
                  entry.status = "declined";
                } else if (ev.aborted) {
                  entry.status = "aborted";
                } else {
                  entry.status = "error";
                  entry.preview = ev.error || "Tool error";
                }
              }
              if (state.scrollOffset > 0) state.hasUnreadBelow = true;
              break;
            }
            case "turn_aborted":
              wasAborted = true;
              pushSystem("■ Giliran dibatalkan (Ctrl+C).", "warn");
              break;
            case "max_steps":
              pushSystem(`Mencapai batas maksimum ${ev.maxSteps} langkah pada giliran ini.`, "warn");
              break;
          }
          scheduleRender();
        },
      });
    } catch (err) {
      pushSystem(`Error: ${err.message}`, "error");
    } finally {
      const aborted = wasAborted || Boolean(activeController?.signal?.aborted);
      activeController = null;
      state.busy = false;
      state.statusText = "";
      state.gitBranch = readGitBranch(workspaceRoot);
      state.gitChangedFiles = readGitChangedFiles(workspaceRoot);
      state.workspaceFiles = collectWorkspaceFiles(workspaceRoot);
      state.undoCount = undoManager.count();
      try {
        saveSession({
          id: sessionId,
          workspaceRoot,
          model: config.model,
          title: sessionTitle,
          usageTotals,
          messages,
          timeline: state.timeline,
        });
      } catch {
        // ignore auto-save errors
      }
      stopSpinnerTicker();
      scheduleRender();

      if (!cleanedUp && state.queuedPrompts.length > 0) {
        if (aborted) {
          if (!state.input) {
            const restored = state.queuedPrompts.shift();
            state.input = restored;
            state.cursor = restored.length;
          }
          const dropped = state.queuedPrompts.length;
          state.queuedPrompts.length = 0;
          showToast(
            dropped > 0
              ? `Giliran dibatalkan — 1 antrian dikembalikan ke chat box, ${dropped} lainnya dibersihkan.`
              : "Giliran dibatalkan — pesan antrian dikembalikan ke chat box.",
            3200
          );
        } else {
          const nextPrompt = state.queuedPrompts.shift();
          setImmediate(() => {
            if (!cleanedUp && !state.busy && nextPrompt) {
              void submitPrompt(nextPrompt);
            }
          });
        }
      }
    }
  };

  const handleSigintKey = () => {
    if (state.modal) {
      state.modal = null;
      scheduleRender();
      return;
    }
    if (state.pendingConfirm) {
      state.pendingConfirm.cancel();
      return;
    }
    if (activeController && !activeController.signal.aborted) {
      activeController.abort();
      return;
    }
    if (state.input.length > 0) {
      state.input = "";
      state.cursor = 0;
      showToast("Input dibersihkan.");
      return;
    }
    const now = Date.now();
    if (now - lastIdleSigintAt < 2000) {
      quit(0);
      return;
    }
    lastIdleSigintAt = now;
    showToast("Tekan Ctrl+C lagi dalam 2 detik atau ketik /exit untuk keluar", 2000);
  };

  const onSigint = () => handleSigintKey();
  const onResize = () => scheduleRender();

  const onData = (chunk) => {
    const events = parseInput(chunk);
    for (const ev of events) {
      if (ev.type === "mouse") {
        if (ev.action === "wheel_up") {
          state.scrollOffset = Math.min(state.scrollOffset + 3, state.maxScroll);
          scheduleRender();
        } else if (ev.action === "wheel_down") {
          state.scrollOffset = Math.max(state.scrollOffset - 3, 0);
          if (state.scrollOffset === 0) state.hasUnreadBelow = false;
          scheduleRender();
        }
        continue;
      }

      if (ev.type === "paste") {
        if (state.modal || state.pendingConfirm) continue;
        state.input = state.input.slice(0, state.cursor) + ev.text + state.input.slice(state.cursor);
        state.cursor += ev.text.length;
        scheduleRender();
        continue;
      }

      if (ev.ctrl && ev.name === "c") {
        handleSigintKey();
        continue;
      }

      if (ev.name === "pageup" || (ev.shift && ev.name === "up")) {
        state.scrollOffset = Math.min(state.scrollOffset + 8, state.maxScroll);
        scheduleRender();
        continue;
      }
      if (ev.name === "pagedown" || (ev.shift && ev.name === "down")) {
        state.scrollOffset = Math.max(state.scrollOffset - 8, 0);
        if (state.scrollOffset === 0) state.hasUnreadBelow = false;
        scheduleRender();
        continue;
      }
      if (ev.ctrl && ev.name === "down") {
        state.scrollOffset = 0;
        state.hasUnreadBelow = false;
        scheduleRender();
        continue;
      }

      if (state.modal === "models") {
        if (ev.name === "escape" || (ev.ctrl && ev.name === "p")) {
          state.modal = null;
        } else if (ev.name === "up") {
          state.modalIdx = (state.modalIdx - 1 + VERIFIED_MODELS.length) % VERIFIED_MODELS.length;
        } else if (ev.name === "down") {
          state.modalIdx = (state.modalIdx + 1) % VERIFIED_MODELS.length;
        } else if (ev.name === "enter") {
          const picked = VERIFIED_MODELS[state.modalIdx];
          if (picked) {
            config.model = picked.id;
            showToast(`Model aktif: ${picked.id}`);
          }
          state.modal = null;
        }
        scheduleRender();
        continue;
      }

      if (state.modal === "workspace") {
        const entries = state.workspaceBrowser || [];
        if (ev.name === "escape" || (ev.ctrl && ev.name === "o")) {
          state.modal = null;
        } else if (ev.name === "up" && entries.length > 0) {
          state.modalIdx = (state.modalIdx - 1 + entries.length) % entries.length;
        } else if (ev.name === "down" && entries.length > 0) {
          state.modalIdx = (state.modalIdx + 1) % entries.length;
        } else if (ev.name === "left" || ev.name === "backspace") {
          const parent = dirname(state.browseDir || workspaceRoot);
          if (parent && parent !== state.browseDir) {
            openWorkspaceModal(parent);
            continue;
          }
        } else if (ev.name === "right" && entries.length > 0) {
          const picked = entries[state.modalIdx];
          if (picked && picked.path) {
            openWorkspaceModal(picked.path);
            continue;
          }
        } else if (ev.name === "enter" && entries.length > 0) {
          const picked = entries[state.modalIdx];
          if (picked) {
            if (picked.kind === "parent") {
              openWorkspaceModal(picked.path);
              continue;
            }
            switchWorkspace(picked.path);
            continue;
          }
        }
        scheduleRender();
        continue;
      }

      if (state.modal === "sessions") {
        const list = state.sessionList || [];
        if (ev.name === "escape") {
          state.modal = null;
        } else if (ev.name === "up" && list.length > 0) {
          const cap = Math.min(list.length, 10);
          state.modalIdx = (state.modalIdx - 1 + cap) % cap;
        } else if (ev.name === "down" && list.length > 0) {
          const cap = Math.min(list.length, 10);
          state.modalIdx = (state.modalIdx + 1) % cap;
        } else if (ev.name === "enter") {
          const picked = list[state.modalIdx];
          if (picked) {
            const loaded = loadSession(picked.id);
            if (loaded && Array.isArray(loaded.messages) && loaded.messages.length > 0) {
              sessionId = loaded.id;
              sessionTitle = loaded.title || "";
              messages.length = 0;
              messages.push(...loaded.messages);
              state.timeline = Array.isArray(loaded.timeline) ? [...loaded.timeline] : [];
              state.scrollOffset = 0;
              state.hasUnreadBelow = false;
              state.lastPromptTokens = getLatestPromptTokens(state.timeline);
              if (loaded.model) config.model = loaded.model;
              showToast(`Melanjutkan sesi: ${loaded.title || loaded.id}`);
            }
          }
          state.modal = null;
        }
        scheduleRender();
        continue;
      }

      if (state.modal === "trajectory") {
        const items = buildTrajectoryItems(state.timeline);
        if (ev.name === "escape" || (ev.ctrl && ev.name === "t")) {
          state.modal = null;
          state.trajectoryPeek = false;
        } else if (ev.name === "up" && items.length > 0) {
          state.modalIdx = (state.modalIdx - 1 + items.length) % items.length;
        } else if (ev.name === "down" && items.length > 0) {
          state.modalIdx = (state.modalIdx + 1) % items.length;
        } else if (ev.ch === " " && items.length > 0) {
          state.trajectoryPeek = !state.trajectoryPeek;
        } else if (ev.name === "enter" && items.length > 0) {
          const picked = items[state.modalIdx % items.length];
          if (picked && lastLayout.entryLineOffsets?.has(picked.timelineIndex)) {
            const lineIdx = lastLayout.entryLineOffsets.get(picked.timelineIndex);
            const desiredEnd = Math.min(lastLayout.totalContentLines, lineIdx + lastLayout.viewportHeight - 1);
            state.scrollOffset = Math.max(
              0,
              Math.min(lastLayout.totalContentLines - desiredEnd, state.maxScroll)
            );
            if (state.scrollOffset === 0) state.hasUnreadBelow = false;
            showToast(`Lompat ke: ${picked.label.slice(0, 56)}`, 2400);
          }
          state.modal = null;
          state.trajectoryPeek = false;
        }
        scheduleRender();
        continue;
      }

      if (state.modal === "help") {
        if (ev.name === "escape" || ev.name === "enter" || ev.ch === "q") {
          state.modal = null;
          scheduleRender();
        }
        continue;
      }

      // Inline confirmation active: arrow navigation (↑/↓/←/→/Tab + Enter) + instant Y/N/A/D/Esc
      if (state.pendingConfirm) {
        const confirmOptions = getConfirmOptions(state.pendingConfirm);
        const total = confirmOptions.length;
        const cur = state.pendingConfirm.selectedIdx ?? 0;
        const applyConfirmAction = (action) => {
          if (action === "allow") {
            state.pendingConfirm.resolve(true);
          } else if (action === "deny") {
            state.pendingConfirm.resolve(false);
          } else if (action === "always") {
            state.pendingConfirm.resolve("always");
            showToast("Mode AUTO-APPROVE aktif untuk sesi ini.");
          } else if (action === "toggle_diff") {
            state.pendingConfirm.toggleDiff?.();
          } else if (action === "cancel") {
            state.pendingConfirm.cancel();
          }
        };

        const lower = (ev.ch || "").toLowerCase();
        if (ev.name === "up" || ev.name === "left" || (ev.name === "tab" && ev.shift)) {
          state.pendingConfirm.selectedIdx = (cur - 1 + total) % total;
          scheduleRender();
        } else if (ev.name === "down" || ev.name === "right" || ev.name === "tab") {
          state.pendingConfirm.selectedIdx = (cur + 1) % total;
          scheduleRender();
        } else if (ev.name === "enter") {
          applyConfirmAction(confirmOptions[cur % total].action);
        } else if (ev.name === "end") {
          state.scrollOffset = 0;
          state.hasUnreadBelow = false;
          scheduleRender();
        } else if (lower === "y") {
          applyConfirmAction("allow");
        } else if (lower === "n") {
          applyConfirmAction("deny");
        } else if (lower === "a") {
          applyConfirmAction("always");
        } else if (lower === "d" && confirmOptions.some((o) => o.action === "toggle_diff")) {
          applyConfirmAction("toggle_diff");
        } else if (ev.name === "escape") {
          applyConfirmAction("cancel");
        }
        continue;
      }

      if (ev.ctrl && ev.name === "p") {
        state.modal = "models";
        state.modalIdx = Math.max(
          VERIFIED_MODELS.findIndex((m) => m.id === config.model),
          0
        );
        scheduleRender();
        continue;
      }
      if (ev.ctrl && ev.name === "o" && !state.busy) {
        openWorkspaceModal(workspaceRoot);
        continue;
      }
      if (ev.ctrl && ev.name === "b") {
        state.sidebarOpen = !state.sidebarOpen;
        showToast(state.sidebarOpen ? "Sidebar kanan AKTIF" : "Sidebar kanan DISEMBUNYIKAN");
        continue;
      }
      if (ev.ctrl && ev.name === "y") {
        copyLatestOutput("all");
        continue;
      }
      if (ev.ctrl && ev.name === "t") {
        openTrajectoryModal();
        continue;
      }
      if (ev.ctrl && ev.name === "l") {
        scheduleRender();
        continue;
      }
      if (ev.ctrl && ev.name === "d" && !state.busy && state.input.length === 0) {
        quit(0);
        return;
      }

      const suggestions = getSlashSuggestions(state.input);
      if (suggestions.length > 0) {
        const shownCount = Math.min(suggestions.length, 6);
        if (ev.name === "tab") {
          const pick = suggestions[state.slashIdx % shownCount];
          state.input = pick.args ? `${pick.cmd} ` : pick.cmd;
          state.cursor = state.input.length;
          state.slashIdx = 0;
          scheduleRender();
          continue;
        }
        if (ev.name === "up") {
          state.slashIdx = (state.slashIdx - 1 + shownCount) % shownCount;
          scheduleRender();
          continue;
        }
        if (ev.name === "down") {
          state.slashIdx = (state.slashIdx + 1) % shownCount;
          scheduleRender();
          continue;
        }
        if (ev.name === "enter" && !ev.shift && !ev.alt) {
          const resolved = resolveSlashEnter(state.input, state.slashIdx);
          state.input = resolved;
          state.cursor = state.input.length;
          state.slashIdx = 0;
          submitPrompt(state.input);
          continue;
        }
      }

      const filePopup = getFileSuggestions(state);
      if (filePopup.items.length > 0 && filePopup.ctx) {
        const count = filePopup.items.length;
        if (ev.name === "up") {
          state.fileIdx = (state.fileIdx - 1 + count) % count;
          scheduleRender();
          continue;
        }
        if (ev.name === "down") {
          state.fileIdx = (state.fileIdx + 1) % count;
          scheduleRender();
          continue;
        }
        if (ev.name === "tab" || (ev.name === "enter" && !ev.shift && !ev.alt)) {
          const chosen = filePopup.items[state.fileIdx % count];
          const insertion = `@${chosen} `;
          state.input =
            state.input.slice(0, filePopup.ctx.start) +
            insertion +
            state.input.slice(filePopup.ctx.end);
          state.cursor = filePopup.ctx.start + insertion.length;
          state.fileIdx = 0;
          scheduleRender();
          continue;
        }
      }

      if ((ev.name === "enter" && (ev.shift || ev.alt)) || (ev.ctrl && ev.name === "j")) {
        state.input = state.input.slice(0, state.cursor) + "\n" + state.input.slice(state.cursor);
        state.cursor++;
        scheduleRender();
      } else if (ev.name === "enter") {
        submitPrompt(state.input);
      } else if (ev.name === "escape" && !state.input && state.queuedPrompts.length > 0) {
        const popped = state.queuedPrompts.pop();
        state.input = popped;
        state.cursor = popped.length;
        showToast("Pesan antrian dikembalikan ke chat box.");
        scheduleRender();
      } else if (ev.name === "backspace") {
        if (state.cursor > 0) {
          state.input = state.input.slice(0, state.cursor - 1) + state.input.slice(state.cursor);
          state.cursor--;
          state.slashIdx = 0;
          scheduleRender();
        }
      } else if (ev.name === "delete") {
        if (state.cursor < state.input.length) {
          state.input = state.input.slice(0, state.cursor) + state.input.slice(state.cursor + 1);
          scheduleRender();
        }
      } else if (ev.name === "left") {
        if (state.cursor > 0) {
          state.cursor--;
          scheduleRender();
        }
      } else if (ev.name === "right") {
        if (state.cursor < state.input.length) {
          state.cursor++;
          scheduleRender();
        }
      } else if (ev.name === "home" || (ev.ctrl && ev.name === "a")) {
        state.cursor = 0;
        scheduleRender();
      } else if (ev.ctrl && ev.name === "e" && state.input.length === 0) {
        toggleCollapsedBlocks();
      } else if (ev.name === "end" || (ev.ctrl && ev.name === "e")) {
        state.cursor = state.input.length;
        state.scrollOffset = 0;
        state.hasUnreadBelow = false;
        scheduleRender();
      } else if (ev.ctrl && ev.name === "u") {
        state.input = state.input.slice(state.cursor);
        state.cursor = 0;
        scheduleRender();
      } else if (ev.ctrl && ev.name === "w") {
        const before = state.input.slice(0, state.cursor).replace(/\S+\s*$/, "");
        state.input = before + state.input.slice(state.cursor);
        state.cursor = before.length;
        scheduleRender();
      } else if (ev.name === "up") {
        if (state.history.length > 0) {
          if (state.historyIdx === -1) {
            state.draftInput = state.input;
            state.historyIdx = state.history.length - 1;
          } else if (state.historyIdx > 0) {
            state.historyIdx--;
          }
          state.input = state.history[state.historyIdx];
          state.cursor = state.input.length;
          scheduleRender();
        }
      } else if (ev.name === "down") {
        if (state.historyIdx !== -1) {
          if (state.historyIdx < state.history.length - 1) {
            state.historyIdx++;
            state.input = state.history[state.historyIdx];
          } else {
            state.historyIdx = -1;
            state.input = state.draftInput;
          }
          state.cursor = state.input.length;
          scheduleRender();
        }
      } else if (ev.name === "char" && ev.ch) {
        state.input = state.input.slice(0, state.cursor) + ev.ch + state.input.slice(state.cursor);
        state.cursor += ev.ch.length;
        state.slashIdx = 0;
        scheduleRender();
      }
    }
  };

  // Apply classic Windows console font (Consolas 20 + UTF-8) if not inside Windows Terminal / VS Code
  applyClassicWindowsConsoleFont();

  // Enter alternate screen + Deep Obsidian background (#0B0F19) & crisp foreground (#E2E8F0)
  // + window title + bracketed paste + SGR mouse wheel
  stdout.write(
    "\x1b[?1049h\x1b]0;AGENTIK CODE — Autonomous AI Coding Agent\x07\x1b]11;#0B0F19\x07\x1b]10;#E2E8F0\x07\x1b[?2004h\x1b[?1000h\x1b[?1006h\x1b[2J\x1b[H"
  );
  if (stdin.isTTY && stdin.setRawMode) stdin.setRawMode(true);
  stdin.resume();

  stdin.on("data", onData);
  stdout.on("resize", onResize);
  process.on("SIGINT", onSigint);
  process.on("exit", restoreTerminal);

  renderNow();

  checkForUpdates()
    .then((info) => {
      if (cleanedUp || !info) return;
      state.updateInfo = info;
      showToast(formatUpdateNotice(info), 6500);
    })
    .catch(() => {
      // ignore update check errors
    });

  return exitPromise;
}

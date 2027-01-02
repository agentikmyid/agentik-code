import { execFile, execSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { createChatCompletion, isContextLengthError } from "./client.js";
import {
  getMatchingPostEditCommands,
  getProjectHooksHash,
  isProjectHooksTrusted,
  runPostEditHooks,
  trustProjectHooks,
} from "./hooks.js";
import { createStreamImageFilter, extractAndSaveInlineImages } from "./media.js";
import { formatMemoryForSystemPrompt } from "./memory.js";
import {
  compactConversation,
  compactConversationWithLlm,
  DEFAULT_AUTO_PRUNE_MIN_TOKENS,
  DEFAULT_PRUNE_BATCH_MIN_SAVED_CHARS,
  getEffectiveAutoCompactCap,
  getEffectiveContextTokens,
  pruneOldImages,
  pruneOldToolOutputs,
  recordContextTokenAnchor,
  shouldAutoCompact,
} from "./session.js";
import {
  executeTool,
  getCommandPrefix,
  hasShellChaining,
  isDangerousCommand,
  listDirTool,
  MEMORY_TOOLS,
  MUTATING_TOOLS,
  resolveInsideWorkspace,
  TOOL_SCHEMAS,
} from "./tools.js";
import { createSpinner, renderSimpleDiff, style } from "./ui.js";

function parseGitChangedFilesOutput(raw, maxItems = 10) {
  if (!raw || !raw.trim()) return [];
  return raw
    .split(/\r?\n/)
    .filter((line) => line.length >= 4)
    .slice(0, maxItems)
    .map((line) => ({
      code: line.slice(0, 2).trim() || "M",
      file: line.slice(3).trim(),
    }));
}

export function readGitBranch(workspaceRoot) {
  try {
    return execSync("git rev-parse --abbrev-ref HEAD", {
      cwd: workspaceRoot,
      encoding: "utf8",
      timeout: 5000,
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch {
    return "";
  }
}

export function readGitBranchAsync(workspaceRoot) {
  return new Promise((resolve) => {
    execFile(
      "git",
      ["rev-parse", "--abbrev-ref", "HEAD"],
      { cwd: workspaceRoot, encoding: "utf8", timeout: 5000, windowsHide: true },
      (err, stdout) => {
        if (err) {
          resolve("");
          return;
        }
        resolve(String(stdout || "").trim());
      }
    );
  });
}

export function readGitChangedFiles(workspaceRoot, maxItems = 10) {
  try {
    const raw = execSync("git status --short", {
      cwd: workspaceRoot,
      encoding: "utf8",
      timeout: 5000,
      stdio: ["ignore", "pipe", "ignore"],
    });
    return parseGitChangedFilesOutput(raw, maxItems);
  } catch {
    return [];
  }
}

export function readGitChangedFilesAsync(workspaceRoot, maxItems = 10) {
  return new Promise((resolve) => {
    execFile(
      "git",
      ["status", "--short"],
      { cwd: workspaceRoot, encoding: "utf8", timeout: 5000, windowsHide: true },
      (err, stdout) => {
        if (err) {
          resolve([]);
          return;
        }
        resolve(parseGitChangedFilesOutput(String(stdout || ""), maxItems));
      }
    );
  });
}

function readGitContext(workspaceRoot) {
  try {
    const branch = readGitBranch(workspaceRoot);
    if (!branch) return "";
    const statusRaw = execSync("git status --short", {
      cwd: workspaceRoot,
      encoding: "utf8",
      timeout: 5000,
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    const statusLines = statusRaw ? statusRaw.split(/\r?\n/).slice(0, 15) : [];
    const statusSummary = statusLines.length ? statusLines.join("\n") : "(clean working tree)";
    return `\nGit Branch: ${branch}\nGit Status:\n${statusSummary}`;
  } catch {
    return "";
  }
}

const PROJECT_INSTRUCTION_FILES = ["AGENTS.md", "CLAUDE.md"];

export function hasProjectInstructions(workspaceRoot) {
  if (!workspaceRoot) return false;
  return PROJECT_INSTRUCTION_FILES.some((name) => {
    try {
      return existsSync(join(workspaceRoot, name));
    } catch {
      return false;
    }
  });
}

export function buildSystemPrompt(workspaceRoot, options = {}) {
  const autoMemory = options.autoMemory !== false;
  let tree = "";
  try {
    tree = listDirTool(workspaceRoot, { path: ".", max_depth: 2 });
  } catch {
    tree = "(tidak dapat membaca daftar file)";
  }

  let projectRules = "";
  for (const name of PROJECT_INSTRUCTION_FILES) {
    const p = join(workspaceRoot, name);
    if (existsSync(p)) {
      projectRules += `\n\n--- ${name} ---\n${readFileSync(p, "utf8").slice(0, 4000)}`;
    }
  }

  const memoryContext = formatMemoryForSystemPrompt(workspaceRoot, {
    enabled: autoMemory,
    home: options.memoryHome,
  });

  const isWin = process.platform === "win32";
  const shellInfo = isWin
    ? `Windows (${process.env.ComSpec || "cmd.exe"}) — JANGAN pakai utilitas POSIX/bash seperti ls, cat, grep, rm -rf; gunakan tools bawaan (list_dir, search_files, read_file) atau perintah cross-platform/Windows (node, npm, git, dir).`
    : `POSIX (${process.env.SHELL || "/bin/sh"})`;
  const gitContext = readGitContext(workspaceRoot);

  const rules = [
    "Kamu adalah Agentik Code, autonomous AI coding agent berbasis terminal yang dijalankan melalui API Gateway Agentik.my.id.",
    "Aturan kerja:",
    "1. Selalu baca file atau cari codebase dengan tools sebelum membuat asumsi tentang kode.",
    "2. Efisiensi & paralelisasi (WAJIB): gabungkan beberapa panggilan read_file / search_files / list_dir yang independen dalam SATU giliran sekaligus (dieksekusi paralel) agar hemat waktu dan token. Saat mengubah beberapa bagian dalam 1 file, WAJIB gabungkan ke satu edit_file menggunakan parameter `edits: [{ target, replacement }, ...]` alih-alih memanggil edit_file satu per satu.",
    "3. Gunakan SELALU edit_file atau write_file untuk membuat/mengubah file — JANGAN gunakan run_command (seperti node -e, python -c, sed, atau PowerShell) untuk mengedit file agar preview diff, /undo, dan post_edit hooks tetap bekerja.",
    "4. Lakukan perubahan minimal, bersih, dan terverifikasi (jalankan test/lint bila relevan).",
    "5. Jawab ringkas, jelas, dan langsung pada inti persoalan dalam bahasa yang sama dengan user.",
  ];
  if (autoMemory) {
    rules.push(
      "6. Memori Persisten: bila user menyampaikan preferensi/aturan kerja yang berlaku jangka panjang, atau setelah menyelesaikan bugfix/keputusan arsitektur penting yang berguna di sesi berikutnya, simpan ringkasannya dengan `save_memory` (JANGAN pernah menyimpan secret, API key, token, password, atau detail sepele sekali pakai). Hapus memori yang usang dengan `delete_memory`."
    );
  }

  return [
    ...rules,
    "",
    `Workspace Root: ${workspaceRoot}`,
    `Platform: ${process.platform}`,
    `Shell run_command: ${shellInfo}`,
    gitContext,
    "",
    "Struktur file awal:",
    tree.slice(0, 3000),
    projectRules,
    memoryContext,
  ]
    .filter((line) => line !== "")
    .join("\n");
}

export function summarizeToolCall(name, args = {}) {
  const clipText = (val, maxLen = 120) => {
    const single = String(val || "").replace(/\s+/g, " ").trim();
    return single.length > maxLen ? `${single.slice(0, maxLen - 1)}…` : single;
  };
  switch (name) {
    case "read_file":
      return `read_file(${args.path}${args.start_line ? `:${args.start_line}-${args.end_line || ""}` : ""})`;
    case "list_dir":
      return `list_dir(${args.path || "."})`;
    case "search_files":
      return `search_files("${clipText(args.query, 80)}")`;
    case "write_file":
      return `write_file(${args.path}, ${String(args.content || "").length} chars)`;
    case "edit_file":
      return Array.isArray(args.edits) && args.edits.length > 0
        ? `edit_file(${args.path}, ${args.edits.length} edits)`
        : `edit_file(${args.path})`;
    case "delete_file":
      return `delete_file(${args.path})`;
    case "move_file":
      return `move_file(${args.from} -> ${args.to})`;
    case "web_fetch":
      return `web_fetch(${clipText(args.url, 100)})`;
    case "run_command":
      return `run_command("${clipText(args.command, 110)}")`;
    case "save_memory":
      return `save_memory(${args.scope === "global" ? "global" : "project"}: ${clipText(args.content ?? args.text, 80)})`;
    case "delete_memory":
      return `delete_memory(${args.scope === "global" ? "global" : "project"}: ${clipText(args.query || args.index, 60)})`;
    default:
      return `${name}(${clipText(JSON.stringify(args), 110)})`;
  }
}

function isAbortError(err, signal) {
  return Boolean(signal?.aborted || err?.name === "AbortError");
}

const FOREIGN_SCRIPT_RE = /[\u1100-\u11ff\u3040-\u30ff\u3130-\u318f\u3400-\u9fff\uac00-\ud7af\u0400-\u04ff\u0600-\u06ff\u0e00-\u0e7f]/;
const TRANSLATION_INTENT_RE =
  /\b(terjemah\w*|translate\w*|korea\w*|hangul|jepang|japan\w*|kanji|hiragana|katakana|mandarin|china|chinese|cina|arab\w*|rusia\w*|russian|thai\w*)\b/i;

export function detectPrematureStop({
  content = "",
  reasoning = "",
  toolCalls = [],
  finishReason = null,
  step = 1,
  userPrompt = "",
} = {}) {
  if (Array.isArray(toolCalls) && toolCalls.length > 0) {
    return { premature: false };
  }
  const trimmed = String(content || "").trim();
  const hasReasoning = Boolean(String(reasoning || "").trim());

  if (trimmed.length === 0) {
    return {
      premature: true,
      reason: "empty_response",
      label: "respons kosong tanpa teks/tool",
    };
  }

  const promptStr = String(userPrompt || "");
  if (
    trimmed.length <= 24 &&
    FOREIGN_SCRIPT_RE.test(trimmed) &&
    !FOREIGN_SCRIPT_RE.test(promptStr) &&
    !TRANSLATION_INTENT_RE.test(promptStr) &&
    (step > 1 || hasReasoning)
  ) {
    return {
      premature: true,
      reason: "foreign_token_slip",
      label: `token nyasar "${trimmed}"`,
    };
  }

  if (finishReason === "length") {
    return {
      premature: true,
      reason: "truncated_length",
      label: "respons terpotong batas panjang",
    };
  }

  return { premature: false };
}

function extractLastUserText(messages) {
  if (!Array.isArray(messages)) return "";
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (m?.role !== "user") continue;
    if (typeof m.content === "string") return m.content;
    if (Array.isArray(m.content)) {
      return m.content
        .filter((p) => p && p.type === "text" && typeof p.text === "string")
        .map((p) => p.text)
        .join("\n");
    }
    return "";
  }
  return "";
}

function sleepWithAbort(ms, signal) {
  const delay = Math.max(0, Number(ms) || 0);
  if (delay <= 0) return Promise.resolve();
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      const err = new Error("Permintaan dibatalkan oleh user.");
      err.name = "AbortError";
      reject(err);
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, delay);
    const onAbort = () => {
      clearTimeout(timer);
      const err = new Error("Permintaan dibatalkan oleh user.");
      err.name = "AbortError";
      reject(err);
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

export const DEFAULT_READ_CONCURRENCY = 4;

export async function runWithConcurrency(items, concurrency, worker) {
  const list = Array.isArray(items) ? items : [];
  if (list.length === 0) return [];
  const limit = Math.max(1, Math.min(list.length, Number.isFinite(concurrency) ? Math.floor(concurrency) : DEFAULT_READ_CONCURRENCY));
  const results = new Array(list.length);
  let nextIndex = 0;

  async function runWorker() {
    while (nextIndex < list.length) {
      const current = nextIndex++;
      results[current] = await worker(list[current], current);
    }
  }

  await Promise.all(Array.from({ length: limit }, () => runWorker()));
  return results;
}

function fillCancelledToolCalls(messages, toolCalls, startIdx) {
  for (let i = startIdx; i < toolCalls.length; i++) {
    messages.push({
      role: "tool",
      tool_call_id: toolCalls[i].id,
      content: "Action cancelled by user (Ctrl+C).",
    });
  }
}

function isMutatingTool(toolName, mcpManager = null) {
  if (MUTATING_TOOLS.has(toolName)) return true;
  if (mcpManager?.hasTool?.(toolName)) {
    return !mcpManager.isReadOnlyTool(toolName);
  }
  return false;
}

export function isToolPreApproved(toolName, parsedArgs, config, mcpManager = null) {
  if (!isMutatingTool(toolName, mcpManager)) return true;
  if (toolName === "run_command" && isDangerousCommand(parsedArgs?.command) && !config?.allowDangerous) {
    return false;
  }
  if (config?.autoApprove) return true;
  const scopes = config?.approvedScopes;
  if (!scopes) return false;
  if ((toolName === "edit_file" || toolName === "write_file") && scopes.fileEdits) {
    return true;
  }
  if (toolName === "run_command" && scopes.commandPrefixes instanceof Set) {
    if (hasShellChaining(parsedArgs?.command)) return false;
    const prefix = getCommandPrefix(parsedArgs?.command);
    if (prefix && scopes.commandPrefixes.has(prefix)) return true;
  }
  return false;
}

function applyApprovalDecision(decision, toolName, parsedArgs, config) {
  if (decision === "always") {
    config.autoApprove = true;
    return true;
  }
  if (decision === "always_edits") {
    if (!config.approvedScopes) config.approvedScopes = { fileEdits: false, commandPrefixes: new Set() };
    config.approvedScopes.fileEdits = true;
    return true;
  }
  if (decision === "always_prefix") {
    if (!config.approvedScopes) config.approvedScopes = { fileEdits: false, commandPrefixes: new Set() };
    if (!(config.approvedScopes.commandPrefixes instanceof Set)) {
      config.approvedScopes.commandPrefixes = new Set(config.approvedScopes.commandPrefixes || []);
    }
    const prefix = !hasShellChaining(parsedArgs?.command) ? getCommandPrefix(parsedArgs?.command) : "";
    if (prefix) config.approvedScopes.commandPrefixes.add(prefix);
    return true;
  }
  return Boolean(decision);
}

export async function runAgentTurn({
  workspaceRoot,
  messages,
  config,
  usageTotals,
  confirmAction,
  io,
  signal = undefined,
  onEvent = null,
  undoManager = null,
  mcpManager = null,
  consumeSteerPrompts = null,
}) {
  const showThinking = config.showThinking !== false;
  const emit = (ev) => {
    if (onEvent) onEvent(ev);
  };
  const quiet = Boolean(onEvent);
  undoManager?.beginTurn?.();

  const injectSteerPrompts = (step) => {
    if (typeof consumeSteerPrompts !== "function" || signal?.aborted) return;
    const rawItems = consumeSteerPrompts();
    if (!Array.isArray(rawItems) || rawItems.length === 0) return;
    for (const raw of rawItems) {
      const text = typeof raw === "string" ? raw.trim() : String(raw?.text || "").trim();
      const content = typeof raw === "string" ? text : raw?.content ?? text;
      if (!content || (typeof content === "string" && !content.trim())) continue;
      messages.push({ role: "user", content });
      emit({
        type: "user_steer",
        step,
        text: text || (typeof content === "string" ? content : ""),
        attached: Array.isArray(raw?.attached) ? raw.attached : undefined,
      });
    }
  };

  const addCompactionUsage = (usage) => {
    if (!usage || !usageTotals) return;
    usageTotals.prompt += usage.prompt_tokens || 0;
    usageTotals.completion += usage.completion_tokens || 0;
    usageTotals.total += usage.total_tokens || 0;
  };

  const runCompaction = async (keepTail, { protectCurrentUserTurn = false, maxChars = 48_000, mode = "normal" } = {}) => {
    const compactModel = config.compactModel || config.model;
    const useLlm = config.autoCompactUseLlm !== false && Boolean(config.baseUrl && config.model && !signal?.aborted);
    emit({ type: "auto_compact_start", mode, method: useLlm ? "llm" : "heuristic", model: compactModel });
    const compactLabel =
      mode === "reactive"
        ? "Batas konteks tercapai — meringkas konteks via LLM..."
        : mode === "emergency"
          ? "Auto-compact darurat — meringkas konteks..."
          : "Auto-compact — meringkas riwayat percakapan...";
    const compactSpinner = quiet ? null : createSpinner(compactLabel);
    compactSpinner?.start();
    try {
      if (useLlm) {
        const res = await compactConversationWithLlm(messages, keepTail, {
          protectCurrentUserTurn,
          baseUrl: config.baseUrl,
          apiKey: config.apiKey,
          model: compactModel,
          signal,
          maxChars,
        });
        addCompactionUsage(res.usage);
        return res;
      }
      return compactConversation(messages, keepTail, { protectCurrentUserTurn });
    } finally {
      compactSpinner?.stop();
    }
  };

  // Batch/hysteresis prune of old completed turns at most once before the step loop
  // (uses actual API prompt tokens + delta, and only mutates when batch savings >= minSavedChars to preserve Prompt Prefix Cache)
  const autoPruneMinTokens =
    Number.isFinite(config.autoPruneMinTokens) && config.autoPruneMinTokens >= 0
      ? config.autoPruneMinTokens
      : DEFAULT_AUTO_PRUNE_MIN_TOKENS;
  const pruneMinSavedChars =
    Number.isFinite(config.pruneMinSavedChars) && config.pruneMinSavedChars >= 0
      ? config.pruneMinSavedChars
      : DEFAULT_PRUNE_BATCH_MIN_SAVED_CHARS;
  if (config.autoPrune !== false && getEffectiveContextTokens(messages) >= autoPruneMinTokens) {
    const prunedTools = pruneOldToolOutputs(messages, {
      keepRecentToolTurns: config.keepRecentToolTurns,
      minChars: config.pruneToolMinChars,
      minSavedChars: pruneMinSavedChars,
      protectCurrentUserTurn: true,
    });
    const prunedImgs = pruneOldImages(messages, config.keepRecentImageTurns);
    if (prunedTools.prunedCount > 0 || prunedImgs.prunedImages > 0) {
      emit({
        type: "context_pruned",
        prunedTools: prunedTools.prunedCount,
        prunedImages: prunedImgs.prunedImages,
        savedChars: prunedTools.savedChars + prunedImgs.savedChars,
      });
      if (!quiet && config.verbose) {
        const parts = [];
        if (prunedTools.prunedCount > 0) parts.push(`${prunedTools.prunedCount} output tool`);
        if (prunedImgs.prunedImages > 0) parts.push(`${prunedImgs.prunedImages} gambar lama`);
        const estSaved = Math.round((prunedTools.savedChars + prunedImgs.savedChars) / 4);
        io.log(style.dim(`  [verbose] Auto-prune: ${parts.join(" & ")} diringkas (hemat ~${estSaved} token).`));
      }
    }
  }

  // Auto-compact old completed turns at most once before the step loop (keeps active turn append-only & intact)
  if (
    config.autoCompact !== false &&
    shouldAutoCompact(
      messages,
      config.model,
      config.autoCompactThreshold,
      config.autoCompactTokenLimit,
      getEffectiveContextTokens(messages)
    )
  ) {
    const compacted = await runCompaction(6, { protectCurrentUserTurn: true, mode: "normal" });
    if (compacted.compacted) {
      emit({ type: "auto_compact", ...compacted });
      if (!quiet) {
        const via = compacted.method === "llm" ? " (ringkasan LLM)" : "";
        io.log(
          style.dim(
            `\n  ⚡ Auto-compact${via}: meringkas ${compacted.removedCount} pesan lama (hemat ~${Math.round(compacted.savedChars / 4)} token).`
          )
        );
      }
    }
  }

  // Per-turn read-loop guard: warns on 2nd duplicate read, stops on persistent duplicate/overlapping reads without edits.
  // Allows sequential non-overlapping chunk reads across large files and distinct search_files queries without false positives.
  const READ_LOOP_TOOLS = new Set(["read_file", "list_dir", "search_files"]);
  const seenReadSigs = new Map();
  const seenReadRanges = new Map();
  const seenOverlapPathCount = new Map();
  const seenTotalPathChunks = new Map();
  let duplicateReadCount = 0;
  let prematureRetries = 0;
  let reactiveCompactRetries = 0;
  const maxPrematureRetries = Number.isFinite(config.maxPrematureRetries)
    ? Math.max(0, Math.floor(config.maxPrematureRetries))
    : 2;
  const prematureRetryDelayMs = Number.isFinite(config.prematureRetryDelayMs)
    ? Math.max(0, Math.floor(config.prematureRetryDelayMs))
    : 400;
  const turnUserPrompt = extractLastUserText(messages);

  const normalizePathKey = (p) => String(p || "").trim().replace(/\\/g, "/").replace(/^\.\//, "");
  const parseReadRange = (args) => {
    const rawStart = Number(args?.start_line);
    const rawEnd = Number(args?.end_line);
    const start = Number.isFinite(rawStart) && rawStart > 0 ? Math.floor(rawStart) : 1;
    const end = Number.isFinite(rawEnd) && rawEnd > 0 ? Math.floor(rawEnd) : Number.POSITIVE_INFINITY;
    return [start, Math.max(start, end)];
  };
  const rangesSignificantlyOverlap = ([s1, e1], [s2, e2]) => {
    if (s1 === s2 && e1 === e2) return true;
    if (!Number.isFinite(e1) && !Number.isFinite(e2)) return true;
    const overlap = Math.min(e1, e2) - Math.max(s1, s2);
    // Tolerate small <=10-line pagination overlap (e.g., 1-150 then 145-300)
    return overlap > 10;
  };
  const buildReadSig = (name, args) => {
    const normPath = normalizePathKey(args?.path);
    if (name === "read_file") {
      const start = args?.start_line ?? "";
      const end = args?.end_line ?? "";
      return { sig: `read_file:${normPath}:${start}-${end}`, pathKey: normPath, range: parseReadRange(args) };
    }
    if (name === "search_files") {
      const q = String(args?.query ?? args?.pattern ?? "");
      return { sig: `search_files:${q}:${normPath}:${String(args?.file_glob || "")}`, pathKey: "", range: null };
    }
    return { sig: `${name}:${normPath}`, pathKey: "", range: null };
  };
  const clearLoopHistoryForPath = (rawPath) => {
    const key = normalizePathKey(rawPath);
    if (key) {
      seenReadRanges.delete(key);
      seenOverlapPathCount.delete(key);
      for (const sig of [...seenReadSigs.keys()]) {
        if (sig.startsWith(`read_file:${key}:`)) {
          seenReadSigs.delete(sig);
        }
      }
    }
    // Successful file edit demonstrates real progress on this turn: clear chunk/duplicate counters
    seenTotalPathChunks.clear();
    duplicateReadCount = 0;
  };
  const inspectReadLoop = (toolName, parsedArgs) => {
    if (!READ_LOOP_TOOLS.has(toolName)) return { action: "allow" };
    const { sig, pathKey, range } = buildReadSig(toolName, parsedArgs);
    const sigCount = (seenReadSigs.get(sig) || 0) + 1;
    seenReadSigs.set(sig, sigCount);

    let overlapPathCount = 0;
    let totalPathChunks = 0;
    if (pathKey && range) {
      const prevRanges = seenReadRanges.get(pathKey) || [];
      const hasOverlap = prevRanges.some((r) => rangesSignificantlyOverlap(r, range));
      prevRanges.push(range);
      seenReadRanges.set(pathKey, prevRanges);
      totalPathChunks = (seenTotalPathChunks.get(pathKey) || 0) + 1;
      seenTotalPathChunks.set(pathKey, totalPathChunks);
      if (hasOverlap) {
        overlapPathCount = (seenOverlapPathCount.get(pathKey) || 0) + 1;
        seenOverlapPathCount.set(pathKey, overlapPathCount);
      }
    }
    if (sigCount >= 2) {
      duplicateReadCount++;
    }
    if (sigCount >= 3 || overlapPathCount >= 4 || totalPathChunks >= 20 || duplicateReadCount >= 4) {
      return {
        action: "break",
        reason:
          sigCount >= 3
            ? `Pengulangan ${toolName} identik ${sigCount}x (${pathKey || sig}) tanpa perubahan file`
            : overlapPathCount >= 4
              ? `File ${pathKey} dibaca ulang tumpang tindih ${overlapPathCount}x tanpa edit pada giliran ini`
              : totalPathChunks >= 20
                ? `File ${pathKey} dibaca terlalu banyak (${totalPathChunks} chunk) tanpa edit pada giliran ini`
                : `Terdeteksi ${duplicateReadCount}x pembacaan duplikat beruntun tanpa progres`,
        repeatedPath: pathKey || "",
      };
    }
    if (sigCount === 2) {
      return {
        action: "warn",
        warning:
          "[LOOP GUARD] File/rentang ini sudah dibaca sebelumnya pada giliran ini dan belum berubah. Jangan baca ulang, gunakan konteks yang sudah ada lalu langsung eksekusi edit_file atau jawab user.",
      };
    }
    return { action: "allow" };
  };

  const maxStepsLimit =
    Number(config.maxSteps) === 0
      ? Infinity
      : Number(config.maxSteps) > 0
        ? Number(config.maxSteps)
        : 100;

  for (let step = 1; step <= maxStepsLimit; step++) {
    if (signal?.aborted) {
      emit({ type: "turn_aborted", steps: step - 1 });
      if (!quiet) io.log(style.yellow("\n  ⏹ Giliran dibatalkan (Ctrl+C)."));
      return { finished: false, aborted: true, steps: step - 1, finalText: "" };
    }

    // Emergency mid-turn compaction ONLY if an active turn grows past the effective context cap,
    // preserving the active user prompt and recent tool results so the model never loses its task or re-reads files.
    const emergencyMidTurnTokens =
      Number.isFinite(config.autoCompactEmergencyTokens) && config.autoCompactEmergencyTokens > 0
        ? config.autoCompactEmergencyTokens
        : getEffectiveAutoCompactCap(config.model, config.autoCompactTokenLimit);
    if (
      step > 1 &&
      config.autoCompact !== false &&
      getEffectiveContextTokens(messages) >= emergencyMidTurnTokens
    ) {
      const compacted = await runCompaction(10, { protectCurrentUserTurn: false, mode: "emergency" });
      if (compacted.compacted) {
        emit({ type: "auto_compact", emergency: true, ...compacted });
        if (!quiet) {
          const via = compacted.method === "llm" ? " (LLM)" : "";
          io.log(
            style.dim(
              `\n  ⚡ Auto-compact darurat${via}: meringkas ${compacted.removedCount} pesan lama (hemat ~${Math.round(compacted.savedChars / 4)} token).`
            )
          );
        }
      }
    }

    emit({ type: "step_start", step, model: config.model });

    let streamedAny = false;
    let streamedReasoning = false;
    const streamImgFilter = createStreamImageFilter();
    const spinner = quiet ? null : createSpinner(`Menunggu ${config.model}...`);
    spinner?.start();
    const stepT0 = performance.now();

    let completion;
    try {
      completion = await createChatCompletion({
        baseUrl: config.baseUrl,
        apiKey: config.apiKey,
        model: config.model,
        messages,
        tools: (() => {
          const baseSchemas =
            config.autoMemory === false
              ? TOOL_SCHEMAS.filter((t) => !MEMORY_TOOLS.has(t.function?.name))
              : TOOL_SCHEMAS;
          const combined = mcpManager ? [...baseSchemas, ...mcpManager.getToolSchemas()] : baseSchemas;
          return config.planMode ? combined.filter((t) => !isMutatingTool(t.function?.name, mcpManager)) : combined;
        })(),
        stream: config.stream,
        signal,
        onRetry: (info) => {
          emit({ type: "retry", ...info });
          if (!quiet) {
            spinner?.update(`Koneksi/rate limit (${info.reason}), coba ulang ${info.attempt}/${info.maxRetries}...`);
          }
        },
        onReasoningDelta: (chunk) => {
          emit({ type: "reasoning_delta", chunk });
          if (quiet) return;
          if (showThinking) {
            spinner?.stop();
            if (!streamedReasoning) {
              streamedReasoning = true;
              io.write(`\n${style.dim("💭 thinking:")}\n`);
            }
            io.write(style.dim(chunk));
          } else {
            spinner?.update(`${config.model} sedang berpikir...`);
          }
        },
        onTextDelta: (chunk) => {
          const safeChunk = streamImgFilter.push(chunk);
          if (!safeChunk) return;
          emit({ type: "text_delta", chunk: safeChunk });
          if (quiet) return;
          spinner?.stop();
          if (!streamedAny) {
            streamedAny = true;
            io.write(streamedReasoning ? "\n\n" : "\n");
          }
          io.write(safeChunk);
        },
        onToolCallDelta: (info) => {
          emit({ type: "tool_call_delta", ...info });
        },
      });
    } catch (err) {
      spinner?.stop();
      if (isAbortError(err, signal)) {
        emit({ type: "turn_aborted", steps: step });
        if (!quiet) {
          if (streamedAny || streamedReasoning) io.write("\n");
          io.log(style.yellow("\n  ⏹ Giliran dibatalkan (Ctrl+C)."));
        }
        return { finished: false, aborted: true, steps: step, finalText: "" };
      }
      if (
        config.autoCompact !== false &&
        isContextLengthError(err) &&
        reactiveCompactRetries < 1 &&
        !signal?.aborted
      ) {
        reactiveCompactRetries++;
        const prunedTools = pruneOldToolOutputs(messages, {
          keepRecentToolTurns: 2,
          minChars: 500,
          protectCurrentUserTurn: false,
        });
        const prunedImgs = pruneOldImages(messages, 1);
        const compacted = await runCompaction(4, { protectCurrentUserTurn: false, maxChars: 20_000, mode: "reactive" });
        const totalSavedChars = prunedTools.savedChars + prunedImgs.savedChars + (compacted.savedChars || 0);
        if (compacted.compacted || prunedTools.prunedCount > 0 || prunedImgs.prunedImages > 0) {
          emit({
            type: "auto_compact",
            reactive: true,
            compacted: true,
            removedCount: compacted.removedCount || 0,
            prunedTools: prunedTools.prunedCount,
            prunedImages: prunedImgs.prunedImages,
            savedChars: totalSavedChars,
            method: compacted.compacted ? compacted.method : "prune",
          });
          if (!quiet) {
            io.log(
              style.dim(
                `\n  ⚡ Batas konteks tercapai — auto-compact reaktif (hemat ~${Math.round(totalSavedChars / 4)} token), mencoba ulang...`
              )
            );
          }
          step--;
          continue;
        }
      }
      throw err;
    } finally {
      spinner?.stop();
    }

    const stepDurationMs = Math.round(performance.now() - stepT0);
    const tailChunk = streamImgFilter.flush();
    if (tailChunk) {
      emit({ type: "text_delta", chunk: tailChunk });
      if (!quiet) {
        if (!streamedAny) {
          streamedAny = true;
          io.write(streamedReasoning ? "\n\n" : "\n");
        }
        io.write(tailChunk);
      }
    }
    const { message, usage, reasoning = "", finishReason = null } = completion;
    if (!quiet && (streamedAny || streamedReasoning)) io.write("\n");

    if (usage) {
      const cachedTok = Number(
        usage.prompt_tokens_details?.cached_tokens ?? usage.cache_read_input_tokens ?? 0
      ) || 0;
      usageTotals.prompt += usage.prompt_tokens || 0;
      usageTotals.completion += usage.completion_tokens || 0;
      usageTotals.total += usage.total_tokens || 0;
      usageTotals.cached = (usageTotals.cached || 0) + cachedTok;
      if (usage.prompt_tokens > 0) {
        recordContextTokenAnchor(messages, usage.prompt_tokens);
      }
    }

    if (!quiet && config.verbose) {
      const cachedTok = Number(
        usage?.prompt_tokens_details?.cached_tokens ?? usage?.cache_read_input_tokens ?? 0
      ) || 0;
      const cachePart = cachedTok > 0 ? ` cache=${cachedTok}(-50%)` : "";
      const tokPart = usage
        ? ` · in=${usage.prompt_tokens || 0} out=${usage.completion_tokens || 0} tot=${usage.total_tokens || 0}${cachePart}`
        : "";
      io.log(style.dim(`  [verbose] step ${step} · ${config.model} · ${stepDurationMs} ms${tokPart}`));
    }

    const prematureCheck = detectPrematureStop({
      content: message.content || "",
      reasoning,
      toolCalls: message.tool_calls || [],
      finishReason,
      step,
      userPrompt: turnUserPrompt,
    });
    if (
      prematureCheck.premature &&
      prematureRetries < maxPrematureRetries &&
      step < maxStepsLimit &&
      !signal?.aborted
    ) {
      prematureRetries++;
      if (prematureCheck.reason === "truncated_length") {
        messages.push({ role: "assistant", content: message.content || null });
        emit({
          type: "assistant_done",
          step,
          model: config.model,
          durationMs: stepDurationMs,
          content: message.content || "",
          toolCalls: [],
          usage,
        });
        messages.push({
          role: "user",
          content: "Lanjutkan tepat dari bagian terakhir yang terpotong tanpa mengulang.",
        });
      }
      emit({
        type: "premature_retry",
        step,
        attempt: prematureRetries,
        maxRetries: maxPrematureRetries,
        reason: prematureCheck.reason,
        label: prematureCheck.label,
        snippet: String(message.content || "").trim().slice(0, 40),
      });
      if (!quiet) {
        io.log(
          style.yellow(
            `  ↻ Respons terhenti dini (${prematureCheck.label}), otomatis lanjut (${prematureRetries}/${maxPrematureRetries})...`
          )
        );
      }
      try {
        await sleepWithAbort(prematureRetryDelayMs, signal);
      } catch (err) {
        if (isAbortError(err, signal)) {
          emit({ type: "turn_aborted", steps: step });
          if (!quiet) io.log(style.yellow("\n  ⏹ Giliran dibatalkan (Ctrl+C)."));
          return { finished: false, aborted: true, steps: step, finalText: "" };
        }
        throw err;
      }
      continue;
    }

    const mediaExtracted = extractAndSaveInlineImages(message.content || "", workspaceRoot);
    const finalAssistantContent = mediaExtracted.text;
    const savedImages = mediaExtracted.savedImages;

    if (!quiet && savedImages.length > 0) {
      for (const img of savedImages) {
        io.log(style.green(`  🖼️ Gambar disimpan: ${img.relativePath} (${Math.max(1, Math.round(img.bytes / 1024))} KB)`));
      }
    }

    const assistantMsg = {
      role: "assistant",
      content: finalAssistantContent || null,
    };
    if (message.tool_calls && message.tool_calls.length > 0) {
      assistantMsg.tool_calls = message.tool_calls;
    }
    messages.push(assistantMsg);

    emit({
      type: "assistant_done",
      step,
      model: config.model,
      durationMs: stepDurationMs,
      content: finalAssistantContent || "",
      savedImages,
      toolCalls: message.tool_calls || [],
      usage,
    });

    if (!message.tool_calls || message.tool_calls.length === 0) {
      return { finished: true, aborted: false, steps: step, finalText: finalAssistantContent || "" };
    }

    const allReadOnly =
      message.tool_calls.length > 1 &&
      message.tool_calls.every((tc) => !isMutatingTool(tc.function?.name || "", mcpManager));

    if (allReadOnly) {
      if (signal?.aborted) {
        fillCancelledToolCalls(messages, message.tool_calls, 0);
        emit({ type: "turn_aborted", steps: step });
        if (!quiet) io.log(style.yellow("\n  ⏹ Giliran dibatalkan (Ctrl+C)."));
        return { finished: false, aborted: true, steps: step, finalText: "" };
      }

      const readConcurrency = Number.isFinite(config.readConcurrency)
        ? config.readConcurrency
        : DEFAULT_READ_CONCURRENCY;
      const parallelResults = await runWithConcurrency(
        message.tool_calls,
        readConcurrency,
        async (tc) => {
          if (signal?.aborted) {
            return { id: tc.id, content: "Action cancelled by user (Ctrl+C).", aborted: true };
          }
          const toolName = tc.function?.name || "";
          let parsedArgs = {};
          try {
            parsedArgs = tc.function?.arguments ? JSON.parse(tc.function.arguments) : {};
          } catch (err) {
            return {
              id: tc.id,
              content: `Error parsing JSON arguments: ${err.message}`,
            };
          }

          const summary = summarizeToolCall(toolName, parsedArgs);
          emit({ type: "tool_start", id: tc.id, name: toolName, args: parsedArgs, summary, previousContent: null });
          if (!quiet) {
            io.log(`\n${style.cyan("▶")} ${style.bold(summary)}`);
            if (config.verbose) {
              io.log(style.dim(`  args: ${JSON.stringify(parsedArgs).slice(0, 600)}`));
            }
          }

          const loopCheck = inspectReadLoop(toolName, parsedArgs);
          if (loopCheck.action === "break") {
            const msg = `[LOOP GUARD] ${loopCheck.reason}. Giliran dihentikan otomatis agar tidak menguras kuota token.`;
            emit({ type: "tool_end", id: tc.id, name: toolName, ok: false, error: msg, durationMs: 0 });
            if (!quiet) io.log(style.yellow(`  ⚠ ${msg}`));
            return { id: tc.id, content: msg, loopBreak: loopCheck };
          }

          const toolT0 = performance.now();
          try {
            const rawResult = await executeTool(workspaceRoot, toolName, parsedArgs, {
              signal,
              mcpManager,
              memoryHome: config.memoryHome,
              onMemoryUpdated: (info) => {
                emit({ type: "memory_updated", ...info });
                if (!quiet) {
                  const scopeLabel = info.scope === "global" ? "global" : "proyek";
                  const verb = info.action === "delete" ? "dihapus" : info.updated ? "diperbarui" : "disimpan";
                  io.log(style.cyan(`  🧠 Memori ${scopeLabel} ${verb}: ${info.text}`));
                }
              },
            });
            const result = loopCheck.action === "warn" ? `${loopCheck.warning}\n\n${rawResult}` : rawResult;
            const toolDurationMs = Math.round(performance.now() - toolT0);
            emit({ type: "tool_end", id: tc.id, name: toolName, ok: true, result, durationMs: toolDurationMs });
            if (!quiet) {
              if (config.verbose) {
                const expanded = result.split(/\r?\n/).slice(0, 30).join("\n").slice(0, 3000);
                io.log(style.gray(`  ✓ (${toolDurationMs} ms)\n${expanded}`));
              } else {
                const preview = result.split(/\r?\n/).slice(0, 4).join("\n");
                io.log(style.gray(`  ✓ ${preview.slice(0, 240)}`));
              }
            }
            return { id: tc.id, content: result };
          } catch (err) {
            const toolDurationMs = Math.round(performance.now() - toolT0);
            if (isAbortError(err, signal)) {
              emit({ type: "tool_end", id: tc.id, name: toolName, ok: false, aborted: true, durationMs: toolDurationMs });
              return { id: tc.id, content: "Action cancelled by user (Ctrl+C).", aborted: true };
            }
            emit({ type: "tool_end", id: tc.id, name: toolName, ok: false, error: err.message, durationMs: toolDurationMs });
            if (!quiet) io.log(style.red(`  ✗ (${toolDurationMs} ms) ${err.message}`));
            return { id: tc.id, content: `Tool error: ${err.message}` };
          }
        }
      );

      let detectedLoop = null;
      let anyAborted = false;
      for (const item of parallelResults) {
        if (item.loopBreak && !detectedLoop) detectedLoop = item.loopBreak;
        if (item.aborted) anyAborted = true;
        messages.push({
          role: "tool",
          tool_call_id: item.id,
          content: item.content,
        });
      }
      if (anyAborted || signal?.aborted) {
        emit({ type: "turn_aborted", steps: step });
        if (!quiet) io.log(style.yellow("\n  ⏹ Giliran dibatalkan (Ctrl+C)."));
        return { finished: false, aborted: true, steps: step, finalText: "" };
      }
      if (detectedLoop) {
        emit({ type: "loop_detected", steps: step, reason: detectedLoop.reason, repeatedPath: detectedLoop.repeatedPath });
        if (!quiet) io.log(style.yellow(`\n[!] Loop terdeteksi (${detectedLoop.reason}). Giliran dihentikan otomatis.`));
        return { finished: false, aborted: false, loopDetected: true, steps: step, finalText: "" };
      }
      injectSteerPrompts(step);
      continue;
    }

    let sequentialLoopBreak = null;
    for (let i = 0; i < message.tool_calls.length; i++) {
      const tc = message.tool_calls[i];
      if (signal?.aborted) {
        fillCancelledToolCalls(messages, message.tool_calls, i);
        emit({ type: "turn_aborted", steps: step });
        if (!quiet) io.log(style.yellow("\n  ⏹ Giliran dibatalkan (Ctrl+C)."));
        return { finished: false, aborted: true, steps: step, finalText: "" };
      }

      const toolName = tc.function?.name || "";
      let parsedArgs = {};
      try {
        parsedArgs = tc.function?.arguments ? JSON.parse(tc.function.arguments) : {};
      } catch (err) {
        messages.push({
          role: "tool",
          tool_call_id: tc.id,
          content: `Error parsing JSON arguments: ${err.message}`,
        });
        continue;
      }

      const summary = summarizeToolCall(toolName, parsedArgs);
      let previousContent = null;
      if (toolName === "write_file" && parsedArgs.path) {
        try {
          const full = resolveInsideWorkspace(workspaceRoot, parsedArgs.path);
          if (existsSync(full)) {
            previousContent = readFileSync(full, "utf8").slice(0, 4000);
          }
        } catch {
          // ignore
        }
      }
      emit({ type: "tool_start", id: tc.id, name: toolName, args: parsedArgs, summary, previousContent });

      if (!quiet) {
        io.log(`\n${style.cyan("▶")} ${style.bold(summary)}`);
        if (config.verbose) {
          io.log(style.dim(`  args: ${JSON.stringify(parsedArgs).slice(0, 600)}`));
        }
        if (toolName === "edit_file" && Array.isArray(parsedArgs.edits) && parsedArgs.edits.length > 0) {
          for (const ed of parsedArgs.edits) {
            if (ed && ed.target && ed.replacement !== undefined) {
              io.log(renderSimpleDiff(ed.target, ed.replacement));
            }
          }
        } else if (toolName === "edit_file" && parsedArgs.target && parsedArgs.replacement !== undefined) {
          io.log(renderSimpleDiff(parsedArgs.target, parsedArgs.replacement));
        } else if (toolName === "write_file" && previousContent !== null && parsedArgs.content !== undefined) {
          io.log(renderSimpleDiff(previousContent, parsedArgs.content));
        }
      }

      if (config.planMode && isMutatingTool(toolName, mcpManager)) {
        emit({ type: "tool_end", id: tc.id, name: toolName, ok: false, declined: true });
        if (!quiet) io.log(style.yellow("  ⊘ Diblokir oleh Mode PLAN (read-only)."));
        messages.push({
          role: "tool",
          tool_call_id: tc.id,
          content: "Mode PLAN aktif (read-only). Jangan ubah file atau jalankan command; susun rencana saja dan tunggu user mematikan /plan.",
        });
        continue;
      }

      const dangerous = toolName === "run_command" && isDangerousCommand(parsedArgs.command);
      const commandPrefix = toolName === "run_command" ? getCommandPrefix(parsedArgs.command) : "";
      let approved = isToolPreApproved(toolName, parsedArgs, config, mcpManager);
      if (!approved) {
        try {
          const decision = await confirmAction(toolName, parsedArgs, {
            signal,
            id: tc.id,
            summary,
            dangerous,
            commandPrefix,
          });
          approved = applyApprovalDecision(decision, toolName, parsedArgs, config);
        } catch (err) {
          if (isAbortError(err, signal)) {
            fillCancelledToolCalls(messages, message.tool_calls, i);
            emit({ type: "tool_end", id: tc.id, name: toolName, ok: false, aborted: true });
            emit({ type: "turn_aborted", steps: step });
            if (!quiet) io.log(style.yellow("\n  ⏹ Giliran dibatalkan (Ctrl+C)."));
            return { finished: false, aborted: true, steps: step, finalText: "" };
          }
          throw err;
        }
      }

      if (!approved) {
        emit({ type: "tool_end", id: tc.id, name: toolName, ok: false, declined: true });
        if (!quiet) io.log(style.yellow("  ⏭ Dibatalkan oleh user."));
        messages.push({
          role: "tool",
          tool_call_id: tc.id,
          content: "User declined this action. Ask the user for another approach or stop.",
        });
        continue;
      }

      const loopCheck = inspectReadLoop(toolName, parsedArgs);
      if (loopCheck.action === "break") {
        const msg = `[LOOP GUARD] ${loopCheck.reason}. Giliran dihentikan otomatis agar tidak menguras kuota token.`;
        emit({ type: "tool_end", id: tc.id, name: toolName, ok: false, error: msg, durationMs: 0 });
        if (!quiet) io.log(style.yellow(`  ⚠ ${msg}`));
        messages.push({
          role: "tool",
          tool_call_id: tc.id,
          content: msg,
        });
        sequentialLoopBreak = loopCheck;
        continue;
      }

      const cmdSpinner =
        !quiet && toolName === "run_command"
          ? createSpinner(`Menjalankan: ${String(parsedArgs.command || "").slice(0, 60)}`)
          : null;
      cmdSpinner?.start();

      const toolT0 = performance.now();
      let recordedUndo = false;
      try {
        if (
          undoManager &&
          (toolName === "edit_file" || toolName === "write_file" || toolName === "delete_file") &&
          parsedArgs.path
        ) {
          recordedUndo = undoManager.recordBeforeMutate(parsedArgs.path, toolName) !== false;
        } else if (
          undoManager &&
          toolName === "move_file" &&
          parsedArgs.from &&
          parsedArgs.to &&
          typeof undoManager.recordBeforeMove === "function"
        ) {
          recordedUndo = undoManager.recordBeforeMove(parsedArgs.from, parsedArgs.to, toolName) !== false;
        }
        let result = await executeTool(workspaceRoot, toolName, parsedArgs, {
          signal,
          mcpManager,
          memoryHome: config.memoryHome,
          onMemoryUpdated: (info) => {
            emit({ type: "memory_updated", ...info });
            if (!quiet) {
              const scopeLabel = info.scope === "global" ? "global" : "proyek";
              const verb = info.action === "delete" ? "dihapus" : info.updated ? "diperbarui" : "disimpan";
              io.log(style.cyan(`  🧠 Memori ${scopeLabel} ${verb}: ${info.text}`));
            }
          },
          onOutput: (chunk) => {
            emit({ type: "tool_output_delta", id: tc.id, name: toolName, chunk });
          },
        });
        // File mutation already succeeded on disk; keep snapshot even if post-edit hooks fail/abort.
        recordedUndo = false;
        if (loopCheck.action === "warn") {
          result = `${loopCheck.warning}\n\n${result}`;
        }
        if (
          (toolName === "edit_file" || toolName === "write_file" || toolName === "delete_file") &&
          parsedArgs.path
        ) {
          clearLoopHistoryForPath(parsedArgs.path);
        } else if (toolName === "move_file") {
          if (parsedArgs.from) clearLoopHistoryForPath(parsedArgs.from);
          if (parsedArgs.to) clearLoopHistoryForPath(parsedArgs.to);
        } else if (toolName === "run_command") {
          duplicateReadCount = 0;
        }
        if ((toolName === "edit_file" || toolName === "write_file") && parsedArgs.path) {
          const matchingHookCmds = getMatchingPostEditCommands(workspaceRoot, parsedArgs.path, config.hooks);
          let allowHooks = matchingHookCmds.length > 0;
          if (allowHooks && !config.hooks && !config.trustHooks) {
            const hooksHash = getProjectHooksHash(workspaceRoot);
            const trusted =
              !hooksHash ||
              config._trustedHooksHash === hooksHash ||
              isProjectHooksTrusted(workspaceRoot, config.hooksTrustHome);
            if (!trusted) {
              if (config._declinedHooks) {
                allowHooks = false;
              } else if (typeof confirmAction === "function") {
                const hookDecision = await confirmAction(
                  "run_hooks",
                  { path: ".agentik-hooks.json", commands: matchingHookCmds },
                  {
                    signal,
                    id: `${tc.id}-hooks`,
                    summary: `Izinkan .agentik-hooks.json (${matchingHookCmds[0]})`,
                    dangerous: false,
                  }
                );
                if (hookDecision === true || hookDecision === "always") {
                  config._trustedHooksHash = hooksHash;
                  if (config.persistHookTrust !== false) {
                    try {
                      trustProjectHooks(workspaceRoot, config.hooksTrustHome);
                    } catch {
                      // ignore persistence errors
                    }
                  }
                } else {
                  config._declinedHooks = true;
                  allowHooks = false;
                }
              } else {
                allowHooks = false;
              }
            }
          }
          const hookResults = allowHooks
            ? await runPostEditHooks(workspaceRoot, parsedArgs.path, {
                signal,
                hooks: config.hooks,
              })
            : [];
          if (hookResults.length > 0) {
            emit({ type: "hook_result", id: tc.id, path: parsedArgs.path, results: hookResults });
            const hookText = hookResults
              .map((h) => `[hook ${h.ok ? "OK" : "FAIL"}: ${h.command}]\n${h.output}`)
              .join("\n");
            result = `${result}\n\n${hookText}`;
          }
        }
        const toolDurationMs = Math.round(performance.now() - toolT0);
        cmdSpinner?.stop();
        emit({ type: "tool_end", id: tc.id, name: toolName, ok: true, result, durationMs: toolDurationMs });
        if (!quiet) {
          if (config.verbose) {
            const expanded = result.split(/\r?\n/).slice(0, 30).join("\n").slice(0, 3000);
            io.log(style.gray(`  ✓ (${toolDurationMs} ms)\n${expanded}`));
          } else {
            const preview = result.split(/\r?\n/).slice(0, 4).join("\n");
            io.log(style.gray(`  ✓ ${preview.slice(0, 240)}`));
          }
        }
        messages.push({
          role: "tool",
          tool_call_id: tc.id,
          content: result,
        });
      } catch (err) {
        if (recordedUndo) {
          undoManager?.discardLast?.();
        }
        const toolDurationMs = Math.round(performance.now() - toolT0);
        cmdSpinner?.stop();
        if (isAbortError(err, signal)) {
          fillCancelledToolCalls(messages, message.tool_calls, i);
          emit({ type: "tool_end", id: tc.id, name: toolName, ok: false, aborted: true, durationMs: toolDurationMs });
          emit({ type: "turn_aborted", steps: step });
          if (!quiet) io.log(style.yellow("\n  ⏹ Giliran dibatalkan (Ctrl+C)."));
          return { finished: false, aborted: true, steps: step, finalText: "" };
        }
        emit({ type: "tool_end", id: tc.id, name: toolName, ok: false, error: err.message, durationMs: toolDurationMs });
        if (!quiet) io.log(style.red(`  ✗ (${toolDurationMs} ms) ${err.message}`));
        messages.push({
          role: "tool",
          tool_call_id: tc.id,
          content: `Tool error: ${err.message}`,
        });
      }
    }
    if (sequentialLoopBreak) {
      emit({
        type: "loop_detected",
        steps: step,
        reason: sequentialLoopBreak.reason,
        repeatedPath: sequentialLoopBreak.repeatedPath,
      });
      if (!quiet) io.log(style.yellow(`\n[!] Loop terdeteksi (${sequentialLoopBreak.reason}). Giliran dihentikan otomatis.`));
      return { finished: false, aborted: false, loopDetected: true, steps: step, finalText: "" };
    }
    injectSteerPrompts(step);
  }

  emit({ type: "max_steps", maxSteps: maxStepsLimit });
  if (!quiet) io.log(style.yellow(`\n[!] Mencapai batas maksimum ${maxStepsLimit} langkah pada giliran ini.`));
  return { finished: false, aborted: false, steps: maxStepsLimit, finalText: "" };
}

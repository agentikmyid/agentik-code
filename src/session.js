import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, extname, join, relative, resolve } from "node:path";
import { VERIFIED_MODELS } from "./config.js";
import { IGNORED_DIRS, loadGitignoreMatcher, resolveInsideWorkspace } from "./tools.js";

function getBaseDir(home = homedir()) {
  return join(home, ".agentik-code");
}

function getSessionsDir(home = homedir()) {
  return join(getBaseDir(home), "sessions");
}

function getHistoryPath(home = homedir()) {
  return join(getBaseDir(home), "history.json");
}

function getWorkspacesPath(home = homedir()) {
  return join(getBaseDir(home), "workspaces.json");
}

// ============================================================================
// Persistent Prompt History
// ============================================================================
export function loadPromptHistory(home = homedir()) {
  const filePath = getHistoryPath(home);
  if (!existsSync(filePath)) return [];
  try {
    const parsed = JSON.parse(readFileSync(filePath, "utf8"));
    return Array.isArray(parsed) ? parsed.filter((x) => typeof x === "string") : [];
  } catch {
    return [];
  }
}

export function appendPromptHistory(prompt, home = homedir(), maxItems = 200) {
  const cleaned = String(prompt || "").trim();
  if (!cleaned) return;
  const dir = getBaseDir(home);
  mkdirSync(dir, { recursive: true });
  const existing = loadPromptHistory(home);
  if (existing[existing.length - 1] === cleaned) return;
  const next = [...existing, cleaned].slice(-maxItems);
  writeFileSync(getHistoryPath(home), JSON.stringify(next, null, 2) + "\n", {
    encoding: "utf8",
    mode: 0o600,
  });
}

// ============================================================================
// Session Persistence (Save / List / Load / Resume)
// ============================================================================
export function createSessionId() {
  const now = new Date();
  const stamp = now
    .toISOString()
    .replace(/[-:T]/g, "")
    .slice(0, 14);
  const rand = Math.random().toString(36).slice(2, 6);
  return `${stamp}-${rand}`;
}

export function sanitizeMessagesForPersistence(messages) {
  if (!Array.isArray(messages)) return [];
  return messages.map((msg) => {
    if (!msg || !Array.isArray(msg.content)) return msg;
    const textParts = [];
    let imgCount = 0;
    for (const part of msg.content) {
      if (part?.type === "text" && typeof part.text === "string") {
        textParts.push(part.text);
      } else if (part?.type === "image_url") {
        imgCount++;
      }
    }
    const note = imgCount > 0 ? `\n[Lampiran ${imgCount} gambar tidak disimpan sebagai base64 di file sesi]` : "";
    return { ...msg, content: `${textParts.join("\n")}${note}`.trim() };
  });
}

export function saveSession(session, home = homedir()) {
  const dir = getSessionsDir(home);
  mkdirSync(dir, { recursive: true });
  const id = session.id || createSessionId();
  const payload = {
    id,
    workspaceRoot: session.workspaceRoot || "",
    model: session.model || "",
    title: session.title || "Sesi tanpa judul",
    updatedAt: new Date().toISOString(),
    usageTotals: session.usageTotals || { prompt: 0, completion: 0, total: 0 },
    messages: sanitizeMessagesForPersistence(session.messages),
    timeline: Array.isArray(session.timeline) ? session.timeline.slice(-120) : [],
  };
  const filePath = join(dir, `${id}.json`);
  writeFileSync(filePath, JSON.stringify(payload, null, 2) + "\n", {
    encoding: "utf8",
    mode: 0o600,
  });
  return { id, filePath, session: payload };
}

export function loadSession(id, home = homedir()) {
  const safeId = String(id || "").replace(/[^a-zA-Z0-9_-]/g, "");
  if (!safeId) return null;
  const filePath = join(getSessionsDir(home), `${safeId}.json`);
  if (!existsSync(filePath)) return null;
  try {
    return JSON.parse(readFileSync(filePath, "utf8"));
  } catch {
    return null;
  }
}

export function listSessions(home = homedir(), limit = 20) {
  const dir = getSessionsDir(home);
  if (!existsSync(dir)) return [];
  const files = readdirSync(dir).filter((f) => f.endsWith(".json"));
  const sessions = [];
  for (const file of files) {
    try {
      const parsed = JSON.parse(readFileSync(join(dir, file), "utf8"));
      if (parsed && parsed.id) {
        sessions.push({
          id: parsed.id,
          title: parsed.title || "Sesi tanpa judul",
          workspaceRoot: parsed.workspaceRoot || "",
          model: parsed.model || "",
          updatedAt: parsed.updatedAt || "",
          messageCount: Array.isArray(parsed.messages) ? parsed.messages.length : 0,
          totalTokens: parsed.usageTotals?.total || 0,
        });
      }
    } catch {
      // skip corrupt file
    }
  }
  return sessions
    .sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)))
    .slice(0, limit);
}

export function getLatestSessionSummary(workspaceRoot = "", home = homedir()) {
  const all = listSessions(home, 50);
  if (!all.length) return null;
  const normalizedWs = workspaceRoot ? resolve(workspaceRoot).toLowerCase() : "";
  if (!normalizedWs) return all[0];
  return all.find((s) => s.workspaceRoot && resolve(s.workspaceRoot).toLowerCase() === normalizedWs) || null;
}

export function getLatestSession(workspaceRoot = "", home = homedir()) {
  const all = listSessions(home, 50);
  if (!all.length) return null;
  const normalizedWs = workspaceRoot ? resolve(workspaceRoot).toLowerCase() : "";
  const match = normalizedWs
    ? all.find((s) => s.workspaceRoot && resolve(s.workspaceRoot).toLowerCase() === normalizedWs)
    : all[0];
  const target = match || all[0];
  return target ? loadSession(target.id, home) : null;
}

export function deleteSession(id, home = homedir()) {
  const safeId = String(id || "").replace(/[^a-zA-Z0-9_-]/g, "");
  if (!safeId) return { deleted: false, id: "", reason: "invalid_id" };
  const filePath = join(getSessionsDir(home), `${safeId}.json`);
  if (!existsSync(filePath)) return { deleted: false, id: safeId, reason: "not_found" };
  unlinkSync(filePath);
  return { deleted: true, id: safeId, filePath };
}

export function clearAllSessions(home = homedir()) {
  const dir = getSessionsDir(home);
  if (!existsSync(dir)) return { deletedCount: 0 };
  const files = readdirSync(dir).filter((f) => f.endsWith(".json"));
  let deletedCount = 0;
  for (const file of files) {
    try {
      unlinkSync(join(dir, file));
      deletedCount++;
    } catch {
      // ignore individual unlink errors
    }
  }
  return { deletedCount };
}

// ============================================================================
// In-Session File Undo Stack (Safe Rollback for Beginners & Pros)
// ============================================================================
export function createUndoManager(workspaceRoot) {
  const stack = [];
  let currentTurnId = 0;

  const restoreEntry = (entry) => {
    if (entry.kind === "move") {
      const sameCaseInsensitive =
        process.platform === "win32" &&
        entry.fromFull.toLowerCase() === entry.toFull.toLowerCase() &&
        entry.fromFull !== entry.toFull;
      if (sameCaseInsensitive) {
        if (existsSync(entry.toFull)) {
          renameSync(entry.toFull, entry.fromFull);
        }
        if (entry.fromExisted) {
          mkdirSync(dirname(entry.fromFull), { recursive: true });
          writeFileSync(entry.fromFull, entry.fromContent ?? "");
        }
      } else {
        if (entry.fromExisted) {
          mkdirSync(dirname(entry.fromFull), { recursive: true });
          writeFileSync(entry.fromFull, entry.fromContent ?? "");
        }
        if (entry.toExisted) {
          mkdirSync(dirname(entry.toFull), { recursive: true });
          writeFileSync(entry.toFull, entry.toPreviousContent ?? "");
        } else if (entry.toFull !== entry.fromFull && existsSync(entry.toFull)) {
          unlinkSync(entry.toFull);
        }
      }
      return {
        ok: true,
        path: entry.path,
        message: `Berhasil undo ${entry.toolName}: ${entry.fromPath} dikembalikan dari ${entry.toPath}.`,
      };
    }
    if (entry.existed) {
      mkdirSync(dirname(entry.full), { recursive: true });
      writeFileSync(entry.full, entry.previousContent ?? "");
      return {
        ok: true,
        path: entry.path,
        message: `Berhasil undo ${entry.toolName}: ${entry.path} dikembalikan ke kondisi sebelumnya.`,
      };
    }
    if (existsSync(entry.full)) {
      unlinkSync(entry.full);
    }
    return {
      ok: true,
      path: entry.path,
      message: `Berhasil undo ${entry.toolName}: file baru ${entry.path} dihapus.`,
    };
  };

  return {
    beginTurn() {
      currentTurnId++;
      return currentTurnId;
    },

    recordBeforeMutate(relPath, toolName) {
      try {
        const full = resolveInsideWorkspace(workspaceRoot, relPath);
        const existed = existsSync(full);
        if (existed && statSync(full).isDirectory()) {
          return false;
        }
        const previousContent = existed ? readFileSync(full) : null;
        stack.push({
          path: relPath,
          full,
          existed,
          previousContent,
          toolName,
          turnId: currentTurnId,
          timestamp: Date.now(),
        });
        if (stack.length > 60) stack.shift();
        return true;
      } catch {
        return false;
      }
    },

    recordBeforeMove(fromRelPath, toRelPath, toolName = "move_file") {
      try {
        const fromFull = resolveInsideWorkspace(workspaceRoot, fromRelPath);
        const toFull = resolveInsideWorkspace(workspaceRoot, toRelPath);
        const fromExisted = existsSync(fromFull);
        if (fromExisted && statSync(fromFull).isDirectory()) {
          return false;
        }
        const toExisted = existsSync(toFull);
        if (toExisted && statSync(toFull).isDirectory()) {
          return false;
        }
        const fromContent = fromExisted ? readFileSync(fromFull) : null;
        const toPreviousContent = toExisted ? readFileSync(toFull) : null;
        stack.push({
          kind: "move",
          path: `${fromRelPath} -> ${toRelPath}`,
          fromPath: fromRelPath,
          fromFull,
          fromExisted,
          fromContent,
          toPath: toRelPath,
          toFull,
          toExisted,
          toPreviousContent,
          toolName,
          turnId: currentTurnId,
          timestamp: Date.now(),
        });
        if (stack.length > 60) stack.shift();
        return true;
      } catch {
        return false;
      }
    },

    undoLast() {
      if (stack.length === 0) {
        return { ok: false, message: "Belum ada perubahan file yang bisa di-undo pada sesi ini." };
      }
      const entry = stack.pop();
      try {
        return restoreEntry(entry);
      } catch (err) {
        return { ok: false, message: `Gagal undo ${entry.path}: ${err.message}` };
      }
    },

    rewindLastTurn() {
      if (stack.length === 0) {
        return { ok: false, count: 0, files: [], message: "Belum ada checkpoint giliran yang bisa di-rewind." };
      }
      const targetTurn = stack[stack.length - 1].turnId;
      const restoredFiles = [];
      const errors = [];
      let count = 0;
      while (stack.length > 0 && stack[stack.length - 1].turnId === targetTurn) {
        const entry = stack.pop();
        try {
          restoreEntry(entry);
          count++;
          if (!restoredFiles.includes(entry.path)) restoredFiles.push(entry.path);
        } catch (err) {
          errors.push(`${entry.path}: ${err.message}`);
        }
      }
      if (errors.length > 0 && count === 0) {
        return { ok: false, count: 0, files: [], message: `Gagal rewind: ${errors.join("; ")}` };
      }
      return {
        ok: true,
        count,
        files: restoredFiles,
        message: `Berhasil rewind ${count} perubahan pada ${restoredFiles.length} file (${restoredFiles.join(", ")}).`,
      };
    },

    discardLast() {
      return stack.pop() || null;
    },

    count() {
      return stack.length;
    },
  };
}

// ============================================================================
// @file Mentions & Workspace File Index
// ============================================================================
export function collectWorkspaceFiles(workspaceRoot, maxFiles = 400) {
  const results = [];
  const isGitignored = loadGitignoreMatcher(workspaceRoot);
  function walk(dir) {
    if (results.length >= maxFiles) return;
    let items;
    try {
      items = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const item of items) {
      if (IGNORED_DIRS.has(item.name)) continue;
      const full = resolve(dir, item.name);
      const rel = relative(workspaceRoot, full).replace(/\\/g, "/");
      const isDir = item.isDirectory();
      if (isGitignored(rel, isDir)) continue;
      if (isDir) {
        walk(full);
      } else {
        results.push(rel);
        if (results.length >= maxFiles) return;
      }
    }
  }
  walk(workspaceRoot);
  return results.sort();
}

export const IMAGE_MIME_TYPES = Object.freeze({
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
});

const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const MAX_IMAGE_ATTACHMENTS = 4;

export function resolveAttachmentPath(rawPath, workspaceRoot = process.cwd()) {
  let cleaned = String(rawPath || "").trim();
  if (
    (cleaned.startsWith('"') && cleaned.endsWith('"')) ||
    (cleaned.startsWith("'") && cleaned.endsWith("'"))
  ) {
    cleaned = cleaned.slice(1, -1).trim();
  }
  cleaned = cleaned.replace(/[.,;:!?)]+$/, "");
  if (!cleaned) return "";
  if (cleaned === "~" || cleaned.startsWith("~/") || cleaned.startsWith("~\\")) {
    cleaned = join(homedir(), cleaned.slice(1));
  }
  return resolve(workspaceRoot || process.cwd(), cleaned);
}

export function isImageFilePath(filePath) {
  const ext = extname(String(filePath || "").trim()).toLowerCase();
  return Boolean(IMAGE_MIME_TYPES[ext]);
}

export function loadImageAttachment(rawPath, workspaceRoot = process.cwd()) {
  const full = resolveAttachmentPath(rawPath, workspaceRoot);
  if (!full) return { ok: false, error: "Path gambar kosong." };
  const ext = extname(full).toLowerCase();
  const mime = IMAGE_MIME_TYPES[ext];
  if (!mime) {
    return {
      ok: false,
      error: `Format gambar tidak didukung (${ext || "tanpa ekstensi"}). Gunakan: .png, .jpg, .jpeg, .webp, .gif.`,
    };
  }
  if (!existsSync(full)) {
    return { ok: false, error: `File gambar tidak ditemukan: ${rawPath}` };
  }
  let st;
  try {
    st = statSync(full);
  } catch {
    return { ok: false, error: `Gagal membaca file gambar: ${rawPath}` };
  }
  if (!st.isFile()) {
    return { ok: false, error: `Path bukan file: ${rawPath}` };
  }
  if (st.size > MAX_IMAGE_BYTES) {
    const mb = (st.size / (1024 * 1024)).toFixed(1);
    return { ok: false, error: `Ukuran gambar terlalu besar (${mb} MB, maks 5 MB): ${basename(full)}` };
  }
  try {
    const buf = readFileSync(full);
    return {
      ok: true,
      path: full,
      label: basename(full),
      mime,
      size: st.size,
      dataUrl: `data:${mime};base64,${buf.toString("base64")}`,
    };
  } catch (err) {
    return { ok: false, error: `Gagal memuat gambar ${basename(full)}: ${err.message}` };
  }
}

export function expandFileMentions(prompt, workspaceRoot, extraImagePaths = []) {
  const text = String(prompt || "");
  const seenText = new Set();
  const seenImages = new Set();
  const attached = [];
  const blocks = [];
  const images = [];
  const warnings = [];

  const tryAttachImage = (rawCandidate) => {
    if (images.length >= MAX_IMAGE_ATTACHMENTS) return false;
    const full = resolveAttachmentPath(rawCandidate, workspaceRoot);
    if (!full || !isImageFilePath(full)) return false;
    const key = process.platform === "win32" ? full.toLowerCase() : full;
    if (seenImages.has(key)) return true;
    if (!existsSync(full)) return false;
    const loaded = loadImageAttachment(full, workspaceRoot);
    if (!loaded.ok) {
      warnings.push(loaded.error);
      return true;
    }
    seenImages.add(key);
    images.push(loaded);
    attached.push(`[gambar] ${loaded.label}`);
    return true;
  };

  // 1. Explicit queued image attachments (from /attach)
  for (const extraPath of Array.isArray(extraImagePaths) ? extraImagePaths : []) {
    tryAttachImage(extraPath);
  }

  // 2. @"path with spaces", @'path with spaces', or @path (workspace text files OR external/workspace images)
  const mentionRe = /(?:^|\s)@(?:"([^"]+)"|'([^']+)'|([A-Za-z0-9_.:/\\~-]+))/g;
  for (const m of text.matchAll(mentionRe)) {
    const rawCandidate = (m[1] || m[2] || m[3] || "").trim();
    if (!rawCandidate) continue;
    if (isImageFilePath(rawCandidate.replace(/[.,;:!?)]+$/, ""))) {
      tryAttachImage(rawCandidate);
      continue;
    }
    if (blocks.length >= 5) continue;
    const rawRel = rawCandidate.replace(/\\/g, "/").replace(/[.,;:!?)]+$/, "");
    if (!rawRel || seenText.has(rawRel)) continue;
    seenText.add(rawRel);

    try {
      const full = resolveInsideWorkspace(workspaceRoot, rawRel);
      if (!existsSync(full)) continue;
      const st = statSync(full);
      if (!st.isFile() || st.size > 256 * 1024) continue;
      const fileContent = readFileSync(full, "utf8");
      if (fileContent.includes("\0")) continue;
      attached.push(rawRel);
      blocks.push(
        `\n\n--- Lampiran @${rawRel} ---\n${fileContent.slice(0, 12000)}${
          fileContent.length > 12000 ? "\n... (dipotong karena panjang)" : ""
        }`
      );
    } catch {
      // ignore invalid paths or non-files
    }
  }

  // 3. Drag-and-drop / standalone image paths in prompt (quoted or unquoted absolute/relative paths)
  const quotedPathRe = /(?:"([^"\r\n]+\.(?:png|jpe?g|webp|gif))"|'([^'\r\n]+\.(?:png|jpe?g|webp|gif))')/gi;
  for (const m of text.matchAll(quotedPathRe)) {
    tryAttachImage(m[1] || m[2]);
  }
  const bareImagePathRe =
    /(?:^|\s)((?:[A-Za-z]:[\\/]|~[\\/]|\.{1,2}[\\/]|\/)[^\s"'<>|]+?\.(?:png|jpe?g|webp|gif))(?=$|[\s.,;:!?)\]])/gi;
  for (const m of text.matchAll(bareImagePathRe)) {
    tryAttachImage(m[1]);
  }

  const textWithBlocks = blocks.length ? `${text}${blocks.join("")}` : text;
  if (images.length > 0) {
    const content = [
      { type: "text", text: textWithBlocks },
      ...images.map((img) => ({ type: "image_url", image_url: { url: img.dataUrl } })),
    ];
    return { content, attached, images, warnings };
  }
  return { content: textWithBlocks, attached, images: [], warnings };
}

// ============================================================================
// Context Compaction (/compact)
// ============================================================================
export function compactConversation(messages, keepTail = 6, options = {}) {
  if (!Array.isArray(messages) || messages.length <= 3) {
    return { compacted: false, removedCount: 0, savedChars: 0 };
  }

  const protectCurrentUserTurn = Boolean(options?.protectCurrentUserTurn);
  const systemMsg = messages[0];

  // Locate the latest user message (index >= 1) so the active user instruction is NEVER lost.
  let lastUserIdx = -1;
  for (let i = messages.length - 1; i >= 1; i--) {
    if (messages[i]?.role === "user") {
      lastUserIdx = i;
      break;
    }
  }

  let tailStart = messages.length - keepTail;
  if (protectCurrentUserTurn && lastUserIdx >= 1) {
    // Keep the entire active user turn untouched; only compress older completed turns.
    tailStart = Math.min(tailStart, lastUserIdx);
  }

  if (tailStart <= 2) {
    return { compacted: false, removedCount: 0, savedChars: 0 };
  }

  // Ensure tail does not begin with an orphaned "tool" message
  while (tailStart > 1 && messages[tailStart]?.role === "tool") {
    tailStart--;
  }
  if (tailStart <= 2) {
    return { compacted: false, removedCount: 0, savedChars: 0 };
  }

  // If the latest user prompt falls before tailStart (e.g. long multi-tool turn),
  // preserve it explicitly between the summary and the recent tail.
  const preserveActiveUserMsg = lastUserIdx >= 1 && lastUserIdx < tailStart ? messages[lastUserIdx] : null;
  const toCompress = preserveActiveUserMsg
    ? messages.slice(1, tailStart).filter((_, idx) => idx + 1 !== lastUserIdx)
    : messages.slice(1, tailStart);
  const tail = messages.slice(tailStart);

  if (toCompress.length === 0) {
    return { compacted: false, removedCount: 0, savedChars: 0 };
  }

  const beforeChars = toCompress.reduce((acc, m) => acc + JSON.stringify(m).length, 0);
  const userTopics = toCompress
    .filter((m) => m.role === "user" && (typeof m.content === "string" || Array.isArray(m.content)))
    .map((m) => {
      const raw =
        typeof m.content === "string"
          ? m.content
          : m.content
              .filter((p) => p?.type === "text" && typeof p.text === "string")
              .map((p) => p.text)
              .join(" ");
      return `- ${raw.split(/\r?\n/)[0].slice(0, 120)}`;
    })
    .slice(-8);

  const editedFiles = new Set();
  for (const m of toCompress) {
    if (m.role === "assistant" && Array.isArray(m.tool_calls)) {
      for (const tc of m.tool_calls) {
        if (tc.function?.name === "edit_file" || tc.function?.name === "write_file") {
          try {
            const args = JSON.parse(tc.function.arguments || "{}");
            if (args.path) editedFiles.add(args.path);
          } catch {
            // ignore
          }
        }
      }
    }
  }

  const summaryLines = [
    "[Ringkasan percakapan sebelumnya — di-compact untuk menghemat konteks]",
    userTopics.length ? `Topik user sebelumnya:\n${userTopics.join("\n")}` : "",
    editedFiles.size ? `File yang pernah diubah: ${[...editedFiles].join(", ")}` : "",
  ].filter(Boolean);

  const summaryMsg = { role: "assistant", content: summaryLines.join("\n\n") };
  const afterChars = JSON.stringify(summaryMsg).length;

  messages.length = 0;
  if (preserveActiveUserMsg) {
    messages.push(systemMsg, summaryMsg, preserveActiveUserMsg, ...tail);
  } else {
    messages.push(systemMsg, summaryMsg, ...tail);
  }

  return {
    compacted: true,
    removedCount: toCompress.length,
    savedChars: Math.max(beforeChars - afterChars, 0),
  };
}

export function getModelContextLimit(modelId) {
  const info = VERIFIED_MODELS.find((m) => m.id === modelId || m.alias === modelId);
  const raw = String(info?.context || "128K").trim().toUpperCase();
  if (raw.endsWith("M")) return Math.round(parseFloat(raw) * 1_000_000);
  if (raw.endsWith("K")) return Math.round(parseFloat(raw) * 1_000);
  const num = Number(raw);
  return Number.isFinite(num) && num > 0 ? num : 128_000;
}

export function estimateMessagesTokens(messages) {
  if (!Array.isArray(messages) || messages.length === 0) return 0;
  let chars = 0;
  let imageTokens = 0;
  for (const m of messages) {
    if (m && Array.isArray(m.content)) {
      for (const part of m.content) {
        if (part?.type === "image_url") {
          imageTokens += 1000;
        } else {
          chars += JSON.stringify(part).length;
        }
      }
      chars += 32;
    } else {
      chars += JSON.stringify(m).length;
    }
  }
  return Math.ceil(chars / 4) + imageTokens;
}

export const DEFAULT_AUTO_COMPACT_TOKEN_CAP = 150_000;
export const DEFAULT_KEEP_RECENT_TOOL_TURNS = 10;
export const DEFAULT_PRUNE_TOOL_MIN_CHARS = 3000;
export const DEFAULT_AUTO_PRUNE_MIN_TOKENS = 40_000;
const PRUNED_TOOL_PREFIX = "[Output tool lama diringkas";

export function pruneOldToolOutputs(messages, options = {}) {
  if (!Array.isArray(messages) || messages.length === 0) {
    return { prunedCount: 0, savedChars: 0 };
  }
  const keepRecentToolTurns =
    Number.isInteger(options.keepRecentToolTurns) && options.keepRecentToolTurns >= 0
      ? options.keepRecentToolTurns
      : DEFAULT_KEEP_RECENT_TOOL_TURNS;
  const minChars =
    Number.isFinite(options.minChars) && options.minChars >= 0 ? options.minChars : DEFAULT_PRUNE_TOOL_MIN_CHARS;
  const protectCurrentUserTurn = options.protectCurrentUserTurn !== false;

  const toolTurnIndices = [];
  let lastUserIdx = -1;
  for (let i = 0; i < messages.length; i++) {
    const m = messages[i];
    if (m?.role === "user") {
      lastUserIdx = i;
    } else if (m?.role === "assistant" && Array.isArray(m.tool_calls) && m.tool_calls.length > 0) {
      toolTurnIndices.push(i);
    }
  }
  if (toolTurnIndices.length <= keepRecentToolTurns) {
    return { prunedCount: 0, savedChars: 0 };
  }

  let cutoff =
    keepRecentToolTurns === 0
      ? messages.length
      : toolTurnIndices[toolTurnIndices.length - keepRecentToolTurns];
  if (protectCurrentUserTurn && lastUserIdx >= 0) {
    cutoff = Math.min(cutoff, lastUserIdx);
  }
  if (cutoff <= 1) {
    return { prunedCount: 0, savedChars: 0 };
  }

  let prunedCount = 0;
  let savedChars = 0;
  for (let i = 1; i < cutoff; i++) {
    const m = messages[i];
    if (!m || m.role !== "tool" || typeof m.content !== "string") continue;
    if (m.content.length <= minChars) continue;
    if (m.content.startsWith(PRUNED_TOOL_PREFIX)) continue;

    const origLen = m.content.length;
    const lines = m.content.split(/\r?\n/);
    const firstLine = (lines.find((l) => l.trim().length > 0) || "").trim().slice(0, 120);
    const sizeLabel = origLen >= 1024 ? `${(origLen / 1024).toFixed(1)} KB` : `${origLen} char`;
    const previewPart = firstLine ? ` (${firstLine})` : "";
    const summary = `${PRUNED_TOOL_PREFIX}: ${sizeLabel}, ${lines.length} baris${previewPart}, dipangkas untuk hemat konteks]`;

    if (summary.length < origLen) {
      m.content = summary;
      prunedCount++;
      savedChars += origLen - summary.length;
    }
  }

  return { prunedCount, savedChars };
}

export function pruneOldImages(messages, keepRecentUserTurns = 2) {
  if (!Array.isArray(messages) || messages.length === 0) {
    return { prunedMessages: 0, prunedImages: 0, savedChars: 0 };
  }
  const keep = Number.isInteger(keepRecentUserTurns) && keepRecentUserTurns >= 0 ? keepRecentUserTurns : 2;
  const userIndices = [];
  for (let i = 0; i < messages.length; i++) {
    if (messages[i]?.role === "user") userIndices.push(i);
  }
  if (userIndices.length <= keep) {
    return { prunedMessages: 0, prunedImages: 0, savedChars: 0 };
  }

  const cutoff = keep === 0 ? messages.length : userIndices[userIndices.length - keep];
  let prunedMessages = 0;
  let prunedImages = 0;
  let savedChars = 0;

  for (let i = 1; i < cutoff; i++) {
    const m = messages[i];
    if (!m || !Array.isArray(m.content)) continue;
    let imgCount = 0;
    const textParts = [];
    for (const part of m.content) {
      if (part?.type === "image_url") {
        imgCount++;
      } else if (part?.type === "text" && typeof part.text === "string") {
        textParts.push(part.text);
      }
    }
    if (imgCount === 0) continue;
    const beforeLen = JSON.stringify(m.content).length;
    const note = `[Lampiran ${imgCount} gambar lama dihapus dari konteks aktif untuk hemat token — gunakan /attach jika perlu dilihat lagi]`;
    const nextContent = [...textParts, note].filter(Boolean).join("\n").trim();
    m.content = nextContent;
    prunedMessages++;
    prunedImages += imgCount;
    savedChars += Math.max(beforeLen - nextContent.length, 0);
  }

  return { prunedMessages, prunedImages, savedChars };
}

export function shouldAutoCompact(messages, modelId, thresholdRatio = 0.8, limitOverride = 0) {
  if (!Array.isArray(messages) || messages.length <= 8) return false;
  const limit =
    limitOverride > 0
      ? limitOverride
      : Math.min(getModelContextLimit(modelId), DEFAULT_AUTO_COMPACT_TOKEN_CAP);
  const ratio = Number(thresholdRatio) > 0 && Number(thresholdRatio) < 1 ? Number(thresholdRatio) : 0.8;
  return estimateMessagesTokens(messages) >= Math.floor(limit * ratio);
}

// ============================================================================
// Recent Workspaces & Interactive Directory Browser
// ============================================================================
export function loadRecentWorkspaces(home = homedir()) {
  const filePath = getWorkspacesPath(home);
  if (!existsSync(filePath)) return [];
  try {
    const parsed = JSON.parse(readFileSync(filePath, "utf8"));
    return Array.isArray(parsed)
      ? parsed.filter((p) => typeof p === "string" && existsSync(p))
      : [];
  } catch {
    return [];
  }
}

export function recordRecentWorkspace(workspaceRoot, home = homedir(), maxItems = 12) {
  if (!workspaceRoot) return;
  const normalized = resolve(workspaceRoot);
  if (!existsSync(normalized)) return;
  const dir = getBaseDir(home);
  mkdirSync(dir, { recursive: true });
  const existing = loadRecentWorkspaces(home).filter(
    (p) => p.toLowerCase() !== normalized.toLowerCase()
  );
  const next = [normalized, ...existing].slice(0, maxItems);
  writeFileSync(getWorkspacesPath(home), JSON.stringify(next, null, 2) + "\n", {
    encoding: "utf8",
    mode: 0o600,
  });
}

export function resolveWorkspaceTarget(currentRoot, rawInput, home = homedir()) {
  let target = String(rawInput || "").trim();
  if (!target) return null;
  if (
    (target.startsWith('"') && target.endsWith('"') && target.length >= 2) ||
    (target.startsWith("'") && target.endsWith("'") && target.length >= 2)
  ) {
    target = target.slice(1, -1).trim();
  } else if (target.endsWith('"') && !target.startsWith('"')) {
    // Handle Windows cmd/PowerShell trailing backslash escaping closing quote: "D:\Folder\"
    target = target.slice(0, -1).trim();
  }
  if (!target) return null;
  if (target === "~" || target.startsWith("~/") || target.startsWith("~\\")) {
    target = join(home, target.slice(1));
  }
  const full = resolve(currentRoot, target);
  if (!existsSync(full)) {
    throw new Error(`Folder tidak ditemukan: ${rawInput}`);
  }
  const st = statSync(full);
  if (!st.isDirectory()) {
    throw new Error(`Path bukan folder: ${rawInput}`);
  }
  return full;
}

export function resolveResumedWorkspaceRoot(currentRoot, session, opts = {}) {
  const baseRoot = resolve(currentRoot);
  if (opts.explicitCwd || !session?.workspaceRoot) {
    return { workspaceRoot: baseRoot, switched: false, missingOriginal: false };
  }
  try {
    const nextRoot = resolveWorkspaceTarget(baseRoot, session.workspaceRoot, opts.home);
    if (!nextRoot) {
      return { workspaceRoot: baseRoot, switched: false, missingOriginal: false };
    }
    const switched = nextRoot.toLowerCase() !== baseRoot.toLowerCase();
    return { workspaceRoot: nextRoot, switched, missingOriginal: false };
  } catch {
    return {
      workspaceRoot: baseRoot,
      switched: false,
      missingOriginal: true,
      originalWorkspaceRoot: session.workspaceRoot,
    };
  }
}

export function listWorkspaceBrowserEntries(browseDir, currentWorkspaceRoot, recentWorkspaces = []) {
  const dir = resolve(browseDir);
  const curLower = resolve(currentWorkspaceRoot).toLowerCase();
  const entries = [];

  // 1. Current browsed folder itself (if different from active workspace)
  if (dir.toLowerCase() !== curLower) {
    entries.push({
      kind: "select_here",
      label: `[Pilih folder ini] ${dir}`,
      path: dir,
      tag: "PILIH",
    });
  }

  // 2. Parent folder
  const parent = dirname(dir);
  if (parent !== dir) {
    entries.push({
      kind: "parent",
      label: ".. (Naik ke folder induk)",
      path: parent,
      tag: "NAIK",
    });
  }

  // 3. Direct subdirectories inside browseDir
  try {
    const subdirs = readdirSync(dir, { withFileTypes: true })
      .filter((d) => d.isDirectory() && !IGNORED_DIRS.has(d.name) && !d.name.startsWith("."))
      .sort((a, b) => a.name.localeCompare(b.name))
      .slice(0, 30);
    for (const d of subdirs) {
      const full = resolve(dir, d.name);
      entries.push({
        kind: "dir",
        label: `${d.name}/`,
        path: full,
        tag: full.toLowerCase() === curLower ? "AKTIF" : "FOLDER",
      });
    }
  } catch {
    // ignore unreadable directory
  }

  // 4. Recent workspaces (not already listed above)
  const listedPaths = new Set(entries.map((e) => e.path.toLowerCase()));
  for (const recent of recentWorkspaces) {
    const norm = resolve(recent);
    if (listedPaths.has(norm.toLowerCase())) continue;
    if (!existsSync(norm)) continue;
    entries.push({
      kind: "recent",
      label: norm,
      path: norm,
      tag: norm.toLowerCase() === curLower ? "AKTIF" : "TERAKHIR",
    });
  }

  return entries;
}

import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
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
    messages: Array.isArray(session.messages) ? session.messages : [],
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

  return {
    recordBeforeMutate(relPath, toolName) {
      try {
        const full = resolveInsideWorkspace(workspaceRoot, relPath);
        const existed = existsSync(full);
        const previousContent = existed ? readFileSync(full, "utf8") : null;
        stack.push({
          path: relPath,
          full,
          existed,
          previousContent,
          toolName,
          timestamp: Date.now(),
        });
        if (stack.length > 40) stack.shift();
        return previousContent;
      } catch {
        return null;
      }
    },

    undoLast() {
      if (stack.length === 0) {
        return { ok: false, message: "Belum ada perubahan file yang bisa di-undo pada sesi ini." };
      }
      const entry = stack.pop();
      try {
        if (entry.existed) {
          mkdirSync(dirname(entry.full), { recursive: true });
          writeFileSync(entry.full, entry.previousContent ?? "", "utf8");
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
      } catch (err) {
        return { ok: false, message: `Gagal undo ${entry.path}: ${err.message}` };
      }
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

export function expandFileMentions(prompt, workspaceRoot) {
  const text = String(prompt || "");
  const matches = [...text.matchAll(/(?:^|\s)@([A-Za-z0-9_./\\-]+)/g)];
  if (!matches.length) return { content: text, attached: [] };

  const seen = new Set();
  const attached = [];
  const blocks = [];

  for (const m of matches) {
    if (attached.length >= 5) break;
    const rawRel = m[1].replace(/\\/g, "/").replace(/[.,;:!?)]+$/, "");
    if (!rawRel || seen.has(rawRel)) continue;
    seen.add(rawRel);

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

  if (!attached.length) return { content: text, attached: [] };
  return { content: `${text}${blocks.join("")}`, attached };
}

// ============================================================================
// Context Compaction (/compact)
// ============================================================================
export function compactConversation(messages, keepTail = 6) {
  if (!Array.isArray(messages) || messages.length <= keepTail + 2) {
    return { compacted: false, removedCount: 0, savedChars: 0 };
  }

  const systemMsg = messages[0];
  const middle = messages.slice(1, messages.length - keepTail);
  // Ensure tail does not begin with an orphaned "tool" message
  let tailStart = messages.length - keepTail;
  while (tailStart > 1 && messages[tailStart]?.role === "tool") {
    tailStart--;
  }
  if (tailStart <= 2) {
    return { compacted: false, removedCount: 0, savedChars: 0 };
  }

  const toCompress = messages.slice(1, tailStart);
  const tail = messages.slice(tailStart);

  const beforeChars = toCompress.reduce((acc, m) => acc + JSON.stringify(m).length, 0);
  const userTopics = toCompress
    .filter((m) => m.role === "user" && typeof m.content === "string")
    .map((m) => `- ${m.content.split(/\r?\n/)[0].slice(0, 120)}`)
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
  messages.push(systemMsg, summaryMsg, ...tail);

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
  for (const m of messages) {
    chars += JSON.stringify(m).length;
  }
  return Math.ceil(chars / 4);
}

export function shouldAutoCompact(messages, modelId, thresholdRatio = 0.8, limitOverride = 0) {
  if (!Array.isArray(messages) || messages.length <= 8) return false;
  const limit = limitOverride > 0 ? limitOverride : getModelContextLimit(modelId);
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

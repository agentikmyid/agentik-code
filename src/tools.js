import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { dirname, relative, resolve, sep } from "node:path";

const IGNORED_DIRS = new Set([
  ".git",
  "node_modules",
  "dist",
  "build",
  ".next",
  "__pycache__",
  ".venv",
  "venv",
  "coverage",
]);

export const MUTATING_TOOLS = new Set(["write_file", "edit_file", "run_command"]);

export const TOOL_SCHEMAS = Object.freeze([
  {
    type: "function",
    function: {
      name: "list_dir",
      description: "List files and folders inside the workspace directory.",
      parameters: {
        type: "object",
        properties: {
          path: { type: "string", description: "Relative directory path (default '.')." },
          max_depth: { type: "integer", description: "Max recursion depth (1-4, default 2)." },
        },
      },
    },
  },
  {
    type: "function",
    function: {
      name: "search_files",
      description: "Search for a text or regex pattern across files in the workspace.",
      parameters: {
        type: "object",
        properties: {
          query: { type: "string", description: "Search text or regular expression." },
          path: { type: "string", description: "Optional relative subdirectory to search." },
          max_results: { type: "integer", description: "Max matches to return (default 40)." },
        },
        required: ["query"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "read_file",
      description: "Read a text file from the workspace with line numbers.",
      parameters: {
        type: "object",
        properties: {
          path: { type: "string", description: "Relative path to the file." },
          start_line: { type: "integer", description: "1-based start line (default 1)." },
          end_line: { type: "integer", description: "1-based inclusive end line (default 250)." },
        },
        required: ["path"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "write_file",
      description: "Create a new file or overwrite an existing file inside the workspace.",
      parameters: {
        type: "object",
        properties: {
          path: { type: "string", description: "Relative path to create or overwrite." },
          content: { type: "string", description: "Full file content." },
        },
        required: ["path", "content"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "edit_file",
      description: "Replace an exact substring inside an existing workspace file.",
      parameters: {
        type: "object",
        properties: {
          path: { type: "string", description: "Relative path to edit." },
          target: { type: "string", description: "Exact existing text to replace." },
          replacement: { type: "string", description: "Replacement text." },
        },
        required: ["path", "target", "replacement"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "run_command",
      description: "Execute a shell command in the workspace root (e.g., tests, linters, git status).",
      parameters: {
        type: "object",
        properties: {
          command: { type: "string", description: "Shell command to execute." },
          timeout_ms: { type: "integer", description: "Timeout in milliseconds (default 30000)." },
        },
        required: ["command"],
      },
    },
  },
]);

function isOutsideRoot(root, candidate) {
  const rel = relative(root, candidate);
  return rel.startsWith("..") || rel === ".." || (sep === "\\" && /^[a-zA-Z]:/.test(rel));
}

export function resolveInsideWorkspace(workspaceRoot, relPath = ".") {
  const root = resolve(workspaceRoot);
  const full = resolve(root, relPath || ".");
  if (isOutsideRoot(root, full)) {
    throw new Error(`Akses ditolak: path "${relPath}" berada di luar workspace.`);
  }

  // Symlink escape guard: verify realpath of existing target or nearest existing parent
  try {
    const realRoot = realpathSync(root);
    let checkPath = full;
    while (!existsSync(checkPath)) {
      const parent = dirname(checkPath);
      if (parent === checkPath) break;
      checkPath = parent;
    }
    if (existsSync(checkPath)) {
      const realCheck = realpathSync(checkPath);
      if (isOutsideRoot(realRoot, realCheck)) {
        throw new Error(`Akses ditolak: symlink "${relPath}" mengarah ke luar workspace.`);
      }
    }
  } catch (err) {
    if (err.message?.startsWith("Akses ditolak")) throw err;
  }

  return full;
}

export function listDirTool(workspaceRoot, args = {}) {
  const base = resolveInsideWorkspace(workspaceRoot, args.path || ".");
  const maxDepth = Math.min(Math.max(Number(args.max_depth) || 2, 1), 4);
  if (!existsSync(base)) throw new Error(`Direktori tidak ditemukan: ${args.path}`);

  const entries = [];
  function walk(dir, depth) {
    if (entries.length >= 200) return;
    const items = readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
    for (const item of items) {
      if (IGNORED_DIRS.has(item.name)) continue;
      const full = resolve(dir, item.name);
      const rel = relative(workspaceRoot, full).replace(/\\/g, "/");
      if (item.isDirectory()) {
        entries.push(`${rel}/`);
        if (depth < maxDepth) walk(full, depth + 1);
      } else {
        entries.push(rel);
      }
      if (entries.length >= 200) break;
    }
  }

  walk(base, 1);
  return entries.length ? entries.join("\n") : "(direktori kosong)";
}

export function searchFilesTool(workspaceRoot, args = {}) {
  if (!args.query) throw new Error("Parameter query wajib diisi.");
  const base = resolveInsideWorkspace(workspaceRoot, args.path || ".");
  const maxResults = Math.min(Math.max(Number(args.max_results) || 40, 1), 100);
  let regex;
  try {
    regex = new RegExp(args.query, "i");
  } catch {
    regex = new RegExp(args.query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i");
  }

  const hits = [];
  function walk(dir) {
    if (hits.length >= maxResults) return;
    for (const item of readdirSync(dir, { withFileTypes: true })) {
      if (IGNORED_DIRS.has(item.name)) continue;
      const full = resolve(dir, item.name);
      if (item.isDirectory()) {
        walk(full);
      } else {
        try {
          const st = statSync(full);
          if (st.size > 512 * 1024) continue;
          const content = readFileSync(full, "utf8");
          if (content.includes("\0")) continue;
          const lines = content.split(/\r?\n/);
          const rel = relative(workspaceRoot, full).replace(/\\/g, "/");
          for (let i = 0; i < lines.length; i++) {
            if (regex.test(lines[i])) {
              hits.push(`${rel}:${i + 1}: ${lines[i].trim().slice(0, 160)}`);
              if (hits.length >= maxResults) return;
            }
          }
        } catch {
          // skip unreadable files
        }
      }
    }
  }

  walk(base);
  return hits.length ? hits.join("\n") : `Tidak ditemukan hasil untuk "${args.query}".`;
}

export function readFileTool(workspaceRoot, args = {}) {
  if (!args.path) throw new Error("Parameter path wajib diisi.");
  const full = resolveInsideWorkspace(workspaceRoot, args.path);
  if (!existsSync(full)) throw new Error(`File tidak ditemukan: ${args.path}`);

  const lines = readFileSync(full, "utf8").split(/\r?\n/);
  const start = Math.max(Number(args.start_line) || 1, 1);
  const end = Math.min(Number(args.end_line) || start + 249, lines.length);
  const slice = lines.slice(start - 1, end);
  const numbered = slice.map((line, idx) => `${start + idx}: ${line}`).join("\n");
  const header = `File: ${args.path} (baris ${start}-${end} dari ${lines.length})`;
  return `${header}\n${numbered}`.slice(0, 24000);
}

export function writeFileTool(workspaceRoot, args = {}) {
  if (!args.path) throw new Error("Parameter path wajib diisi.");
  if (typeof args.content !== "string") throw new Error("Parameter content harus string.");
  const full = resolveInsideWorkspace(workspaceRoot, args.path);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, args.content, "utf8");
  return `File berhasil ditulis: ${args.path} (${args.content.length} karakter)`;
}

function findNormalizedRange(source, target) {
  const normTarget = target.replace(/\r\n/g, "\n");
  const map = [];
  let norm = "";
  for (let i = 0; i < source.length; i++) {
    if (source[i] === "\r" && source[i + 1] === "\n") {
      map.push(i);
      norm += "\n";
      i++;
    } else {
      map.push(i);
      norm += source[i];
    }
  }
  map.push(source.length);

  const idx = norm.indexOf(normTarget);
  if (idx === -1) return { found: false, ambiguous: false };
  const secondIdx = norm.indexOf(normTarget, idx + normTarget.length);
  if (secondIdx !== -1) return { found: true, ambiguous: true };

  return {
    found: true,
    ambiguous: false,
    start: map[idx],
    end: map[idx + normTarget.length],
  };
}

export function editFileTool(workspaceRoot, args = {}) {
  if (!args.path) throw new Error("Parameter path wajib diisi.");
  if (typeof args.target !== "string" || args.target.length === 0) {
    throw new Error("Parameter target tidak boleh kosong.");
  }
  if (typeof args.replacement !== "string") {
    throw new Error("Parameter replacement harus string.");
  }

  const full = resolveInsideWorkspace(workspaceRoot, args.path);
  if (!existsSync(full)) throw new Error(`File tidak ditemukan: ${args.path}`);

  const current = readFileSync(full, "utf8");
  const idx = current.indexOf(args.target);
  if (idx !== -1) {
    const secondIdx = current.indexOf(args.target, idx + args.target.length);
    if (secondIdx !== -1) {
      throw new Error(`Target teks muncul lebih dari 1 kali di ${args.path}. Sertakan konteks baris lebih panjang.`);
    }
    const updated = current.slice(0, idx) + args.replacement + current.slice(idx + args.target.length);
    writeFileSync(full, updated, "utf8");
    return `File berhasil di-edit: ${args.path}`;
  }

  // Fallback: CRLF/LF normalized matching while preserving the file's original line endings
  const match = findNormalizedRange(current, args.target);
  if (!match.found) {
    throw new Error(`Target teks tidak ditemukan di ${args.path}. Pastikan whitespace cocok persis.`);
  }
  if (match.ambiguous) {
    throw new Error(`Target teks muncul lebih dari 1 kali di ${args.path}. Sertakan konteks baris lebih panjang.`);
  }

  const matchedSlice = current.slice(match.start, match.end);
  const preferredEol = matchedSlice.includes("\r\n") || current.includes("\r\n") ? "\r\n" : "\n";
  const formattedReplacement = args.replacement.replace(/\r\n/g, "\n").replace(/\n/g, preferredEol);
  const updated = current.slice(0, match.start) + formattedReplacement + current.slice(match.end);
  writeFileSync(full, updated, "utf8");
  return `File berhasil di-edit: ${args.path}`;
}

function killProcessTree(child) {
  if (!child || child.killed || !child.pid) return;
  if (process.platform === "win32") {
    try {
      const killer = spawn("taskkill", ["/pid", String(child.pid), "/T", "/F"], {
        stdio: "ignore",
        windowsHide: true,
      });
      killer.unref();
    } catch {
      try {
        child.kill();
      } catch {
        // ignore
      }
    }
    return;
  }
  try {
    child.kill("SIGTERM");
  } catch {
    // ignore
  }
}

export function runCommandTool(workspaceRoot, args = {}, options = {}) {
  if (!args.command) return Promise.reject(new Error("Parameter command wajib diisi."));
  const timeout = Math.min(Math.max(Number(args.timeout_ms) || 30000, 1000), 120000);
  const { signal, onOutput } = options;

  if (signal?.aborted) {
    const err = new Error("Perintah dibatalkan oleh user.");
    err.name = "AbortError";
    return Promise.reject(err);
  }

  return new Promise((resolvePromise, rejectPromise) => {
    const child = spawn(args.command, {
      cwd: workspaceRoot,
      shell: true,
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });

    const maxBytes = 1024 * 1024 * 2;
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    let aborted = false;
    let settled = false;

    const cleanup = () => {
      clearTimeout(timer);
      if (signal) signal.removeEventListener("abort", onAbort);
    };

    const appendChunk = (target, chunk) => {
      const text = chunk.toString("utf8");
      if (onOutput) onOutput(text);
      if (target.length < maxBytes) {
        return target + text.slice(0, maxBytes - target.length);
      }
      return target;
    };

    child.stdout?.on("data", (chunk) => {
      stdout = appendChunk(stdout, chunk);
    });
    child.stderr?.on("data", (chunk) => {
      stderr = appendChunk(stderr, chunk);
    });

    const onAbort = () => {
      if (aborted) return;
      aborted = true;
      killProcessTree(child);
      const forceTimer = setTimeout(() => {
        if (!settled) {
          settled = true;
          cleanup();
          const err = new Error("Perintah dibatalkan oleh user.");
          err.name = "AbortError";
          rejectPromise(err);
        }
      }, 1500);
      forceTimer.unref?.();
      child.once("close", () => clearTimeout(forceTimer));
    };

    if (signal) {
      signal.addEventListener("abort", onAbort, { once: true });
    }

    const timer = setTimeout(() => {
      timedOut = true;
      killProcessTree(child);
    }, timeout);

    child.on("error", (err) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolvePromise(`Exit code: 1\n${err.message}`);
    });

    child.on("close", (code) => {
      if (settled) return;
      settled = true;
      cleanup();
      if (aborted) {
        const err = new Error("Perintah dibatalkan oleh user.");
        err.name = "AbortError";
        rejectPromise(err);
        return;
      }
      const combined = [stdout, stderr].filter(Boolean).join("\n").slice(0, 12000);
      if (timedOut) {
        const tail = combined ? `\n${combined}` : "";
        resolvePromise(`Exit code: 124\nCommand timed out after ${timeout} ms.${tail}`);
        return;
      }
      const exitCode = typeof code === "number" ? code : 1;
      resolvePromise(`Exit code: ${exitCode}\n${combined || "(tidak ada output)"}`);
    });
  });
}

export async function executeTool(workspaceRoot, name, args, options = {}) {
  switch (name) {
    case "list_dir":
      return listDirTool(workspaceRoot, args);
    case "search_files":
      return searchFilesTool(workspaceRoot, args);
    case "read_file":
      return readFileTool(workspaceRoot, args);
    case "write_file":
      return writeFileTool(workspaceRoot, args);
    case "edit_file":
      return editFileTool(workspaceRoot, args);
    case "run_command":
      return runCommandTool(workspaceRoot, args, options);
    default:
      throw new Error(`Tool tidak dikenal: ${name}`);
  }
}

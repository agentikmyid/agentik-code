import { spawn } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";
import { addMemoryEntry, removeMemoryEntry } from "./memory.js";

export const IGNORED_DIRS = new Set([
  ".git",
  "node_modules",
  "dist",
  "build",
  ".next",
  ".nuxt",
  ".turbo",
  ".cache",
  "out",
  "target",
  "__pycache__",
  ".venv",
  "venv",
  "coverage",
]);

export const MUTATING_TOOLS = new Set(["write_file", "edit_file", "delete_file", "move_file", "run_command"]);
export const MEMORY_TOOLS = new Set(["save_memory", "delete_memory"]);

const DANGEROUS_COMMAND_PATTERNS = [
  /(?:^|[;&|]\s*)rm\s+[^\n]*-(?:[a-z]*r[a-z]*f|[a-z]*f[a-z]*r)/i,
  /(?:^|[;&|]\s*)rm\s+-rf\b/i,
  /(?:^|[;&|]\s*)(?:del|erase)\s+[^\n]*\/[fqs]/i,
  /(?:^|[;&|]\s*)(?:rmdir|rd)\s+[^\n]*\/s/i,
  /(?:^|[;&|]\s*)git\s+push\b[^\n]*(?:--force(?:-with-lease)?|\s-f\b)/i,
  /(?:^|[;&|]\s*)git\s+reset\s+--hard\b/i,
  /(?:^|[;&|]\s*)git\s+clean\s+[^\n]*-[a-z]*f/i,
  /(?:^|[;&|]\s*)(?:format|mkfs|fdisk|diskpart)\b/i,
  /(?:^|[;&|]\s*)dd\s+if=/i,
  /(?:^|[;&|]\s*)(?:shutdown|reboot|halt|poweroff)\b/i,
  /\bDROP\s+(?:TABLE|DATABASE|SCHEMA)\b/i,
  /\bTRUNCATE\s+TABLE\b/i,
];

export function isDangerousCommand(command) {
  const text = String(command || "").trim();
  if (!text) return false;
  return DANGEROUS_COMMAND_PATTERNS.some((re) => re.test(text));
}

export function hasShellChaining(command) {
  const text = String(command || "").trim();
  if (!text) return false;
  return /(?:&&|\|\||[;|`<>\r\n]|\$\()/.test(text);
}

export function getCommandPrefix(command) {
  const tokens = String(command || "").trim().split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return "";
  if (tokens.length === 1) return tokens[0];
  const twoWordCmds = new Set(["git", "npm", "npx", "pnpm", "yarn", "node", "python", "python3", "cargo", "go", "docker"]);
  if (twoWordCmds.has(tokens[0].toLowerCase()) && !tokens[1].startsWith("-")) {
    return `${tokens[0]} ${tokens[1]}`;
  }
  return tokens[0];
}

export function globToRegExp(pattern) {
  const normalized = String(pattern || "").trim().replace(/\\/g, "/");
  let regexStr = "^";
  for (let i = 0; i < normalized.length; i++) {
    const ch = normalized[i];
    if (ch === "*") {
      if (normalized[i + 1] === "*") {
        i++;
        if (normalized[i + 1] === "/") {
          i++;
          regexStr += "(?:.*/)?";
        } else {
          regexStr += ".*";
        }
      } else {
        regexStr += "[^/]*";
      }
    } else if (ch === "?") {
      regexStr += "[^/]";
    } else if ("/.+^${}()|[]\\".includes(ch)) {
      regexStr += "\\" + ch;
    } else {
      regexStr += ch;
    }
  }
  regexStr += "$";
  return new RegExp(regexStr, "i");
}

export function matchGlob(relPath, pattern) {
  if (!pattern) return true;
  const normPath = String(relPath || "").replace(/\\/g, "/");
  const rawPattern = String(pattern).trim().replace(/\\/g, "/");
  if (!rawPattern) return true;
  const re = globToRegExp(rawPattern);
  if (re.test(normPath)) return true;
  // If pattern has no slash (e.g. '*.js'), also match basename
  if (!rawPattern.includes("/")) {
    const base = normPath.split("/").pop() || "";
    return re.test(base);
  }
  return false;
}

export function loadGitignoreMatcher(workspaceRoot) {
  const gitignorePath = resolve(workspaceRoot, ".gitignore");
  if (!existsSync(gitignorePath)) {
    return () => false;
  }
  let raw = "";
  try {
    raw = readFileSync(gitignorePath, "utf8");
  } catch {
    return () => false;
  }

  const rules = [];
  for (const rawLine of raw.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    let negated = false;
    let pattern = trimmed;
    if (pattern.startsWith("!")) {
      negated = true;
      pattern = pattern.slice(1);
    }
    const dirOnly = pattern.endsWith("/");
    if (dirOnly) pattern = pattern.slice(0, -1);
    const anchored = pattern.startsWith("/");
    if (anchored) pattern = pattern.slice(1);
    if (!pattern) continue;
    const hasSlash = pattern.includes("/");
    const regex = globToRegExp(pattern);
    rules.push({ negated, dirOnly, anchored, hasSlash, regex });
  }

  if (rules.length === 0) return () => false;

  return (relPath, isDirectory = false) => {
    const norm = String(relPath || "").replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
    if (!norm) return false;
    const parts = norm.split("/");
    const baseName = parts[parts.length - 1];
    let ignored = false;
    for (const rule of rules) {
      if (rule.dirOnly && !isDirectory) continue;
      let matched = false;
      if (rule.anchored || rule.hasSlash) {
        matched = rule.regex.test(norm);
      } else {
        matched = rule.regex.test(baseName) || rule.regex.test(norm);
      }
      if (matched) {
        ignored = !rule.negated;
      }
    }
    return ignored;
  };
}

const CMD_ANSI_RE = /\x1b(?:\][^\x07\x1b]*(?:\x07|\x1b\\)|\[[0-?]*[ -/]*[@-~]|[@-Z\\-_])/g;

export function sanitizeCommandOutput(text) {
  const cleaned = String(text ?? "")
    .replace(CMD_ANSI_RE, "")
    .replace(/\r\n/g, "\n");
  const lines = cleaned.split("\n").map((line) => {
    if (!line.includes("\r")) return line;
    const segments = line.split("\r");
    for (let i = segments.length - 1; i >= 0; i--) {
      if (segments[i].length > 0) return segments[i];
    }
    return "";
  });
  return lines
    .join("\n")
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, "");
}

export function truncateCommandOutput(text, maxChars = 12000) {
  const str = String(text || "");
  if (str.length <= maxChars) return str;
  const headSize = Math.floor(maxChars * 0.25);
  const tailSize = Math.max(maxChars - headSize - 80, 500);
  const omitted = str.length - headSize - tailSize;
  return `${str.slice(0, headSize)}\n... [dipotong ${omitted} karakter] ...\n${str.slice(str.length - tailSize)}`;
}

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
          file_glob: { type: "string", description: "Optional file glob filter (e.g., '*.js', 'src/**/*.test.js')." },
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
      description:
        "Replace exact text inside an existing workspace file. Pass target+replacement for one change, or edits: [{ target, replacement, replace_all? }] to apply multiple changes to the same file atomically in one call.",
      parameters: {
        type: "object",
        properties: {
          path: { type: "string", description: "Relative path to edit." },
          target: { type: "string", description: "Exact existing text to replace (for single edit)." },
          replacement: { type: "string", description: "Replacement text (for single edit)." },
          replace_all: { type: "boolean", description: "Replace all occurrences instead of requiring a unique match (default false)." },
          edits: {
            type: "array",
            description: "List of { target, replacement, replace_all? } edits to apply atomically to this file in one call. Preferred when changing multiple places in the same file.",
            items: {
              type: "object",
              properties: {
                target: { type: "string", description: "Exact existing text to replace." },
                replacement: { type: "string", description: "Replacement text." },
                replace_all: { type: "boolean", description: "Replace all occurrences (default false)." },
              },
              required: ["target", "replacement"],
            },
          },
        },
        required: ["path"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "delete_file",
      description: "Delete an existing file inside the workspace (supports /undo rollback).",
      parameters: {
        type: "object",
        properties: {
          path: { type: "string", description: "Relative path of the file to delete." },
        },
        required: ["path"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "move_file",
      description: "Move or rename an existing file inside the workspace (supports /undo rollback).",
      parameters: {
        type: "object",
        properties: {
          from: { type: "string", description: "Relative source file path." },
          to: { type: "string", description: "Relative destination file path." },
          overwrite: { type: "boolean", description: "Overwrite destination if it already exists (default false)." },
        },
        required: ["from", "to"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "web_fetch",
      description: "Fetch text, JSON, or HTML content from an HTTP/HTTPS URL using built-in fetch.",
      parameters: {
        type: "object",
        properties: {
          url: { type: "string", description: "HTTP or HTTPS URL to fetch." },
          max_chars: { type: "integer", description: "Maximum characters to return (500-30000, default 12000)." },
          timeout_ms: { type: "integer", description: "Request timeout in milliseconds (1000-60000, default 15000)." },
        },
        required: ["url"],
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
  {
    type: "function",
    function: {
      name: "save_memory",
      description:
        "Save a concise, lasting preference, architectural decision, workflow rule, or non-trivial bugfix lesson to local persistent memory (~/.agentik-code/memory). Never store secrets, API keys, passwords, or trivial one-off facts.",
      parameters: {
        type: "object",
        properties: {
          content: {
            type: "string",
            description: "Single-line concise note to remember across sessions (max 280 chars).",
          },
          scope: {
            type: "string",
            enum: ["project", "global"],
            description: "'project' for repo-specific facts/decisions (default), 'global' for cross-repo user preferences.",
          },
          category: {
            type: "string",
            enum: ["preference", "decision", "bugfix", "architecture", "workflow", "note"],
            description: "Category of the memory entry (default 'note').",
          },
        },
        required: ["content"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "delete_memory",
      description: "Remove an outdated or incorrect entry from local persistent memory by keyword or 1-based index.",
      parameters: {
        type: "object",
        properties: {
          query: { type: "string", description: "Keyword or substring of the memory entry to remove." },
          index: { type: "integer", description: "Optional 1-based index of the memory entry to remove." },
          scope: {
            type: "string",
            enum: ["project", "global"],
            description: "Memory scope ('project' or 'global', default 'project').",
          },
        },
      },
    },
  },
]);

function isOutsideRoot(root, candidate) {
  const rel = relative(root, candidate);
  return (
    rel === ".." ||
    rel.startsWith(`..${sep}`) ||
    rel.startsWith("../") ||
    (sep === "\\" && /^[a-zA-Z]:/.test(rel)) ||
    isAbsolute(rel)
  );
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
  if (!statSync(base).isDirectory()) {
    throw new Error(`Path adalah file, bukan direktori: ${args.path} (gunakan read_file untuk membacanya).`);
  }

  const isGitignored = loadGitignoreMatcher(workspaceRoot);
  const entries = [];
  function walk(dir, depth) {
    if (entries.length >= 200) return;
    const items = readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
    for (const item of items) {
      if (IGNORED_DIRS.has(item.name)) continue;
      const full = resolve(dir, item.name);
      const rel = relative(workspaceRoot, full).replace(/\\/g, "/");
      const isDir = item.isDirectory();
      if (isGitignored(rel, isDir)) continue;
      if (isDir) {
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
  if (!existsSync(base)) throw new Error(`Path tidak ditemukan: ${args.path}`);
  const maxResults = Math.min(Math.max(Number(args.max_results) || 40, 1), 100);
  const fileGlob = typeof args.file_glob === "string" ? args.file_glob.trim() : "";
  const isGitignored = loadGitignoreMatcher(workspaceRoot);
  let regex;
  try {
    regex = new RegExp(args.query, "i");
  } catch {
    regex = new RegExp(args.query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i");
  }

  const hits = [];
  function searchSingleFile(full, rel) {
    if (hits.length >= maxResults) return;
    if (fileGlob && !matchGlob(rel, fileGlob)) return;
    try {
      const st = statSync(full);
      if (st.size > 512 * 1024) return;
      const content = readFileSync(full, "utf8");
      if (content.includes("\0")) return;
      const lines = content.split(/\r?\n/);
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

  const baseStat = statSync(base);
  if (baseStat.isFile()) {
    const rel = relative(workspaceRoot, base).replace(/\\/g, "/");
    searchSingleFile(base, rel);
    return hits.length ? hits.join("\n") : `Tidak ditemukan hasil untuk "${args.query}".`;
  }

  function walk(dir) {
    if (hits.length >= maxResults) return;
    for (const item of readdirSync(dir, { withFileTypes: true })) {
      if (IGNORED_DIRS.has(item.name)) continue;
      const full = resolve(dir, item.name);
      const rel = relative(workspaceRoot, full).replace(/\\/g, "/");
      const isDir = item.isDirectory();
      if (isGitignored(rel, isDir)) continue;
      if (isDir) {
        walk(full);
      } else {
        searchSingleFile(full, rel);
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
  const st = statSync(full);
  if (st.isDirectory()) {
    throw new Error(`Path adalah direktori, bukan file: ${args.path} (gunakan list_dir untuk melihat isinya).`);
  }

  const lines = readFileSync(full, "utf8").split(/\r?\n/);
  const rawStart = Number(args.start_line);
  const start = Number.isFinite(rawStart) && rawStart >= 1 ? Math.floor(rawStart) : 1;
  if (start > lines.length) {
    return `File: ${args.path} (baris diminta ${start} melebihi total ${lines.length} baris)`;
  }
  const rawEnd = Number(args.end_line);
  const requestedEnd = Number.isFinite(rawEnd) && rawEnd >= 1 ? Math.floor(rawEnd) : start + 249;
  const end = Math.min(Math.max(requestedEnd, start), lines.length);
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

function findAllNormalizedRanges(source, target) {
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

  const ranges = [];
  let pos = 0;
  while (pos <= norm.length) {
    const idx = norm.indexOf(normTarget, pos);
    if (idx === -1) break;
    ranges.push({ start: map[idx], end: map[idx + normTarget.length] });
    pos = idx + normTarget.length;
  }
  return ranges;
}

function applySingleEditToContent(current, target, replacement, replaceAll, filePath, labelPrefix = "") {
  const prefix = labelPrefix ? `${labelPrefix}: ` : "";
  const idx = current.indexOf(target);
  if (idx !== -1) {
    const formattedReplacement =
      current.includes("\r\n") && !target.includes("\r\n") && replacement.includes("\n")
        ? replacement.replace(/\r\n/g, "\n").replace(/\n/g, "\r\n")
        : replacement;
    if (replaceAll) {
      const parts = current.split(target);
      const count = parts.length - 1;
      return { content: parts.join(formattedReplacement), count };
    }
    const secondIdx = current.indexOf(target, idx + target.length);
    if (secondIdx !== -1) {
      throw new Error(`${prefix}Target teks muncul lebih dari 1 kali di ${filePath}. Sertakan konteks baris lebih panjang atau gunakan replace_all: true.`);
    }
    return {
      content: current.slice(0, idx) + formattedReplacement + current.slice(idx + target.length),
      count: 1,
    };
  }

  // Fallback: CRLF/LF normalized matching while preserving the file's original line endings
  if (replaceAll) {
    const ranges = findAllNormalizedRanges(current, target);
    if (ranges.length === 0) {
      throw new Error(`${prefix}Target teks tidak ditemukan di ${filePath}. Pastikan whitespace cocok persis.`);
    }
    const preferredEol = current.includes("\r\n") ? "\r\n" : "\n";
    const formattedReplacement = replacement.replace(/\r\n/g, "\n").replace(/\n/g, preferredEol);
    let updated = "";
    let cursor = 0;
    for (const r of ranges) {
      updated += current.slice(cursor, r.start) + formattedReplacement;
      cursor = r.end;
    }
    updated += current.slice(cursor);
    return { content: updated, count: ranges.length };
  }

  const match = findNormalizedRange(current, target);
  if (!match.found) {
    throw new Error(`${prefix}Target teks tidak ditemukan di ${filePath}. Pastikan whitespace cocok persis.`);
  }
  if (match.ambiguous) {
    throw new Error(`${prefix}Target teks muncul lebih dari 1 kali di ${filePath}. Sertakan konteks baris lebih panjang atau gunakan replace_all: true.`);
  }

  const matchedSlice = current.slice(match.start, match.end);
  const preferredEol = matchedSlice.includes("\r\n") || current.includes("\r\n") ? "\r\n" : "\n";
  const formattedReplacement = replacement.replace(/\r\n/g, "\n").replace(/\n/g, preferredEol);
  return {
    content: current.slice(0, match.start) + formattedReplacement + current.slice(match.end),
    count: 1,
  };
}

export function editFileTool(workspaceRoot, args = {}) {
  if (!args.path) throw new Error("Parameter path wajib diisi.");

  const hasBatchEdits = Array.isArray(args.edits) && args.edits.length > 0;
  if (hasBatchEdits) {
    for (let i = 0; i < args.edits.length; i++) {
      const item = args.edits[i];
      if (!item || typeof item.target !== "string" || item.target.length === 0) {
        throw new Error(`Edit #${i + 1}: Parameter target tidak boleh kosong.`);
      }
      if (typeof item.replacement !== "string") {
        throw new Error(`Edit #${i + 1}: Parameter replacement harus string.`);
      }
    }
  } else {
    if (typeof args.target !== "string" || args.target.length === 0) {
      throw new Error("Parameter target tidak boleh kosong.");
    }
    if (typeof args.replacement !== "string") {
      throw new Error("Parameter replacement harus string.");
    }
  }

  const full = resolveInsideWorkspace(workspaceRoot, args.path);
  if (!existsSync(full)) throw new Error(`File tidak ditemukan: ${args.path}`);

  const current = readFileSync(full, "utf8");

  if (hasBatchEdits) {
    let working = current;
    let totalCount = 0;
    for (let i = 0; i < args.edits.length; i++) {
      const item = args.edits[i];
      const res = applySingleEditToContent(
        working,
        item.target,
        item.replacement,
        Boolean(item.replace_all),
        args.path,
        `Edit #${i + 1}`
      );
      working = res.content;
      totalCount += res.count;
    }
    writeFileSync(full, working, "utf8");
    return `File berhasil di-edit: ${args.path} (${args.edits.length} edit, ${totalCount} penggantian)`;
  }

  const replaceAll = Boolean(args.replace_all);
  const res = applySingleEditToContent(current, args.target, args.replacement, replaceAll, args.path);
  writeFileSync(full, res.content, "utf8");
  return replaceAll
    ? `File berhasil di-edit: ${args.path} (${res.count} penggantian)`
    : `File berhasil di-edit: ${args.path}`;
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
    // Kill entire POSIX process group when spawned with detached: true
    process.kill(-child.pid, "SIGTERM");
  } catch {
    try {
      child.kill("SIGTERM");
    } catch {
      // ignore
    }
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
      detached: process.platform !== "win32",
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });

    const maxBytes = 1024 * 1024 * 2;
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    let aborted = false;
    let settled = false;
    let timeoutForceTimer = null;

    const cleanup = () => {
      clearTimeout(timer);
      if (timeoutForceTimer) {
        clearTimeout(timeoutForceTimer);
        timeoutForceTimer = null;
      }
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
          if (process.platform !== "win32" && child.pid) {
            try {
              process.kill(-child.pid, "SIGKILL");
            } catch {
              try {
                child.kill("SIGKILL");
              } catch {
                // ignore
              }
            }
          }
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
      timeoutForceTimer = setTimeout(() => {
        if (settled) return;
        if (process.platform !== "win32" && child.pid) {
          try {
            process.kill(-child.pid, "SIGKILL");
          } catch {
            try {
              child.kill("SIGKILL");
            } catch {
              // ignore
            }
          }
        }
        settled = true;
        cleanup();
        const combined = truncateCommandOutput(sanitizeCommandOutput([stdout, stderr].filter(Boolean).join("\n")), 12000);
        const tail = combined ? `\n${combined}` : "";
        resolvePromise(`Exit code: 124\nCommand timed out after ${timeout} ms.${tail}`);
      }, 1500);
      timeoutForceTimer.unref?.();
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
      const combined = truncateCommandOutput(sanitizeCommandOutput([stdout, stderr].filter(Boolean).join("\n")), 12000);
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

export function deleteFileTool(workspaceRoot, args = {}) {
  if (!args.path) throw new Error("Parameter path wajib diisi.");
  const full = resolveInsideWorkspace(workspaceRoot, args.path);
  const root = resolve(workspaceRoot);
  if (full === root) throw new Error("Tidak boleh menghapus folder root workspace.");
  if (!existsSync(full)) throw new Error(`File tidak ditemukan: ${args.path}`);
  const st = statSync(full);
  if (!st.isFile()) throw new Error(`Path bukan file (tidak dapat menghapus direktori): ${args.path}`);
  unlinkSync(full);
  return `File berhasil dihapus: ${args.path}`;
}

export function moveFileTool(workspaceRoot, args = {}) {
  if (!args.from) throw new Error("Parameter from wajib diisi.");
  if (!args.to) throw new Error("Parameter to wajib diisi.");
  const fromFull = resolveInsideWorkspace(workspaceRoot, args.from);
  const toFull = resolveInsideWorkspace(workspaceRoot, args.to);
  if (!existsSync(fromFull)) throw new Error(`File sumber tidak ditemukan: ${args.from}`);
  const st = statSync(fromFull);
  if (!st.isFile()) throw new Error(`Sumber bukan file: ${args.from}`);
  if (fromFull === toFull) return `File tidak berubah (sumber dan tujuan sama): ${args.from}`;
  const sameCaseInsensitive =
    process.platform === "win32" &&
    fromFull.toLowerCase() === toFull.toLowerCase() &&
    fromFull !== toFull;
  if (sameCaseInsensitive) {
    try {
      renameSync(fromFull, toFull);
    } catch {
      const tmpPath = `${fromFull}.acode-tmp-${process.pid}-${Date.now()}`;
      renameSync(fromFull, tmpPath);
      try {
        renameSync(tmpPath, toFull);
      } catch (err2) {
        try {
          renameSync(tmpPath, fromFull);
        } catch {}
        throw err2;
      }
    }
    return `File berhasil dipindahkan: ${args.from} -> ${args.to}`;
  }
  if (existsSync(toFull) && !args.overwrite) {
    throw new Error(`File tujuan sudah ada: ${args.to} (set overwrite: true jika ingin menimpa).`);
  }
  if (existsSync(toFull) && statSync(toFull).isDirectory()) {
    throw new Error(`Tujuan adalah direktori: ${args.to}`);
  }
  mkdirSync(dirname(toFull), { recursive: true });
  try {
    renameSync(fromFull, toFull);
  } catch (err) {
    if (err?.code === "EXDEV" || err?.code === "EPERM") {
      copyFileSync(fromFull, toFull);
      unlinkSync(fromFull);
    } else {
      throw err;
    }
  }
  return `File berhasil dipindahkan: ${args.from} -> ${args.to}`;
}

function decodeHtmlEntities(text) {
  const named = {
    nbsp: " ",
    amp: "&",
    lt: "<",
    gt: ">",
    quot: '"',
    apos: "'",
    mdash: "—",
    ndash: "–",
    hellip: "…",
    middot: "·",
    bull: "•",
    copy: "©",
  };
  return String(text || "")
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => {
      const cp = Number.parseInt(hex, 16);
      return cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : " ";
    })
    .replace(/&#(\d+);/g, (_, dec) => {
      const cp = Number.parseInt(dec, 10);
      return cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : " ";
    })
    .replace(/&([a-z]+);/gi, (m, key) => named[key.toLowerCase()] ?? m);
}

export function stripHtmlToText(html) {
  const stripped = String(html || "")
    .replace(/<!--[\s\S]*?(?:-->|$)/g, " ")
    .replace(/<(script|style|noscript|svg|template)\b[^>]*>[\s\S]*?(?:<\/\1\s*>|$)/gi, " ")
    .replace(/<\/?(?:p|div|br|li|tr|h[1-6]|section|article|header|footer|nav|main|aside|pre|blockquote|ul|ol|dl|dt|dd|table|thead|tbody|hr)\b[^>]*>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/<[^>]*$/g, "");
  return decodeHtmlEntities(stripped)
    .replace(/\r\n/g, "\n")
    .replace(/\r/g, "\n")
    .replace(/[ \t\u00a0]+/g, " ")
    .replace(/[ \t]*\n[ \t]*/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

async function readResponseTextLimited(res, maxBytes) {
  if (!res.body || typeof res.body.getReader !== "function") {
    const full = await res.text();
    const truncatedByBytes = Buffer.byteLength(full, "utf8") > maxBytes;
    return { text: truncatedByBytes ? full.slice(0, maxBytes) : full, truncatedByBytes };
  }
  const reader = res.body.getReader();
  const decoder = new TextDecoder("utf-8", { fatal: false });
  let totalBytes = 0;
  let text = "";
  let truncatedByBytes = false;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;
      const remaining = maxBytes - totalBytes;
      if (value.byteLength > remaining) {
        text += decoder.decode(value.subarray(0, remaining), { stream: false });
        totalBytes += remaining;
        truncatedByBytes = true;
        await reader.cancel().catch(() => {});
        break;
      }
      text += decoder.decode(value, { stream: true });
      totalBytes += value.byteLength;
    }
    if (!truncatedByBytes) {
      text += decoder.decode();
    }
  } finally {
    reader.releaseLock?.();
  }
  return { text, truncatedByBytes };
}

export async function webFetchTool(args = {}, options = {}) {
  const rawUrl = String(args.url || "").trim();
  if (!rawUrl) throw new Error("Parameter url wajib diisi.");
  let parsedUrl;
  try {
    parsedUrl = new URL(rawUrl);
  } catch {
    throw new Error(`URL tidak valid: ${rawUrl}`);
  }
  if (parsedUrl.protocol !== "http:" && parsedUrl.protocol !== "https:") {
    throw new Error(`Protokol tidak didukung (${parsedUrl.protocol}). Gunakan http:// atau https://.`);
  }

  const maxChars = Math.min(Math.max(Number(args.max_chars) || 12000, 500), 30000);
  const timeoutMs = Math.min(Math.max(Number(args.timeout_ms) || 15000, 1000), 60000);
  const controller = new AbortController();
  const parentSignal = options?.signal;
  const onParentAbort = () => controller.abort(parentSignal?.reason);
  if (parentSignal) {
    if (parentSignal.aborted) {
      const err = new Error("Permintaan dibatalkan oleh user.");
      err.name = "AbortError";
      throw err;
    }
    parentSignal.addEventListener("abort", onParentAbort, { once: true });
  }

  const timer = setTimeout(() => controller.abort(new Error("timeout")), timeoutMs);
  try {
    const res = await fetch(parsedUrl.toString(), {
      method: "GET",
      redirect: "follow",
      signal: controller.signal,
      headers: {
        "User-Agent": "AgentikCode/2.2 (+https://agentik.my.id)",
        Accept: "text/markdown, text/plain, application/json, text/html;q=0.9, */*;q=0.5",
      },
    });
    const contentType = res.headers.get("content-type") || "unknown";
    const isHtml = /text\/html|application\/xhtml\+xml/i.test(contentType);
    const isJson = /application\/json|\+json/i.test(contentType);
    const maxBytes = isHtml
      ? Math.min(Math.max(maxChars * 8, 256 * 1024), 1024 * 1024)
      : Math.min(Math.max(maxChars * 4, 64 * 1024), 512 * 1024);
    const { text: rawText, truncatedByBytes } = await readResponseTextLimited(res, maxBytes);
    let cleaned;
    if (isHtml) {
      cleaned = stripHtmlToText(rawText);
    } else if (isJson) {
      try {
        cleaned = JSON.stringify(JSON.parse(rawText), null, 2);
      } catch {
        cleaned = sanitizeCommandOutput(rawText);
      }
    } else {
      cleaned = sanitizeCommandOutput(rawText);
    }
    let body;
    if (cleaned.length > maxChars) {
      const reason = truncatedByBytes
        ? `dipotong: batas stream ${Math.round(maxBytes / 1024)} KB & ${maxChars} karakter tercapai`
        : `dipotong ${cleaned.length - maxChars} karakter`;
      body = `${cleaned.slice(0, maxChars)}\n... [${reason}]`;
    } else if (truncatedByBytes) {
      body = `${cleaned}\n... [dipotong: respons melebihi batas baca ${Math.round(maxBytes / 1024)} KB]`;
    } else {
      body = cleaned;
    }
    const shortType = contentType.split(";")[0].trim();
    const statusPart = [res.status, res.statusText].filter(Boolean).join(" ");
    return `Status: ${statusPart} · ${shortType} · ${res.url || parsedUrl.toString()}\n${body || "(konten kosong)"}`;
  } catch (err) {
    if (parentSignal?.aborted) {
      const abortErr = new Error("Permintaan dibatalkan oleh user.");
      abortErr.name = "AbortError";
      throw abortErr;
    }
    if (controller.signal.aborted) {
      throw new Error(`web_fetch timeout setelah ${timeoutMs} ms: ${parsedUrl.toString()}`);
    }
    throw new Error(`web_fetch gagal: ${err?.message || String(err)}`);
  } finally {
    clearTimeout(timer);
    if (parentSignal) parentSignal.removeEventListener("abort", onParentAbort);
  }
}

export function saveMemoryTool(workspaceRoot, args = {}, options = {}) {
  const res = addMemoryEntry({
    text: args.content ?? args.text ?? "",
    scope: args.scope === "global" ? "global" : "project",
    category: args.category || "note",
    workspaceRoot,
    home: options.memoryHome,
  });
  if (!res.ok) {
    return `Gagal menyimpan memori: ${res.error}`;
  }
  options.onMemoryUpdated?.({
    action: "save",
    scope: res.scope,
    category: res.entry.category,
    text: res.entry.text,
    updated: res.updated,
    totalCount: res.totalCount,
  });
  const scopeLabel = res.scope === "global" ? "global" : "proyek";
  return `Memori ${scopeLabel} ${res.updated ? "diperbarui" : "disimpan"} [${res.entry.category}]: ${res.entry.text} (total: ${res.totalCount})`;
}

export function deleteMemoryTool(workspaceRoot, args = {}, options = {}) {
  const res = removeMemoryEntry({
    scope: args.scope === "global" ? "global" : "project",
    index: args.index,
    query: args.query,
    workspaceRoot,
    home: options.memoryHome,
  });
  if (!res.ok) {
    return `Gagal menghapus memori: ${res.error}`;
  }
  options.onMemoryUpdated?.({
    action: "delete",
    scope: res.scope,
    category: res.removed.category,
    text: res.removed.text,
    remainingCount: res.remainingCount,
  });
  const scopeLabel = res.scope === "global" ? "global" : "proyek";
  return `Memori ${scopeLabel} dihapus: ${res.removed.text} (sisa: ${res.remainingCount})`;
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
    case "delete_file":
      return deleteFileTool(workspaceRoot, args);
    case "move_file":
      return moveFileTool(workspaceRoot, args);
    case "web_fetch":
      return webFetchTool(args, options);
    case "run_command":
      return runCommandTool(workspaceRoot, args, options);
    case "save_memory":
      return saveMemoryTool(workspaceRoot, args, options);
    case "delete_memory":
      return deleteMemoryTool(workspaceRoot, args, options);
    default:
      if (options?.mcpManager?.hasTool?.(name)) {
        return options.mcpManager.callTool(name, args, { signal: options.signal });
      }
      throw new Error(`Tool tidak dikenal: ${name}`);
  }
}

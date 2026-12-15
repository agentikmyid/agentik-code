import { execSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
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

export function resolveInsideWorkspace(workspaceRoot, relPath = ".") {
  const root = resolve(workspaceRoot);
  const full = resolve(root, relPath || ".");
  const rel = relative(root, full);
  if (rel.startsWith("..") || rel === ".." || (sep === "\\" && /^[a-zA-Z]:/.test(rel))) {
    throw new Error(`Akses ditolak: path "${relPath}" berada di luar workspace.`);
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
  if (idx === -1) {
    throw new Error(`Target teks tidak ditemukan di ${args.path}. Pastikan whitespace cocok persis.`);
  }
  const secondIdx = current.indexOf(args.target, idx + args.target.length);
  if (secondIdx !== -1) {
    throw new Error(`Target teks muncul lebih dari 1 kali di ${args.path}. Sertakan konteks baris lebih panjang.`);
  }

  const updated = current.slice(0, idx) + args.replacement + current.slice(idx + args.target.length);
  writeFileSync(full, updated, "utf8");
  return `File berhasil di-edit: ${args.path}`;
}

export function runCommandTool(workspaceRoot, args = {}) {
  if (!args.command) throw new Error("Parameter command wajib diisi.");
  const timeout = Math.min(Math.max(Number(args.timeout_ms) || 30000, 1000), 120000);
  try {
    const out = execSync(args.command, {
      cwd: workspaceRoot,
      encoding: "utf8",
      timeout,
      stdio: ["ignore", "pipe", "pipe"],
      maxBuffer: 1024 * 1024 * 4,
    });
    return `Exit code: 0\n${(out || "(tidak ada output)").slice(0, 12000)}`;
  } catch (err) {
    const stdout = err.stdout ? String(err.stdout) : "";
    const stderr = err.stderr ? String(err.stderr) : "";
    const code = typeof err.status === "number" ? err.status : 1;
    const combined = [stdout, stderr].filter(Boolean).join("\n").slice(0, 12000);
    return `Exit code: ${code}\n${combined || err.message}`;
  }
}

export function executeTool(workspaceRoot, name, args) {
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
      return runCommandTool(workspaceRoot, args);
    default:
      throw new Error(`Tool tidak dikenal: ${name}`);
  }
}

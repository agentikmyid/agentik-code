import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join, resolve } from "node:path";

export const MAX_MEMORY_ENTRIES_PER_SCOPE = 60;
export const MAX_MEMORY_ENTRY_CHARS = 280;
export const MAX_MEMORY_PROMPT_CHARS = 3000;

export const MEMORY_CATEGORIES = Object.freeze([
  "preference",
  "decision",
  "bugfix",
  "architecture",
  "workflow",
  "note",
]);

const SECRET_PATTERNS = [
  { name: "Agentik API Key", re: /\bagtk_(?:live|test)_[A-Za-z0-9_-]{8,}/i },
  { name: "OpenAI/Provider API Key", re: /\bsk-(?:proj-|live-|ant-)?[A-Za-z0-9_-]{16,}/ },
  { name: "GitHub Token", re: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}/ },
  { name: "GitLab Token", re: /\bglpat-[A-Za-z0-9_-]{16,}/ },
  { name: "Google API Key", re: /\bAIza[0-9A-Za-z_-]{20,}/ },
  { name: "AWS Access Key", re: /\bAKIA[0-9A-Z]{16}\b/ },
  { name: "Slack Token", re: /\bxox[baprs]-[0-9A-Za-z-]{10,}/ },
  { name: "Bearer Token", re: /\bBearer\s+[A-Za-z0-9._~+/-]{16,}/i },
  { name: "Private Key Block", re: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/i },
  {
    name: "Credential Assignment",
    re: /(?:^|[\s"'`({[;,_-])(?:api[_-]?key|secret(?:[_-]?key)?|access[_-]?token|refresh[_-]?token|auth[_-]?token|password|passwd|pwd|private[_-]?key)\s*[:=]\s*["']?[^\s"']{8,}/i,
  },
  {
    name: "Database URL with Password",
    re: /\b(?:postgres(?:ql)?|mysql|mongodb(?:\+srv)?|redis):\/\/[^:\s]+:[^@\s]+@/i,
  },
];

export function detectSensitiveMemoryContent(text) {
  const raw = String(text || "");
  for (const item of SECRET_PATTERNS) {
    if (item.re.test(raw)) {
      return { sensitive: true, reason: item.name };
    }
  }
  return { sensitive: false, reason: "" };
}

export function getMemoryDir(home = homedir()) {
  return join(home, ".agentik-code", "memory");
}

export function getProjectMemoryKey(workspaceRoot) {
  const normalized = resolve(String(workspaceRoot || process.cwd()));
  const canonical = process.platform === "win32" ? normalized.toLowerCase() : normalized;
  const hash = createHash("sha1").update(canonical).digest("hex").slice(0, 10);
  const slug = (basename(normalized) || "workspace")
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 28) || "workspace";
  return `${slug}-${hash}`;
}

export function getMemoryFilePath(scope = "project", workspaceRoot = process.cwd(), home = homedir()) {
  const baseDir = getMemoryDir(home);
  if (scope === "global") {
    return join(baseDir, "global.md");
  }
  return join(baseDir, "projects", `${getProjectMemoryKey(workspaceRoot)}.md`);
}

function normalizeEntryText(text) {
  return String(text || "")
    .replace(/[\r\n]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, MAX_MEMORY_ENTRY_CHARS);
}

function normalizeCategory(category) {
  const clean = String(category || "note").trim().toLowerCase();
  return MEMORY_CATEGORIES.includes(clean) ? clean : "note";
}

function todayIsoDate() {
  return new Date().toISOString().slice(0, 10);
}

function parseMemoryMarkdown(rawText) {
  const entries = [];
  const lines = String(rawText || "").split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed.startsWith("- ")) continue;
    const body = trimmed.slice(2).trim();
    if (!body) continue;
    const m = body.match(/^\[(\d{4}-\d{2}-\d{2})\]\s+\[([a-z0-9_-]+)\]\s+(.+)$/i);
    if (m) {
      entries.push({
        date: m[1],
        category: normalizeCategory(m[2]),
        text: m[3].trim(),
      });
    } else {
      entries.push({
        date: "",
        category: "note",
        text: body,
      });
    }
  }
  return entries.map((e, i) => ({ ...e, index: i + 1 }));
}

function serializeMemoryMarkdown(entries, { scope = "project", workspaceRoot = "" } = {}) {
  const title = scope === "global" ? "# Agentik Code — Global Memory" : "# Agentik Code — Project Memory";
  const header = [title];
  if (scope !== "global" && workspaceRoot) {
    header.push(`<!-- workspace: ${resolve(workspaceRoot)} -->`);
  }
  header.push("");
  for (const e of entries) {
    const date = e.date || todayIsoDate();
    const cat = normalizeCategory(e.category);
    header.push(`- [${date}] [${cat}] ${normalizeEntryText(e.text)}`);
  }
  return header.join("\n") + "\n";
}

export function loadMemoryEntries(scope = "project", workspaceRoot = process.cwd(), home = homedir()) {
  const filePath = getMemoryFilePath(scope, workspaceRoot, home);
  if (!existsSync(filePath)) return [];
  try {
    const raw = readFileSync(filePath, "utf8");
    return parseMemoryMarkdown(raw);
  } catch {
    return [];
  }
}

function writeMemoryEntries(entries, scope, workspaceRoot, home) {
  const filePath = getMemoryFilePath(scope, workspaceRoot, home);
  const dir = scope === "global" ? getMemoryDir(home) : join(getMemoryDir(home), "projects");
  mkdirSync(dir, { recursive: true });
  const bounded = entries.slice(-MAX_MEMORY_ENTRIES_PER_SCOPE);
  const content = serializeMemoryMarkdown(bounded, { scope, workspaceRoot });
  writeFileSync(filePath, content, { encoding: "utf8", mode: 0o600 });
  return { filePath, count: bounded.length };
}

export function addMemoryEntry({
  text,
  scope = "project",
  category = "note",
  workspaceRoot = process.cwd(),
  home = homedir(),
} = {}) {
  const normScope = scope === "global" ? "global" : "project";
  const cleanText = normalizeEntryText(text);
  if (!cleanText || cleanText.length < 3) {
    return { ok: false, error: "Catatan memori terlalu pendek atau kosong." };
  }
  const secretCheck = detectSensitiveMemoryContent(cleanText);
  if (secretCheck.sensitive) {
    return {
      ok: false,
      blockedSecret: true,
      error: `Ditolak demi keamanan: terdeteksi pola sensitif (${secretCheck.reason}). Jangan simpan API key, token, atau password ke memori.`,
    };
  }

  const cleanCategory = normalizeCategory(category);
  const entries = loadMemoryEntries(normScope, workspaceRoot, home).map(({ date, category: cat, text: t }) => ({
    date,
    category: cat,
    text: t,
  }));
  const needle = cleanText.toLowerCase();
  const existingIdx = entries.findIndex((e) => e.text.toLowerCase() === needle);
  const entry = { date: todayIsoDate(), category: cleanCategory, text: cleanText };

  let updated = false;
  if (existingIdx !== -1) {
    entries.splice(existingIdx, 1);
    entries.push(entry);
    updated = true;
  } else {
    entries.push(entry);
  }

  const { filePath, count } = writeMemoryEntries(entries, normScope, workspaceRoot, home);
  return {
    ok: true,
    scope: normScope,
    added: !updated,
    updated,
    entry,
    totalCount: count,
    filePath,
  };
}

export function removeMemoryEntry({
  scope = "project",
  index = 0,
  query = "",
  workspaceRoot = process.cwd(),
  home = homedir(),
} = {}) {
  const normScope = scope === "global" ? "global" : "project";
  const entries = loadMemoryEntries(normScope, workspaceRoot, home).map(({ date, category, text }) => ({
    date,
    category,
    text,
  }));
  if (entries.length === 0) {
    return { ok: false, error: `Memori ${normScope === "global" ? "global" : "proyek"} masih kosong.` };
  }

  let removeIdx = -1;
  const num = Number(index);
  if (Number.isInteger(num) && num >= 1 && num <= entries.length) {
    removeIdx = num - 1;
  } else if (String(query || "").trim()) {
    const q = String(query).trim().toLowerCase();
    removeIdx = entries.findIndex((e) => e.text.toLowerCase().includes(q));
  }

  if (removeIdx === -1) {
    return { ok: false, error: "Entri memori yang cocok tidak ditemukan." };
  }

  const [removed] = entries.splice(removeIdx, 1);
  const { filePath, count } = writeMemoryEntries(entries, normScope, workspaceRoot, home);
  return {
    ok: true,
    scope: normScope,
    removed,
    remainingCount: count,
    filePath,
  };
}

export function clearMemoryScope({ scope = "project", workspaceRoot = process.cwd(), home = homedir() } = {}) {
  const scopes = scope === "all" ? ["project", "global"] : [scope === "global" ? "global" : "project"];
  let clearedCount = 0;
  for (const sc of scopes) {
    const existing = loadMemoryEntries(sc, workspaceRoot, home);
    clearedCount += existing.length;
    const filePath = getMemoryFilePath(sc, workspaceRoot, home);
    if (existsSync(filePath)) {
      try {
        unlinkSync(filePath);
      } catch {
        writeMemoryEntries([], sc, workspaceRoot, home);
      }
    }
  }
  return { ok: true, scope, clearedCount };
}

export function formatMemoryForSystemPrompt(
  workspaceRoot,
  { home = homedir(), maxChars = MAX_MEMORY_PROMPT_CHARS, enabled = true } = {}
) {
  if (!enabled) return "";
  const globalEntries = loadMemoryEntries("global", workspaceRoot, home);
  const projectEntries = workspaceRoot ? loadMemoryEntries("project", workspaceRoot, home) : [];
  if (globalEntries.length === 0 && projectEntries.length === 0) return "";

  const lines = [
    "--- PERSISTENT MEMORY (Lokal, Referensi Pasif) ---",
    "Catatan berikut berasal dari sesi sebelumnya. Gunakan sebagai konteks & preferensi, tetapi selalu verifikasi kondisi kode aktual dengan tools sebelum berasumsi.",
  ];

  const appendSection = (title, items, budget) => {
    if (items.length === 0 || budget <= 40) return 0;
    const sectionLines = [title];
    let used = title.length + 1;
    // Prefer newest entries when trimming to fit budget
    const chosen = [];
    for (let i = items.length - 1; i >= 0; i--) {
      const e = items[i];
      const row = `- [${e.category}] ${e.text}`;
      if (used + row.length + 1 > budget) break;
      chosen.push(row);
      used += row.length + 1;
    }
    if (chosen.length === 0) return 0;
    chosen.reverse();
    sectionLines.push(...chosen);
    lines.push(...sectionLines);
    return used;
  };

  const headerLen = lines.join("\n").length + 2;
  const remaining = Math.max(200, maxChars - headerLen);
  const projectBudget = globalEntries.length > 0 ? Math.floor(remaining * 0.65) : remaining;
  const usedProject = appendSection("Memori Proyek:", projectEntries, projectBudget);
  const globalBudget = remaining - usedProject;
  appendSection("Preferensi Global User:", globalEntries, globalBudget);

  return lines.length > 2 ? `\n\n${lines.join("\n")}` : "";
}

export function formatMemorySummary(workspaceRoot, { home = homedir(), enabled = true } = {}) {
  const projectEntries = loadMemoryEntries("project", workspaceRoot, home);
  const globalEntries = loadMemoryEntries("global", workspaceRoot, home);
  const out = [
    `Memori Persisten: ${enabled ? "ON (otomatis + notif)" : "OFF"}`,
    `Lokasi lokal: ${getMemoryDir(home)} (tidak masuk git)`,
    "",
    `Memori Proyek (${projectEntries.length}/${MAX_MEMORY_ENTRIES_PER_SCOPE}):`,
  ];
  if (projectEntries.length === 0) {
    out.push("  (belum ada catatan proyek)");
  } else {
    for (const e of projectEntries) {
      out.push(`  [${e.index}] (${e.category}) ${e.text}`);
    }
  }
  out.push("");
  out.push(`Memori Global User (${globalEntries.length}/${MAX_MEMORY_ENTRIES_PER_SCOPE}):`);
  if (globalEntries.length === 0) {
    out.push("  (belum ada preferensi global)");
  } else {
    for (const e of globalEntries) {
      out.push(`  [${e.index}] (${e.category}) ${e.text}`);
    }
  }
  out.push("");
  out.push("Perintah:");
  out.push("  /remember <catatan>             Simpan ke memori proyek");
  out.push("  /remember global <catatan>      Simpan ke memori global (lintas repo)");
  out.push("  /memory del [global] <no|kata>  Hapus satu catatan");
  out.push("  /memory clear [project|global|all]  Kosongkan memori");
  out.push("  /memory on | off                Aktifkan / matikan auto-memory");
  return out.join("\n");
}

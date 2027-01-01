import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { VERSION } from "./config.js";

const DEFAULT_MCP_TIMEOUT_MS = 20000;

export function sanitizeMcpSegment(raw) {
  return String(raw || "tool")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_]+/g, "_")
    .replace(/^_+|_+$/g, "") || "tool";
}

export function formatMcpToolName(serverName, toolName) {
  return `mcp__${sanitizeMcpSegment(serverName)}__${sanitizeMcpSegment(toolName)}`;
}

function readJsonFileSafe(filePath) {
  if (!filePath || !existsSync(filePath)) return null;
  try {
    const parsed = JSON.parse(readFileSync(filePath, "utf8"));
    return parsed && typeof parsed === "object" ? parsed : null;
  } catch {
    return null;
  }
}

function extractServersMap(obj) {
  if (!obj || typeof obj !== "object") return {};
  const map = obj.mcpServers && typeof obj.mcpServers === "object" ? obj.mcpServers : obj.servers;
  if (!map || typeof map !== "object" || Array.isArray(map)) return {};
  return map;
}

function getTrustedMcpPath(home = homedir()) {
  return join(home, ".agentik-code", "trusted-mcp.json");
}

function readTrustedMcpStore(home = homedir()) {
  const filePath = getTrustedMcpPath(home);
  if (!existsSync(filePath)) return {};
  try {
    const parsed = JSON.parse(readFileSync(filePath, "utf8"));
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function normalizeWorkspaceKey(workspaceRoot) {
  const resolved = resolve(workspaceRoot || process.cwd());
  return process.platform === "win32" ? resolved.toLowerCase() : resolved;
}

function getWorkspaceMcpCandidatePaths(workspaceRoot) {
  if (!workspaceRoot) return [];
  return [join(workspaceRoot, ".mcp.json"), join(workspaceRoot, ".agentik", "mcp.json")];
}

export function getProjectMcpHash(workspaceRoot) {
  const paths = getWorkspaceMcpCandidatePaths(workspaceRoot);
  const parts = [];
  for (const p of paths) {
    if (!existsSync(p)) continue;
    try {
      const raw = readFileSync(p, "utf8");
      const parsed = JSON.parse(raw);
      const servers = extractServersMap(parsed);
      if (Object.keys(servers).length === 0) continue;
      parts.push(`${p}\0${raw}`);
    } catch {
      // ignore invalid json
    }
  }
  if (parts.length === 0) return "";
  return createHash("sha256").update(parts.join("\n---\n")).digest("hex");
}

export function isProjectMcpTrusted(workspaceRoot, home = homedir()) {
  const hash = getProjectMcpHash(workspaceRoot);
  if (!hash) return true;
  const store = readTrustedMcpStore(home);
  return store[normalizeWorkspaceKey(workspaceRoot)] === hash;
}

export function trustProjectMcp(workspaceRoot, home = homedir()) {
  const hash = getProjectMcpHash(workspaceRoot);
  if (!hash) return false;
  const filePath = getTrustedMcpPath(home);
  mkdirSync(join(home, ".agentik-code"), { recursive: true });
  const store = readTrustedMcpStore(home);
  store[normalizeWorkspaceKey(workspaceRoot)] = hash;
  writeFileSync(filePath, JSON.stringify(store, null, 2) + "\n", {
    encoding: "utf8",
    mode: 0o600,
  });
  return true;
}

export function loadMcpServerConfigs(workspaceRoot, opts = {}) {
  const home = opts.home || homedir();
  const requireProjectTrust = Boolean(opts.requireProjectTrust);
  const projectTrusted = !requireProjectTrust || isProjectMcpTrusted(workspaceRoot, home);
  const sources = [];
  const untrustedSources = [];
  const blockedServers = [];
  const merged = {};

  const candidates = [
    { path: join(home, ".agentik-code", "config.json"), label: "global config", isProject: false },
    { path: join(home, ".agentik-code", "mcp.json"), label: "global mcp.json", isProject: false },
  ];
  if (workspaceRoot) {
    candidates.push(
      { path: join(workspaceRoot, ".mcp.json"), label: ".mcp.json", isProject: true },
      { path: join(workspaceRoot, ".agentik", "mcp.json"), label: ".agentik/mcp.json", isProject: true }
    );
  }

  for (const item of candidates) {
    const parsed = readJsonFileSafe(item.path);
    if (!parsed) continue;
    const servers = extractServersMap(parsed);
    const keys = Object.keys(servers);
    if (keys.length === 0) continue;
    if (item.isProject && !projectTrusted) {
      untrustedSources.push(item.path);
      for (const name of keys) {
        if (!blockedServers.includes(name)) blockedServers.push(name);
      }
      continue;
    }
    sources.push(item.path);
    for (const [name, cfg] of Object.entries(servers)) {
      if (!cfg || typeof cfg !== "object") continue;
      merged[name] = { ...cfg };
    }
  }

  if (opts.extraServers && typeof opts.extraServers === "object" && !Array.isArray(opts.extraServers)) {
    for (const [name, cfg] of Object.entries(opts.extraServers)) {
      if (!cfg || typeof cfg !== "object") continue;
      merged[name] = { ...cfg };
    }
  }

  const normalized = {};
  for (const [name, cfg] of Object.entries(merged)) {
    if (cfg.disabled === true) continue;
    const command = String(cfg.command || "").trim();
    if (!command) continue;
    normalized[name] = {
      name,
      command,
      args: Array.isArray(cfg.args) ? cfg.args.map((a) => String(a)) : [],
      env: cfg.env && typeof cfg.env === "object" ? cfg.env : {},
      cwd: cfg.cwd ? String(cfg.cwd) : workspaceRoot || process.cwd(),
      timeoutMs: Math.min(Math.max(Number(cfg.timeoutMs) || DEFAULT_MCP_TIMEOUT_MS, 1000), 120000),
      readOnly: Boolean(cfg.readOnly),
    };
  }

  return { servers: normalized, sources, untrustedSources, blockedServers };
}

export function formatMcpResult(result) {
  if (result == null) return "(hasil MCP kosong)";
  if (typeof result === "string") return result;
  const content = Array.isArray(result.content) ? result.content : null;
  if (content) {
    const parts = [];
    for (const item of content) {
      if (!item || typeof item !== "object") continue;
      if (item.type === "text" && typeof item.text === "string") {
        parts.push(item.text);
      } else if (item.type === "resource" && item.resource) {
        const uri = item.resource.uri || "resource";
        const body = item.resource.text || item.resource.blob || "";
        parts.push(`[${uri}]\n${body}`.trim());
      } else if (item.type === "image") {
        parts.push(`[image: ${item.mimeType || "image/png"}]`);
      } else {
        parts.push(JSON.stringify(item));
      }
    }
    const text = parts.join("\n\n").trim() || "(hasil MCP kosong)";
    return result.isError ? `[MCP Error] ${text}` : text;
  }
  return JSON.stringify(result, null, 2);
}

function quoteWindowsCmdArg(arg) {
  const s = String(arg ?? "");
  if (!s) return '""';
  if (!/[\s"&|<>^()!%]/.test(s)) return s;
  return `"${s.replace(/"/g, '""')}"`;
}

function findWindowsCommandInPath(command, env = process.env) {
  const pathStr = env.PATH || env.Path || "";
  if (!pathStr) return null;
  const pathExt = String(env.PATHEXT || ".COM;.EXE;.BAT;.CMD")
    .split(";")
    .map((e) => e.trim())
    .filter(Boolean);
  const hasExt = /\.[a-z0-9]+$/i.test(command);
  const dirs = pathStr
    .split(";")
    .map((d) => d.trim().replace(/^"|"$/g, ""))
    .filter(Boolean);
  for (const dir of dirs) {
    if (hasExt) {
      const candidate = join(dir, command);
      if (existsSync(candidate)) return candidate;
    } else {
      for (const ext of pathExt) {
        const candidate = join(dir, `${command}${ext}`);
        if (existsSync(candidate)) return candidate;
      }
    }
  }
  return null;
}

export function resolveMcpSpawnSpec(command, args = [], opts = {}) {
  const platform = opts.platform || process.platform;
  const env = opts.env || process.env;
  const cleanArgs = Array.isArray(args) ? args.map((a) => String(a)) : [];
  if (platform !== "win32") {
    return { command, args: cleanArgs, windowsVerbatimArguments: false };
  }

  let resolved = command;
  if (!/[\\/]/.test(command) && !/\.exe$/i.test(command)) {
    const found = findWindowsCommandInPath(command, env);
    if (found) resolved = found;
  }

  if (/\.(cmd|bat)$/i.test(resolved)) {
    const comspec = env.ComSpec || env.COMSPEC || "cmd.exe";
    const cmdLine = `"${[quoteWindowsCmdArg(resolved), ...cleanArgs.map(quoteWindowsCmdArg)].join(" ")}"`;
    return {
      command: comspec,
      args: ["/d", "/s", "/c", cmdLine],
      windowsVerbatimArguments: true,
    };
  }

  return { command: resolved, args: cleanArgs, windowsVerbatimArguments: false };
}

function killProcessTree(child) {
  if (!child || child.killed || child.exitCode !== null) return;
  try {
    if (process.platform === "win32" && child.pid) {
      execFileSync("taskkill", ["/PID", String(child.pid), "/T", "/F"], {
        stdio: "ignore",
        windowsHide: true,
      });
    } else if (child.pid) {
      try {
        process.kill(-child.pid, "SIGTERM");
      } catch {
        child.kill("SIGTERM");
      }
    } else {
      child.kill("SIGTERM");
    }
  } catch {
    try {
      child.kill();
    } catch {
      // ignore cleanup error
    }
  }
}

export function createMcpServerClient(serverConfig) {
  let child = null;
  let nextId = 1;
  let buffer = "";
  let closed = false;
  const pending = new Map();
  const stderrChunks = [];

  function rejectAllPending(err) {
    for (const entry of pending.values()) {
      clearTimeout(entry.timer);
      if (entry.signal && entry.onAbort) {
        entry.signal.removeEventListener("abort", entry.onAbort);
      }
      entry.reject(err);
    }
    pending.clear();
  }

  function handleLine(line) {
    const trimmed = line.trim();
    if (!trimmed) return;
    let msg;
    try {
      msg = JSON.parse(trimmed);
    } catch {
      return;
    }
    if (!msg || typeof msg !== "object") return;
    if (msg.id !== undefined && pending.has(msg.id)) {
      const entry = pending.get(msg.id);
      pending.delete(msg.id);
      clearTimeout(entry.timer);
      if (entry.signal && entry.onAbort) {
        entry.signal.removeEventListener("abort", entry.onAbort);
      }
      if (msg.error) {
        const errMsg = msg.error?.message || JSON.stringify(msg.error);
        entry.reject(new Error(`MCP error (${serverConfig.name}): ${errMsg}`));
      } else {
        entry.resolve(msg.result);
      }
    }
  }

  function sendMessage(payload) {
    if (
      !child ||
      child.killed ||
      child.exitCode !== null ||
      !child.stdin ||
      child.stdin.destroyed ||
      child.stdin.writableEnded ||
      !child.stdin.writable
    ) {
      throw new Error(`Koneksi stdin MCP '${serverConfig.name}' tidak aktif.`);
    }
    child.stdin.write(JSON.stringify(payload) + "\n");
  }

  function request(method, params = {}, opts = {}) {
    if (closed || !child) {
      return Promise.reject(new Error(`MCP server '${serverConfig.name}' tidak berjalan.`));
    }
    const id = nextId++;
    const timeoutMs = opts.timeoutMs || serverConfig.timeoutMs || DEFAULT_MCP_TIMEOUT_MS;
    const signal = opts.signal;

    return new Promise((resolve, reject) => {
      if (signal?.aborted) {
        const abortErr = new Error("Permintaan dibatalkan oleh user.");
        abortErr.name = "AbortError";
        reject(abortErr);
        return;
      }
      const timer = setTimeout(() => {
        pending.delete(id);
        if (signal && onAbort) signal.removeEventListener("abort", onAbort);
        reject(new Error(`MCP '${serverConfig.name}' timeout (${timeoutMs} ms) pada ${method}.`));
      }, timeoutMs);

      const onAbort = () => {
        pending.delete(id);
        clearTimeout(timer);
        const abortErr = new Error("Permintaan dibatalkan oleh user.");
        abortErr.name = "AbortError";
        reject(abortErr);
      };
      if (signal) signal.addEventListener("abort", onAbort, { once: true });

      pending.set(id, { resolve, reject, timer, signal, onAbort });
      try {
        sendMessage({ jsonrpc: "2.0", id, method, params });
      } catch (err) {
        pending.delete(id);
        clearTimeout(timer);
        if (signal) signal.removeEventListener("abort", onAbort);
        reject(err);
      }
    });
  }

  async function connect() {
    closed = false;
    const env = { ...process.env, ...serverConfig.env };
    const spawnSpec = resolveMcpSpawnSpec(serverConfig.command, serverConfig.args, { env });
    const proc = spawn(spawnSpec.command, spawnSpec.args, {
      cwd: serverConfig.cwd,
      env,
      detached: process.platform !== "win32",
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
      windowsVerbatimArguments: spawnSpec.windowsVerbatimArguments || undefined,
    });
    child = proc;

    proc.stdin?.on("error", (err) => {
      if (child === proc) {
        rejectAllPending(
          new Error(`Koneksi stdin MCP '${serverConfig.name}' terputus: ${err?.message || err}`)
        );
      }
    });

    proc.stdout.setEncoding("utf8");
    proc.stdout.on("data", (chunk) => {
      buffer += chunk;
      let idx;
      while ((idx = buffer.indexOf("\n")) !== -1) {
        const line = buffer.slice(0, idx);
        buffer = buffer.slice(idx + 1);
        handleLine(line);
      }
    });
    proc.stdout.on("end", () => {
      if (buffer.trim()) {
        handleLine(buffer);
        buffer = "";
      }
    });

    proc.stderr.setEncoding("utf8");
    proc.stderr.on("data", (chunk) => {
      stderrChunks.push(chunk);
      if (stderrChunks.length > 20) stderrChunks.shift();
    });

    proc.on("error", (err) => {
      if (child === proc) child = null;
      rejectAllPending(new Error(`Gagal menjalankan MCP '${serverConfig.name}': ${err.message}`));
    });

    proc.on("exit", (code) => {
      if (child === proc) child = null;
      const tail = stderrChunks.join("").trim().slice(-300);
      rejectAllPending(
        new Error(
          `MCP server '${serverConfig.name}' berhenti (exit ${code ?? "unknown"})${tail ? `: ${tail}` : ""}.`
        )
      );
    });

    await request("initialize", {
      protocolVersion: "2024-11-05",
      capabilities: {},
      clientInfo: { name: "agentik-code", version: VERSION },
    });
    try {
      sendMessage({ jsonrpc: "2.0", method: "notifications/initialized" });
    } catch {
      // ignore notification write errors
    }

    const listed = await request("tools/list", {});
    const rawTools = Array.isArray(listed?.tools) ? listed.tools : [];
    return rawTools;
  }

  async function callTool(rawToolName, args = {}, opts = {}) {
    const res = await request(
      "tools/call",
      { name: rawToolName, arguments: args && typeof args === "object" ? args : {} },
      opts
    );
    return formatMcpResult(res);
  }

  async function close() {
    if (closed) return;
    closed = true;
    rejectAllPending(new Error(`MCP server '${serverConfig.name}' ditutup.`));
    if (child) {
      const target = child;
      child = null;
      try {
        target.stdin?.end();
      } catch {
        // ignore
      }
      killProcessTree(target);
    }
  }

  return { name: serverConfig.name, connect, callTool, close };
}

export function createMcpManager({ workspaceRoot, home, extraServers, requireProjectTrust = true } = {}) {
  const clients = new Map();
  const toolRegistry = new Map();
  const statusList = [];
  let configSources = [];
  let untrustedSources = [];
  let blockedServers = [];

  async function closeAll() {
    for (const client of clients.values()) {
      await client.close();
    }
    clients.clear();
    toolRegistry.clear();
    statusList.length = 0;
  }

  async function connectAll() {
    await closeAll();
    const loaded = loadMcpServerConfigs(workspaceRoot, { home, extraServers, requireProjectTrust });
    configSources = loaded.sources;
    untrustedSources = loaded.untrustedSources || [];
    blockedServers = loaded.blockedServers || [];
    const entries = Object.values(loaded.servers);
    for (const serverCfg of entries) {
      const client = createMcpServerClient(serverCfg);
      try {
        const rawTools = await client.connect();
        clients.set(serverCfg.name, client);
        let registeredCount = 0;
        for (const t of rawTools) {
          if (!t || !t.name) continue;
          const fullName = formatMcpToolName(serverCfg.name, t.name);
          const readOnly = Boolean(serverCfg.readOnly || t.annotations?.readOnlyHint === true);
          const parameters =
            t.inputSchema && typeof t.inputSchema === "object"
              ? t.inputSchema
              : { type: "object", properties: {} };
          toolRegistry.set(fullName, {
            fullName,
            serverName: serverCfg.name,
            rawName: t.name,
            readOnly,
            schema: {
              type: "function",
              function: {
                name: fullName,
                description: `[MCP:${serverCfg.name}] ${t.description || t.name}`,
                parameters,
              },
            },
          });
          registeredCount++;
        }
        statusList.push({
          name: serverCfg.name,
          ok: true,
          toolCount: registeredCount,
          error: null,
        });
      } catch (err) {
        await client.close();
        statusList.push({
          name: serverCfg.name,
          ok: false,
          toolCount: 0,
          error: err?.message || String(err),
        });
      }
    }
    return getStatus();
  }

  function getToolSchemas() {
    return Array.from(toolRegistry.values()).map((entry) => entry.schema);
  }

  function hasTool(toolName) {
    return toolRegistry.has(toolName);
  }

  function isReadOnlyTool(toolName) {
    const entry = toolRegistry.get(toolName);
    return Boolean(entry?.readOnly);
  }

  async function callTool(toolName, args = {}, opts = {}) {
    const entry = toolRegistry.get(toolName);
    if (!entry) throw new Error(`MCP tool tidak ditemukan: ${toolName}`);
    const client = clients.get(entry.serverName);
    if (!client) throw new Error(`MCP server '${entry.serverName}' tidak terhubung.`);
    return client.callTool(entry.rawName, args, opts);
  }

  function getStatus() {
    return {
      sources: [...configSources],
      untrustedSources: [...untrustedSources],
      blockedServers: [...blockedServers],
      servers: statusList.map((s) => ({ ...s })),
      tools: Array.from(toolRegistry.values()).map((t) => ({
        name: t.fullName,
        server: t.serverName,
        rawName: t.rawName,
        readOnly: t.readOnly,
      })),
    };
  }

  return {
    connectAll,
    closeAll,
    getToolSchemas,
    hasTool,
    isReadOnlyTool,
    callTool,
    getStatus,
  };
}

export function formatMcpStatusSummary(status) {
  const servers = Array.isArray(status?.servers) ? status.servers : [];
  const tools = Array.isArray(status?.tools) ? status.tools : [];
  const untrusted = Array.isArray(status?.untrustedSources) ? status.untrustedSources : [];
  const blocked = Array.isArray(status?.blockedServers) ? status.blockedServers : [];
  const lines = [];
  if (servers.length === 0 && untrusted.length === 0) {
    return "Belum ada MCP server terkonfigurasi. Tambahkan `mcpServers` di `.mcp.json` atau `~/.agentik-code/mcp.json` lalu jalankan `/mcp reload`.";
  }
  if (servers.length > 0) {
    lines.push(`MCP Servers (${servers.length}) · ${tools.length} tool aktif:`);
    for (const s of servers) {
      if (s.ok) {
        lines.push(`- ${s.name}: terhubung (${s.toolCount} tool)`);
      } else {
        lines.push(`- ${s.name}: gagal (${s.error})`);
      }
    }
    if (tools.length > 0) {
      lines.push(`Tools: ${tools.map((t) => t.name).join(", ")}`);
    }
  }
  if (untrusted.length > 0) {
    const names = blocked.length ? ` (${blocked.join(", ")})` : "";
    lines.push(
      `⚠ MCP proyek belum dipercaya${names}: diblokir demi keamanan. Jalankan \`/mcp trust\` untuk menyetujui & menghubungkan.`
    );
  }
  return lines.join("\n");
}

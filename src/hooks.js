import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { matchGlob, runCommandTool } from "./tools.js";

const HOOKS_FILENAME = ".agentik-hooks.json";

function getTrustedHooksPath(home = homedir()) {
  return join(home, ".agentik-code", "trusted-hooks.json");
}

function readTrustedHooksStore(home = homedir()) {
  const filePath = getTrustedHooksPath(home);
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

export function getProjectHooksHash(workspaceRoot) {
  if (!workspaceRoot) return "";
  const filePath = join(workspaceRoot, HOOKS_FILENAME);
  if (!existsSync(filePath)) return "";
  try {
    const raw = readFileSync(filePath, "utf8");
    return createHash("sha256").update(raw).digest("hex");
  } catch {
    return "";
  }
}

export function isProjectHooksTrusted(workspaceRoot, home = homedir()) {
  const hash = getProjectHooksHash(workspaceRoot);
  if (!hash) return true;
  const store = readTrustedHooksStore(home);
  return store[normalizeWorkspaceKey(workspaceRoot)] === hash;
}

export function trustProjectHooks(workspaceRoot, home = homedir()) {
  const hash = getProjectHooksHash(workspaceRoot);
  if (!hash) return false;
  const filePath = getTrustedHooksPath(home);
  mkdirSync(join(home, ".agentik-code"), { recursive: true });
  const store = readTrustedHooksStore(home);
  store[normalizeWorkspaceKey(workspaceRoot)] = hash;
  writeFileSync(filePath, JSON.stringify(store, null, 2) + "\n", {
    encoding: "utf8",
    mode: 0o600,
  });
  return true;
}

export function loadProjectHooks(workspaceRoot) {
  if (!workspaceRoot) return null;
  const filePath = join(workspaceRoot, HOOKS_FILENAME);
  if (!existsSync(filePath)) return null;
  try {
    const parsed = JSON.parse(readFileSync(filePath, "utf8"));
    return parsed && typeof parsed === "object" ? parsed : null;
  } catch {
    return null;
  }
}

function resolveHookEntries(hookConfig) {
  if (!hookConfig) return [];
  if (typeof hookConfig === "string") {
    return [{ glob: "*", command: hookConfig }];
  }
  if (Array.isArray(hookConfig)) {
    return hookConfig
      .filter((item) => item && typeof item.command === "string" && item.command.trim())
      .map((item) => ({ glob: item.glob || "*", command: item.command.trim() }));
  }
  if (typeof hookConfig === "object") {
    return Object.entries(hookConfig)
      .filter(([, cmd]) => typeof cmd === "string" && cmd.trim())
      .map(([glob, cmd]) => ({ glob, command: cmd.trim() }));
  }
  return [];
}

export function quoteHookFileArg(filePath, platform = process.platform) {
  const cleaned = String(filePath || "").replace(/[\r\n\0]/g, "");
  if (platform === "win32") {
    const escaped = cleaned.replace(/"/g, '""').replace(/%/g, "%%");
    return `"${escaped}"`;
  }
  return `'${cleaned.replace(/'/g, "'\\''")}'`;
}

export function getMatchingPostEditCommands(workspaceRoot, relPath, hooksOverride = null) {
  const hooks = hooksOverride || loadProjectHooks(workspaceRoot);
  if (!hooks || !hooks.post_edit || !relPath) return [];
  const entries = resolveHookEntries(hooks.post_edit);
  const normalizedPath = String(relPath).replace(/\\/g, "/");
  const quotedPath = quoteHookFileArg(normalizedPath);
  return entries
    .filter((entry) => matchGlob(normalizedPath, entry.glob))
    .map((entry) => entry.command.replace(/(["']?)\{file\}\1/g, () => quotedPath));
}

/**
 * Runs matching post_edit hooks from `.agentik-hooks.json` (or `config.hooks`).
 * Supports `{file}` placeholder in hook commands.
 */
export async function runPostEditHooks(workspaceRoot, relPath, options = {}) {
  const hooks = options.hooks || loadProjectHooks(workspaceRoot);
  if (!hooks || !hooks.post_edit || !relPath) return [];

  const commands = getMatchingPostEditCommands(workspaceRoot, relPath, hooks);
  if (commands.length === 0) return [];

  const results = [];
  const timeoutMs = Number(hooks.timeout_ms) > 0 ? Number(hooks.timeout_ms) : 15000;

  for (const cmd of commands) {
    try {
      const output = await runCommandTool(
        workspaceRoot,
        { command: cmd, timeout_ms: timeoutMs },
        { signal: options.signal }
      );
      const exitMatch = /^Exit code:\s*(\d+)/.exec(output);
      const exitCode = exitMatch ? Number(exitMatch[1]) : 0;
      results.push({ command: cmd, ok: exitCode === 0, exitCode, output });
    } catch (err) {
      if (err?.name === "AbortError") throw err;
      results.push({ command: cmd, ok: false, exitCode: 1, output: err.message });
    }
  }

  return results;
}

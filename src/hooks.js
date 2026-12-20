import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { matchGlob, runCommandTool } from "./tools.js";

const HOOKS_FILENAME = ".agentik-hooks.json";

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

/**
 * Runs matching post_edit hooks from `.agentik-hooks.json` (or `config.hooks`).
 * Supports `{file}` placeholder in hook commands.
 */
export async function runPostEditHooks(workspaceRoot, relPath, options = {}) {
  const hooks = options.hooks || loadProjectHooks(workspaceRoot);
  if (!hooks || !hooks.post_edit || !relPath) return [];

  const entries = resolveHookEntries(hooks.post_edit);
  const normalizedPath = String(relPath).replace(/\\/g, "/");
  const matched = entries.filter((entry) => matchGlob(normalizedPath, entry.glob));
  if (matched.length === 0) return [];

  const results = [];
  const timeoutMs = Number(hooks.timeout_ms) > 0 ? Number(hooks.timeout_ms) : 15000;

  for (const entry of matched) {
    const cmd = entry.command.replace(/\{file\}/g, normalizedPath);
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

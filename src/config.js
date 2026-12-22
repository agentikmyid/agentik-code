import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const PKG_VERSION = JSON.parse(
  readFileSync(new URL("../package.json", import.meta.url), "utf8")
).version;

export const VERSION = String(PKG_VERSION || "0.0.0");

export const ENDPOINTS = Object.freeze({
  website: "https://agentik.my.id",
  modelsPage: "https://agentik.my.id/models",
  dashboard: "https://agentik.my.id/dashboard",
  statusPage: "https://agentik.my.id/status",
  openaiBaseUrl: "https://api.agentik.my.id/v1",
});

export const VERIFIED_MODELS = Object.freeze([
  { id: "gemini-4-hydrogen", alias: "fast", label: "Gemini 4 Hydrogen", context: "1M", role: "Default hemat, loop coding cepat" },
  { id: "gemini-4-hydrogen-thinking", alias: "think", label: "Gemini 4 Hydrogen (Thinking)", context: "1M", role: "Debugging menengah & code review" },
  { id: "gemini-4-neon", alias: "neon", label: "Gemini 4 Neon", context: "1M", role: "Refactoring multi-file & arsitektur" },
  { id: "gemini-4-neon-thinking", alias: "deep", label: "Gemini 4 Neon (Thinking)", context: "1M", role: "Bug rumit & desain sistem kritis" },
  { id: "deepseek-v4.1-flash", alias: "deepseek", label: "DeepSeek V4.1 Flash", context: "1M", role: "Coding cepat, algoritma & backend" },
  { id: "glm-5.3-flash", alias: "glm-flash", label: "GLM 5.3 Flash", context: "1M", role: "Tugas ringan berkecepatan tinggi" },
  { id: "glm-5.3-flashx", alias: "glm-flashx", label: "GLM 5.3 FlashX", context: "1M", role: "Workflow agent cepat" },
  { id: "glm-5.3", alias: "glm", label: "GLM 5.3 (Flagship)", context: "1M", role: "Penalaran mendalam & strategis" },
]);

export const DEFAULT_MODEL = "gemini-4-hydrogen";
export const DEFAULT_MAX_STEPS = 50;

export function resolveModelAlias(input) {
  if (!input) return DEFAULT_MODEL;
  const cleaned = String(input).trim().toLowerCase();
  const byAlias = VERIFIED_MODELS.find((m) => m.alias === cleaned || m.id === cleaned);
  if (byAlias) return byAlias.id;
  if (cleaned === "pro") return "gemini-4-neon";
  return String(input).trim();
}

export function getConfigPath(home = homedir()) {
  return join(home, ".agentik-code", "config.json");
}

export function loadSavedConfig(home = homedir()) {
  const filePath = getConfigPath(home);
  if (!existsSync(filePath)) return {};
  try {
    const parsed = JSON.parse(readFileSync(filePath, "utf8"));
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

export function saveConfig(patch, home = homedir()) {
  const filePath = getConfigPath(home);
  const dir = join(home, ".agentik-code");
  mkdirSync(dir, { recursive: true });
  const merged = { ...loadSavedConfig(home), ...patch };
  writeFileSync(filePath, JSON.stringify(merged, null, 2) + "\n", {
    encoding: "utf8",
    mode: 0o600,
  });
  return { filePath, config: merged };
}

export function resolveRuntimeConfig(flags = {}, env = process.env, home = homedir()) {
  const saved = loadSavedConfig(home);
  const apiKey = flags.key || env.AGENTIK_API_KEY || env.OPENAI_API_KEY || saved.apiKey || "";
  const baseUrl = (flags["base-url"] || env.OPENAI_BASE_URL || saved.baseUrl || ENDPOINTS.openaiBaseUrl).replace(/\/+$/, "");
  const model = resolveModelAlias(flags.model || env.AGENTIK_MODEL || saved.model || DEFAULT_MODEL);
  const autoApprove = Boolean(flags.auto || flags.yes);
  const maxSteps =
    Number(flags["max-steps"]) > 0
      ? Number(flags["max-steps"])
      : Number(saved.maxSteps) > 0
        ? Number(saved.maxSteps)
        : DEFAULT_MAX_STEPS;
  const stream = flags["no-stream"] ? false : true;
  const showThinking = flags["no-thinking"] ? false : saved.showThinking !== false;
  const verbose = Boolean(flags.verbose || saved.verbose);
  const theme = String(flags.theme || env.AGENTIK_THEME || saved.theme || "obsidian-gold").trim() || "obsidian-gold";
  const icons = String(flags.icons || env.AGENTIK_ICONS || saved.icons || "unicode").trim().toLowerCase() || "unicode";
  const envAutoUpdate =
    env.AGENTIK_AUTO_UPDATE !== undefined
      ? !["0", "false", "off", "no"].includes(String(env.AGENTIK_AUTO_UPDATE).trim().toLowerCase())
      : undefined;
  const autoUpdate = flags["no-auto-update"]
    ? false
    : flags["auto-update"]
      ? true
      : envAutoUpdate !== undefined
        ? envAutoUpdate
        : saved.autoUpdate !== false;

  const mcpServers =
    saved.mcpServers && typeof saved.mcpServers === "object" && !Array.isArray(saved.mcpServers)
      ? saved.mcpServers
      : {};
  const modelPricing =
    saved.modelPricing && typeof saved.modelPricing === "object" && !Array.isArray(saved.modelPricing)
      ? saved.modelPricing
      : null;

  return {
    apiKey,
    baseUrl,
    model,
    autoApprove,
    maxSteps,
    stream,
    showThinking,
    verbose,
    theme,
    icons,
    autoUpdate,
    mcpServers,
    modelPricing,
  };
}

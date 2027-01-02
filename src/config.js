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
export const DEFAULT_MAX_STEPS = 100;

export const LOCAL_PROVIDER_PRESETS = Object.freeze({
  ollama: {
    id: "ollama",
    label: "Ollama",
    baseUrl: "http://127.0.0.1:11434/v1",
    apiKey: "ollama",
  },
  lmstudio: {
    id: "lmstudio",
    label: "LM Studio",
    baseUrl: "http://127.0.0.1:1234/v1",
    apiKey: "lm-studio",
  },
  llamacpp: {
    id: "llamacpp",
    label: "llama.cpp",
    baseUrl: "http://127.0.0.1:8080/v1",
    apiKey: "local",
  },
  vllm: {
    id: "vllm",
    label: "vLLM",
    baseUrl: "http://127.0.0.1:8000/v1",
    apiKey: "local",
  },
});

export function isLocalBaseUrl(url) {
  const raw = String(url || "").trim();
  if (!raw) return false;
  try {
    const parsed = new URL(raw);
    const host = parsed.hostname.toLowerCase();
    if (host === "localhost" || host === "127.0.0.1" || host === "::1" || host === "[::1]" || host === "0.0.0.0" || host.endsWith(".local")) {
      return true;
    }
    if (/^10\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host)) return true;
    if (/^192\.168\.\d{1,3}\.\d{1,3}$/.test(host)) return true;
    if (/^172\.(1[6-9]|2\d|3[0-1])\.\d{1,3}\.\d{1,3}$/.test(host)) return true;
    return false;
  } catch {
    return false;
  }
}

export function parseLocalCommandArgs(arg = "") {
  const trimmed = String(arg || "").trim();
  if (!trimmed || trimmed.toLowerCase() === "status") {
    return { action: "status" };
  }
  const parts = trimmed.split(/\s+/);
  const targetRaw = parts[0];
  const targetLower = targetRaw.toLowerCase();
  if (["off", "agentik", "cloud", "reset", "disable"].includes(targetLower)) {
    return { action: "off" };
  }

  const aliasMap = {
    ollama: "ollama",
    lmstudio: "lmstudio",
    "lm-studio": "lmstudio",
    llamacpp: "llamacpp",
    "llama.cpp": "llamacpp",
    "llama-cpp": "llamacpp",
    vllm: "vllm",
  };
  const presetKey = aliasMap[targetLower];
  const preset = presetKey ? LOCAL_PROVIDER_PRESETS[presetKey] : null;

  let baseUrl = "";
  let name = "Local AI";
  let defaultKey = "local";

  if (preset) {
    baseUrl = preset.baseUrl;
    name = preset.label;
    defaultKey = preset.apiKey;
  } else {
    const withProto = /^https?:\/\//i.test(targetRaw) ? targetRaw : `http://${targetRaw}`;
    try {
      const parsed = new URL(withProto);
      if (!parsed.hostname) return { action: "error", error: `URL lokal tidak valid: ${targetRaw}` };
      baseUrl = parsed.toString().replace(/\/+$/, "");
      name = `Local (${parsed.host})`;
    } catch {
      return {
        action: "error",
        error: `Preset/URL tidak valid: ${targetRaw}. Gunakan ollama, lmstudio, llamacpp, vllm, atau URL seperti http://127.0.0.1:11434/v1`,
      };
    }
  }

  const model = parts[1] ? String(parts[1]).trim() : "";
  let apiKey = defaultKey;
  if (parts[2] !== undefined) {
    const keyArg = String(parts[2]).trim();
    apiKey = ["none", "-", "empty", "null"].includes(keyArg.toLowerCase()) ? "" : keyArg;
  }

  return {
    action: "enable",
    preset: preset?.id || "custom",
    name,
    baseUrl,
    model,
    apiKey,
  };
}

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

export function isAgentikBaseUrl(rawUrl) {
  const value = String(rawUrl || "").trim();
  if (!value) return true;
  try {
    const host = new URL(value).hostname.toLowerCase();
    return host === "agentik.my.id" || host.endsWith(".agentik.my.id");
  } catch {
    return /agentik\.my\.id/i.test(value);
  }
}

export function resolveRuntimeConfig(flags = {}, env = process.env, home = homedir()) {
  const saved = loadSavedConfig(home);
  const savedLocal =
    saved.localProvider && typeof saved.localProvider === "object" && !Array.isArray(saved.localProvider)
      ? saved.localProvider
      : null;
  const explicitBaseUrl = flags["base-url"] || env.OPENAI_BASE_URL || "";
  const useSavedLocal = !explicitBaseUrl && Boolean(savedLocal?.enabled && savedLocal?.baseUrl);

  const baseUrl = (explicitBaseUrl || (useSavedLocal ? savedLocal.baseUrl : saved.baseUrl) || ENDPOINTS.openaiBaseUrl).replace(/\/+$/, "");
  const isLocal = useSavedLocal || isLocalBaseUrl(baseUrl);
  // Never forward a third-party OPENAI_API_KEY to the default Agentik gateway or saved local providers.
  // Only read env.OPENAI_API_KEY when the user explicitly configured a non-Agentik base URL.
  const allowOpenAiEnvKey = Boolean(explicitBaseUrl) && !isAgentikBaseUrl(baseUrl);

  const apiKey = useSavedLocal
    ? flags.key || (savedLocal.apiKey !== undefined ? savedLocal.apiKey : "local")
    : flags.key ||
      env.AGENTIK_API_KEY ||
      (allowOpenAiEnvKey ? env.OPENAI_API_KEY : "") ||
      saved.apiKey ||
      (isLocal ? "local" : "");

  const rawModel = flags.model || env.AGENTIK_MODEL || (useSavedLocal ? savedLocal.model : "") || saved.model || DEFAULT_MODEL;
  const model = isLocal && !VERIFIED_MODELS.some((m) => m.id === rawModel || m.alias === rawModel) ? String(rawModel).trim() : resolveModelAlias(rawModel);
  const autoApprove = Boolean(flags.auto || flags.yes);
  const parseMaxSteps = (val) => {
    if (val === undefined || val === null || val === "") return undefined;
    const raw = String(val).trim().toLowerCase();
    if (raw === "0" || raw === "unlimited" || raw === "none" || raw === "off" || raw === "inf" || raw === "infinity") {
      return 0;
    }
    const n = Number(val);
    return Number.isFinite(n) && n >= 0 ? Math.floor(n) : undefined;
  };
  const maxSteps =
    parseMaxSteps(flags["max-steps"]) ??
    parseMaxSteps(env.AGENTIK_MAX_STEPS) ??
    parseMaxSteps(saved.maxSteps) ??
    DEFAULT_MAX_STEPS;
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

  const parseTokenFlag = (raw) => {
    if (raw === undefined || raw === null || raw === "") return 0;
    const s = String(raw).trim().toLowerCase();
    const m = s.match(/^(\d+(?:[.,]\d+)?)\s*([km])?$/);
    if (!m) return 0;
    const n = Number(m[1].replace(",", "."));
    if (!Number.isFinite(n) || n <= 0) return 0;
    const mult = m[2] === "m" ? 1_000_000 : m[2] === "k" ? 1_000 : 1;
    const v = Math.round(n * mult);
    return v >= 16_000 && v <= 2_000_000 ? v : 0;
  };
  const rawCtxLimit = flags["context-limit"] ?? env.AGENTIK_CONTEXT_LIMIT ?? saved.autoCompactTokenLimit;
  const autoCompactTokenLimit = parseTokenFlag(rawCtxLimit);

  const rawThreshold = env.AGENTIK_COMPACT_THRESHOLD ?? saved.autoCompactThreshold;
  const parsedThreshold = Number(rawThreshold);
  const autoCompactThreshold =
    Number.isFinite(parsedThreshold) && parsedThreshold >= 0.5 && parsedThreshold <= 0.95
      ? parsedThreshold
      : 0.8;

  const autoCompact = saved.autoCompact !== false;

  const envAutoMemory =
    env.AGENTIK_AUTO_MEMORY !== undefined
      ? !["0", "false", "off", "no"].includes(String(env.AGENTIK_AUTO_MEMORY).trim().toLowerCase())
      : undefined;
  const autoMemory = flags["no-memory"]
    ? false
    : envAutoMemory !== undefined
      ? envAutoMemory
      : saved.autoMemory !== false;

  return {
    apiKey,
    baseUrl,
    model,
    isLocal,
    localProvider: savedLocal,
    autoApprove,
    maxSteps,
    stream,
    showThinking,
    verbose,
    theme,
    icons,
    autoUpdate,
    autoCompact,
    autoCompactTokenLimit,
    autoCompactThreshold,
    autoMemory,
    mcpServers,
  };
}

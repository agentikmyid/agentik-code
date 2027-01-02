import { execSync, spawn, spawnSync } from "node:child_process";
import { performance } from "node:perf_hooks";
import { createInterface } from "node:readline/promises";
import { buildSystemPrompt, runAgentTurn } from "./agent.js";
import { fetchAvailableModels, mergeLiveModelsWithCatalog } from "./client.js";
import { buildInitPrompt, parseInitArgs } from "./init.js";
import { createMcpManager, formatMcpStatusSummary, loadMcpServerConfigs, trustProjectMcp } from "./mcp.js";
import {
  addMemoryEntry,
  clearMemoryScope,
  formatMemorySummary,
  removeMemoryEntry,
} from "./memory.js";
import {
  DEFAULT_MODEL,
  ENDPOINTS,
  loadSavedConfig,
  LOCAL_PROVIDER_PRESETS,
  parseLocalCommandArgs,
  resolveModelAlias,
  resolveRuntimeConfig,
  saveConfig,
  VERIFIED_MODELS,
  VERSION,
} from "./config.js";
import {
  clearAllSessions,
  compactConversationWithLlm,
  createUndoManager,
  DEFAULT_AUTO_COMPACT_THRESHOLD,
  DEFAULT_AUTO_COMPACT_TOKEN_CAP,
  deleteSession,
  expandFileMentions,
  getAutoCompactTriggerTokens,
  getEffectiveAutoCompactCap,
  getLatestSession,
  getModelContextLimit,
  listSessions,
  loadImageAttachment,
  loadSession,
  parseContextSettingArg,
  recordRecentWorkspace,
  resolveResumedWorkspaceRoot,
  resolveWorkspaceTarget,
} from "./session.js";
import { runTuiApp } from "./tui/app.js";
import { createSpinner, renderBanner, style } from "./ui.js";
import {
  checkForUpdates,
  formatUpdateDetails,
  formatUpdateNotice,
  installLatestUpdateWithProgress,
  maybeAutoUpdateOnStartup,
} from "./update.js";

const KNOWN_CLI_COMMANDS = new Set(["login", "local", "doctor", "models", "update", "help", "version"]);

export function parseCliArgs(argv) {
  const positionals = [];
  const flags = {};

  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (token === "-p" || token === "--prompt") {
      flags.prompt = argv[++i] || "";
    } else if (token === "-m" || token === "--model") {
      flags.model = argv[++i] || "";
    } else if (token === "-y" || token === "--yes" || token === "--auto") {
      flags.auto = true;
    } else if (token === "-h" || token === "--help") {
      flags.help = true;
    } else if (token === "-v" || token === "--version") {
      flags.version = true;
    } else if (token === "--check") {
      flags.check = true;
    } else if (
      token === "--auto-update" ||
      token === "--no-auto-update" ||
      token === "--auto-on" ||
      token === "--auto-off"
    ) {
      flags[token.slice(2)] = true;
    } else if (token === "-C" || token === "--cwd" || token === "--dir") {
      const parts = [];
      if (i + 1 < argv.length && !argv[i + 1].startsWith("-")) {
        parts.push(argv[++i]);
        while (
          i + 1 < argv.length &&
          !argv[i + 1].startsWith("-") &&
          !KNOWN_CLI_COMMANDS.has(argv[i + 1])
        ) {
          parts.push(argv[++i]);
        }
      }
      flags.cwd = parts.join(" ");
    } else if (token === "-c" || token === "--continue") {
      flags.resume = true;
    } else if (token === "-r" || token === "--resume") {
      if (i + 1 < argv.length && !argv[i + 1].startsWith("-")) {
        flags.resume = argv[++i];
      } else {
        flags.resume = true;
      }
    } else if (token.startsWith("--")) {
      const raw = token.slice(2);
      const eqIdx = raw.indexOf("=");
      const key = eqIdx === -1 ? raw : raw.slice(0, eqIdx);
      const targetKey = key === "dir" ? "cwd" : key;
      if (eqIdx !== -1) {
        flags[targetKey] = raw.slice(eqIdx + 1);
      } else if (i + 1 < argv.length && !argv[i + 1].startsWith("-")) {
        flags[targetKey] = argv[++i];
      } else {
        flags[targetKey] = true;
      }
    } else {
      positionals.push(token);
    }
  }

  return { command: positionals[0] || "", positionals, flags };
}

export function formatHelp() {
  return `
Agentik Code v${VERSION} — Autonomous AI Coding Agent CLI (Agentik.my.id)
Dirancang untuk pemula sampai profesional.

Penggunaan (perintah: acode atau agentikcode):
  acode [options]                 Mulai sesi coding agent TUI interaktif di folder saat ini
  acode --resume [id]             Lanjutkan sesi percakapan terakhir (atau ID tertentu)
  acode -p "<tugas>" [options]    Mode one-shot (mendukung pipe stdin, cth: git diff | acode -p "review")
  acode login                     Setup/ubah API Key Agentik atau AI Lokal (~/.agentik-code/config.json)
  acode local                     Onboarding cepat AI Lokal / Custom Endpoint (Ollama, LM Studio, URL custom)
  acode models                    Lihat katalog 8 model AI terverifikasi & alias cepat
  acode doctor                    Cek konektivitas gateway & validitas API Key
  acode update [--check|-y|--auto-on|--auto-off]  Cek, install, atau atur auto-update startup

Opsi:
  -m, --model <id|alias>    Pilih model (default: ${DEFAULT_MODEL}; alias: fast, think, neon, deep, deepseek, glm)
  -C, --cwd <folder>        Langsung buka workspace di folder tertentu
  -p, --prompt <teks>       Jalankan 1 tugas langsung lalu keluar (mendukung @file dan stdin pipe)
  -c, --continue            Lanjutkan sesi terakhir di workspace ini
  -r, --resume [id]         Lanjutkan sesi sebelumnya (atau ID tertentu)
  -y, --auto                Auto-approve edit file & eksekusi perintah shell tanpa konfirmasi
  --key <agtk_live_...>     API Key Agentik (default: env AGENTIK_API_KEY atau config tersimpan)
  --base-url <url>          Custom OpenAI-compatible Base URL (default: ${ENDPOINTS.openaiBaseUrl})
  --max-steps <n>           Batas langkah tool-calling per giliran (default: 100; 0 = tanpa batas)
  --context-limit <n>       Batas cap konteks auto-compact (default: 200k, cth: 250k, 1m)
  --no-stream               Matikan streaming SSE
  --no-thinking             Sembunyikan output reasoning/thinking model
  --verbose                 Mode detail (latency ms, token per step, argumen & output tool lengkap)
  --auto-update             Paksa cek & auto-update saat startup
  --no-auto-update          Lewati auto-update saat startup untuk sesi ini
  --plain                   Gunakan mode REPL teks klasik (tanpa full-screen TUI)

Slash Commands di Dalam Sesi:
  /model <id|alias>   Ganti model on-the-fly (atau buka Model Picker)
  /models             Buka interactive Model Picker (Ctrl+P)
  /workspace [path]   Pindah folder workspace (interactive picker Ctrl+O atau langsung ke path)
  /cd <path>          Alias cepat pindah folder workspace (mendukung .., ~, path relatif/absolut)
  /sessions           Buka daftar sesi tersimpan untuk lanjutkan kerja
  /undo               Batalkan perubahan file terakhir oleh agent (aman tanpa perlu paham git)
  /compact [fokus]    Ringkas riwayat percakapan panjang via LLM agar hemat token
  /context [opsi]     Lihat / atur batas konteks & auto-compact (cth: /context 200k, 85%, off, reset)
  /verbose            Toggle mode detail (latency, token per step, argumen & output tool)
  /auto               Toggle mode SAFE vs AUTO-APPROVE
  /thinking           Toggle tampilan reasoning/thinking model
  /tokens             Lihat total token sesi
  /diff               Lihat git diff di workspace
  /clear              Bersihkan layar chat (konteks percakapan tetap aktif)
  /new                Mulai sesi baru & reset konteks percakapan
  /exit               Keluar

Tips Cepat:
  Ketik @namafile di prompt (cth: "Jelaskan @src/cli.js") untuk langsung melampirkan isi file.

Buat API Key Agentik: ${ENDPOINTS.dashboard}
`.trim();
}

function printModels(io) {
  io.log(`Katalog 8 Model AI Agentik (${ENDPOINTS.modelsPage})\n`);
  io.log("ALIAS".padEnd(13) + "MODEL ID".padEnd(30) + "KONTEKS".padEnd(10) + "PERAN");
  io.log("-".repeat(90));
  for (const m of VERIFIED_MODELS) {
    io.log(m.alias.padEnd(13) + m.id.padEnd(30) + m.context.padEnd(10) + m.role);
  }
}

async function readPipedStdin(maxBytes = 48 * 1024) {
  if (process.stdin.isTTY) return "";
  return new Promise((resolve) => {
    let data = "";
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      resolve(data);
    };
    const timer = setTimeout(finish, 1500);
    timer.unref?.();
    process.stdin.setEncoding("utf8");
    process.stdin.on("data", (chunk) => {
      if (data.length < maxBytes) {
        data += chunk.slice(0, maxBytes - data.length);
      }
    });
    process.stdin.on("end", () => {
      clearTimeout(timer);
      finish();
    });
    process.stdin.on("error", () => {
      clearTimeout(timer);
      finish();
    });
  });
}

export async function runDoctor(config, io, deps = {}) {
  const fetchImpl = deps.fetchImpl || fetch;
  const checkForUpdatesImpl = deps.checkForUpdatesImpl ?? checkForUpdates;
  const loadMcpImpl = deps.loadMcpServerConfigsImpl || loadMcpServerConfigs;
  const spawnSyncImpl = deps.spawnSyncImpl || spawnSync;
  const workspaceRoot = deps.workspaceRoot || process.cwd();
  const nodeVersion = deps.nodeVersion || process.version;
  const platform = deps.platform || process.platform;
  const timeoutMs = Number(deps.timeoutMs) > 0 ? Number(deps.timeoutMs) : 5000;

  io.log(style.bold(`Agentik Code Doctor (v${VERSION})`));
  io.log("");

  // 1. Environment (Node & Git)
  const major = Number(String(nodeVersion).replace(/^v/i, "").split(".")[0]) || 0;
  if (major >= 22) {
    io.log(style.green(`[OK] Runtime: Node ${nodeVersion} (${platform})`));
  } else {
    io.log(style.yellow(`[WARN] Runtime: Node ${nodeVersion} (${platform}) — disarankan Node >= 22`));
  }

  try {
    const gitRes = spawnSyncImpl("git", ["--version"], { encoding: "utf8", timeout: 3000, windowsHide: true });
    if (gitRes && gitRes.status === 0 && gitRes.stdout) {
      io.log(style.green(`[OK] Git: ${String(gitRes.stdout).trim()}`));
    } else {
      io.log(style.yellow("[WARN] Git tidak ditemukan di PATH (fitur /diff & /commit tidak tersedia)"));
    }
  } catch {
    io.log(style.yellow("[WARN] Git tidak ditemukan di PATH (fitur /diff & /commit tidak tersedia)"));
  }

  // 2. Provider, Auth & Endpoint Connectivity
  const modeLabel = config.isLocal ? `Local AI (${config.localName || "Local"})` : "Agentik.my.id";
  const keyLabel = config.apiKey
    ? maskApiKey(config.apiKey)
    : config.isLocal
      ? "tanpa API key (local)"
      : "belum diset";
  io.log(style.dim(`     Mode: ${modeLabel} | Model: ${config.model} | Key: ${keyLabel}`));
  io.log(style.dim(`     Endpoint: ${config.baseUrl}`));

  let exitCode = 0;
  const t0 = performance.now();
  try {
    const headers = config.apiKey ? { Authorization: `Bearer ${config.apiKey}` } : {};
    const signal = typeof AbortSignal?.timeout === "function" ? AbortSignal.timeout(timeoutMs) : undefined;
    const res = await fetchImpl(`${config.baseUrl}/models`, { headers, ...(signal ? { signal } : {}) });
    const ms = Math.round(performance.now() - t0);

    if (res.ok && (config.apiKey || config.isLocal)) {
      const label = config.isLocal ? "Endpoint lokal" : "API Gateway terautentikasi";
      io.log(style.green(`[OK] ${label} (${ms} ms) — siap coding dengan model ${config.model}`));
    } else if (!config.apiKey && !config.isLocal && res.status === 401) {
      io.log(style.yellow(`[OK] Gateway reachable (${ms} ms), tapi API Key belum diset. Jalankan "acode login".`));
    } else {
      const hint = config.isLocal
        ? "Pastikan server AI lokal aktif dan mendukung endpoint /v1/models."
        : `Cek API Key di ${ENDPOINTS.dashboard}`;
      io.error(style.red(`[WARN] Endpoint merespons HTTP ${res.status} (${ms} ms). ${hint}`));
      exitCode = 1;
    }
  } catch (err) {
    io.error(style.red(`[FAIL] Gagal menjangkau ${config.baseUrl}: ${err.message}`));
    exitCode = 1;
  }

  // 3. MCP Config Check (static validation, no heavy server spawn)
  try {
    const mcp = loadMcpImpl(workspaceRoot);
    const names = Object.keys(mcp?.servers || {});
    if (names.length > 0) {
      io.log(style.green(`[OK] MCP: ${names.length} server terkonfigurasi (${names.join(", ")})`));
    } else {
      io.log(style.dim("[INFO] MCP: Belum ada server terkonfigurasi (.agentik/mcp.json)"));
    }
  } catch (err) {
    io.log(style.yellow(`[WARN] MCP config error: ${err.message}`));
  }

  // 4. Version / Update Check
  if (checkForUpdatesImpl) {
    try {
      const updateInfo = await checkForUpdatesImpl({ force: false });
      if (updateInfo?.latestVersion) {
        io.log(style.yellow(`[UPDATE] Tersedia v${updateInfo.latestVersion} (saat ini v${VERSION}) — jalankan "acode update"`));
      } else {
        io.log(style.green(`[OK] Versi: v${VERSION} (terbaru)`));
      }
    } catch {
      io.log(style.dim(`[INFO] Versi: v${VERSION} (cek npm dilewati)`));
    }
  }

  return exitCode;
}

export async function verifyApiKey(baseUrl, apiKey, fetchImpl = fetch) {
  try {
    const res = await fetchImpl(`${baseUrl}/models`, {
      headers: {
        Accept: "application/json",
        Authorization: `Bearer ${apiKey}`,
      },
    });
    if (!res.ok) {
      return { ok: false, status: res.status, models: [] };
    }
    let models = [];
    try {
      const json = await res.json();
      const list = Array.isArray(json?.data)
        ? json.data
        : Array.isArray(json?.models)
          ? json.models.map((m) => (typeof m === "string" ? m : { ...m, id: m?.id || m?.name || m?.model }))
          : [];
      models = mergeLiveModelsWithCatalog(list, VERIFIED_MODELS, {
        defaultRole: "Model live sesuai paket aktif",
      });
    } catch {
      models = [];
    }
    return { ok: true, status: res.status, models };
  } catch (err) {
    return { ok: false, status: 0, models: [], error: err.message };
  }
}

export function maskApiKey(key) {
  const raw = String(key || "").trim();
  if (!raw) return "";
  if (raw.length <= 6) return "•".repeat(raw.length);
  if (raw.startsWith("agtk_live_") && raw.length > 14) {
    return `agtk_live_••••${raw.slice(-4)}`;
  }
  if (raw.length > 10) {
    return `${raw.slice(0, 4)}••••${raw.slice(-4)}`;
  }
  return `••••${raw.slice(-4)}`;
}

export async function promptMaskedSecret(
  prompt,
  { input = process.stdin, output = process.stdout } = {}
) {
  if (!input.isTTY || typeof input.setRawMode !== "function") {
    const rl = createInterface({ input, output });
    try {
      return (await rl.question(prompt)).trim();
    } finally {
      rl.close();
    }
  }

  output.write(prompt);
  return new Promise((resolve) => {
    const wasRaw = Boolean(input.isRaw);
    let value = "";

    const cleanup = () => {
      input.off("data", onData);
      input.pause();
      try {
        input.setRawMode(wasRaw);
      } catch {
        // ignore
      }
    };

    const onData = (chunk) => {
      let str = typeof chunk === "string" ? chunk : chunk.toString("utf8");
      // Strip bracketed paste wrappers and ANSI CSI sequences (e.g. arrow keys)
      str = str.replace(/\x1b\[200~|\x1b\[201~/g, "");
      str = str.replace(/\x1b\[[0-9;?]*[A-Za-z~]/g, "");

      for (let i = 0; i < str.length; i++) {
        const ch = str[i];
        if (ch === "\x03") {
          cleanup();
          output.write("\n");
          resolve("");
          return;
        }
        if (ch === "\r" || ch === "\n") {
          cleanup();
          output.write("\n");
          resolve(value.trim());
          return;
        }
        if (ch === "\x7f" || ch === "\b") {
          if (value.length > 0) {
            value = value.slice(0, -1);
            output.write("\b \b");
          }
          continue;
        }
        if (ch >= " ") {
          value += ch;
          output.write("*");
        }
      }
    };

    input.setRawMode(true);
    input.resume();
    input.on("data", onData);
  });
}

function createPromptAsk(deps = {}) {
  if (typeof deps.ask === "function") {
    return { ask: deps.ask, close: () => {} };
  }
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  return {
    ask: (question) => rl.question(question),
    close: () => rl.close(),
  };
}

export async function runLocalOnboardingWizard(config, io, deps = {}) {
  const askSecret = typeof deps.askSecret === "function" ? deps.askSecret : promptMaskedSecret;
  const fetchModelsImpl = typeof deps.fetchModelsImpl === "function" ? deps.fetchModelsImpl : fetchAvailableModels;
  const saveConfigImpl = typeof deps.saveConfigImpl === "function" ? deps.saveConfigImpl : saveConfig;

  io.log("");
  io.log(style.cyan("┌─ ■ SETUP AI LOKAL / CUSTOM ENDPOINT ───────────────────────────────────────────┐"));
  io.log(style.cyan("│") + " Hubungkan ke Ollama, LM Studio, llama.cpp, vLLM, atau endpoint OpenAI custom.  " + style.cyan("│"));
  io.log(style.cyan("│") + " API Key bersifat OPSIONAL (cukup tekan Enter bila server tidak butuh key).     " + style.cyan("│"));
  io.log(style.cyan("└────────────────────────────────────────────────────────────────────────────────┘"));
  io.log("");

  const presets = Object.values(LOCAL_PROVIDER_PRESETS);
  io.log("Pilih server AI lokal atau tambah endpoint custom:");
  presets.forEach((p, idx) => {
    io.log(`  ${style.bold(`[${idx + 1}]`)} ${p.label.padEnd(14)} — ${style.cyan(p.baseUrl)}`);
  });
  io.log(`  ${style.bold(`[${presets.length + 1}]`)} ${"Tambah Endpoint Custom".padEnd(14)} — Masukkan URL sendiri (cth: http://192.168.1.10:11434/v1)`);

  let name = "Local AI";
  let baseUrl = "";

  const step1 = createPromptAsk(deps);
  try {
    const rawPick = String((await step1.ask(`\nPilihan [1-${presets.length + 1} atau ketik URL langsung, default 1]: `)) ?? "").trim();
    const pickLower = rawPick.toLowerCase();
    const numPick = /^[1-9]\d*$/.test(rawPick) ? Number(rawPick) : 0;

    if (!rawPick || numPick === 1) {
      name = presets[0].label;
      baseUrl = presets[0].baseUrl;
    } else if (numPick >= 2 && numPick <= presets.length) {
      const chosen = presets[numPick - 1];
      name = chosen.label;
      baseUrl = chosen.baseUrl;
    } else {
      let customUrlRaw = rawPick;
      if (numPick === presets.length + 1 || ["custom", "tambah", "url"].includes(pickLower)) {
        customUrlRaw = String((await step1.ask("Masukkan Base URL endpoint (cth: http://127.0.0.1:11434/v1): ")) ?? "").trim();
      } else if (LOCAL_PROVIDER_PRESETS[pickLower]) {
        const chosen = LOCAL_PROVIDER_PRESETS[pickLower];
        name = chosen.label;
        baseUrl = chosen.baseUrl;
      }

      if (!baseUrl) {
        if (!customUrlRaw) {
          io.error(style.red("Setup dibatalkan — URL endpoint belum diisi."));
          return false;
        }
        const withProto = /^https?:\/\//i.test(customUrlRaw) ? customUrlRaw : `http://${customUrlRaw}`;
        try {
          const parsed = new URL(withProto);
          if (!parsed.hostname) throw new Error("invalid host");
          baseUrl = parsed.toString().replace(/\/+$/, "");
          name = `Custom (${parsed.host})`;
        } catch {
          io.error(style.red(`URL endpoint tidak valid: ${customUrlRaw}`));
          return false;
        }
      }
    }
  } finally {
    step1.close();
  }

  io.log(style.dim(`Endpoint dipilih: ${name} (${baseUrl})`));
  const rawKey = String((await askSecret("API Key (opsional — tekan Enter untuk lewati): ")) ?? "").trim();
  const apiKey = ["none", "-", "empty", "null"].includes(rawKey.toLowerCase()) ? "" : rawKey;
  if (apiKey) {
    io.log(style.dim(`API Key diterima: ${maskApiKey(apiKey)}`));
  } else {
    io.log(style.dim("API Key dilewati (tanpa Authorization header)."));
  }

  io.log(style.dim(`Memeriksa endpoint ${baseUrl}/models...`));
  const probe = await fetchModelsImpl({
    baseUrl,
    apiKey,
    isLocal: true,
    timeoutMs: 4000,
  });

  let model = "";
  const step2 = createPromptAsk(deps);
  try {
    if (probe?.ok && Array.isArray(probe.models) && probe.models.length > 0) {
      const shown = probe.models.slice(0, 10);
      io.log(style.green(`[OK] Terhubung! ${probe.models.length} model terdeteksi:`));
      shown.forEach((m, idx) => {
        io.log(`  ${style.bold(`[${idx + 1}]`)} ${style.cyan(m.id)}`);
      });
      if (probe.models.length > shown.length) {
        io.log(style.dim(`  ... dan ${probe.models.length - shown.length} model lainnya (bisa pilih di Ctrl+P)`));
      }
      const modelPick = String((await step2.ask(`\nPilih nomor model atau ketik nama model [default 1]: `)) ?? "").trim();
      if (!modelPick) {
        model = shown[0].id;
      } else if (/^[1-9]\d*$/.test(modelPick) && Number(modelPick) <= shown.length) {
        model = shown[Number(modelPick) - 1].id;
      } else {
        model = modelPick;
      }
    } else {
      io.log(
        style.yellow(
          `[!] Belum bisa mengambil daftar model (${probe?.error || "server belum aktif"}), konfigurasi tetap bisa disimpan.`
        )
      );
      const fallbackModel = config.localProvider?.model || "qwen2.5-coder:7b";
      const typedModel = String((await step2.ask(`Masukkan nama model [default ${fallbackModel}]: `)) ?? "").trim();
      model = typedModel || fallbackModel;
    }
  } finally {
    step2.close();
  }

  const nextLocal = {
    enabled: true,
    name,
    baseUrl,
    apiKey,
    model,
  };
  const { filePath } = saveConfigImpl({ localProvider: nextLocal });
  config.baseUrl = baseUrl;
  config.apiKey = apiKey;
  config.model = model;
  config.isLocal = true;
  config.localProvider = nextLocal;

  const keySummary = apiKey ? maskApiKey(apiKey) : "tanpa key";
  io.log(style.green(`\n[OK] Tersimpan di ${filePath}.`));
  io.log(style.dim(`     Provider: ${name} | Endpoint: ${baseUrl} | Model: ${model} | Key: ${keySummary}`));
  io.log(style.dim("     Tips: ketik /local off di dalam sesi untuk kembali ke Agentik Cloud.\n"));
  return true;
}

export async function runOnboardingWizard(config, io, deps = {}) {
  if (deps.initialMode === "local") {
    return runLocalOnboardingWizard(config, io, deps);
  }

  const askSecret = typeof deps.askSecret === "function" ? deps.askSecret : promptMaskedSecret;
  const verifyApiKeyImpl = typeof deps.verifyApiKeyImpl === "function" ? deps.verifyApiKeyImpl : verifyApiKey;
  const saveConfigImpl = typeof deps.saveConfigImpl === "function" ? deps.saveConfigImpl : saveConfig;
  const loadSavedConfigImpl = typeof deps.loadSavedConfigImpl === "function" ? deps.loadSavedConfigImpl : loadSavedConfig;

  io.log("");
  io.log(style.yellow("┌─ ■ SELAMAT DATANG DI AGENTIK CODE ─────────────────────────────────────────────┐"));
  io.log(style.yellow("│") + " Setup cepat 30 detik (cukup sekali, untuk pemula maupun profesional):          " + style.yellow("│"));
  io.log(style.yellow("│") + " 1. Agentik Cloud : " + style.cyan(ENDPOINTS.dashboard) + " (QRIS, 8+ model AI)      " + style.yellow("│"));
  io.log(style.yellow("│") + " 2. AI Lokal      : Ollama, LM Studio, llama.cpp, vLLM, atau endpoint custom.   " + style.yellow("│"));
  io.log(style.yellow("│") + " 3. Mode default  : SAFE — agent selalu minta izin sebelum ubah file.           " + style.yellow("│"));
  io.log(style.yellow("└────────────────────────────────────────────────────────────────────────────────┘"));
  io.log("");

  io.log("Pilih sumber AI:");
  io.log(`  ${style.bold("[1]")} Agentik Cloud (${style.cyan("api.agentik.my.id")})  — Rekomendasi, 8+ model AI`);
  io.log(`  ${style.bold("[2]")} AI Lokal / Custom Endpoint           — Ollama, LM Studio, URL custom (API Key opsional)`);

  let modeChoice = "";
  const modeStep = createPromptAsk(deps);
  try {
    modeChoice = String((await modeStep.ask("\nPilihan [1-2, default 1]: ")) ?? "").trim().toLowerCase();
  } finally {
    modeStep.close();
  }

  if (["2", "local", "lokal", "custom"].includes(modeChoice)) {
    return runLocalOnboardingWizard(config, io, deps);
  }

  io.log("");
  const key = String((await askSecret("Tempel Agentik API Key (agtk_live_...): ")) ?? "").trim();
  if (!key) {
    io.error(style.red("Setup dibatalkan — API Key belum diisi."));
    return false;
  }
  io.log(style.dim(`Key diterima: ${maskApiKey(key)}`));

  const saved = loadSavedConfigImpl();
  const cloudBaseUrl = (saved.baseUrl || ENDPOINTS.openaiBaseUrl).replace(/\/+$/, "");

  const step = createPromptAsk(deps);
  try {
    io.log(style.dim("Memeriksa API Key ke api.agentik.my.id..."));
    const check = await verifyApiKeyImpl(cloudBaseUrl, key);
    if (check.ok) {
      io.log(style.green("[OK] API Key terverifikasi dan siap dipakai!"));
    } else if (check.status === 401) {
      io.log(style.yellow("[!] API Key ditolak gateway (HTTP 401). Cek ulang key Anda di dashboard."));
      const cont = String((await step.ask("Tetap simpan key ini? [y/N]: ")) ?? "").trim().toLowerCase();
      if (cont !== "y" && cont !== "yes") return false;
    } else {
      io.log(style.yellow(`[!] Belum bisa verifikasi online (${check.error || `HTTP ${check.status}`}), key tetap bisa disimpan.`));
    }

    let liveModels = Array.isArray(check?.models) ? check.models.filter((m) => m && m.id) : [];
    if (liveModels.length === 0 && check?.ok && typeof deps.fetchModelsImpl === "function") {
      const fetched = await deps.fetchModelsImpl({ baseUrl: cloudBaseUrl, apiKey: key, isLocal: false });
      if (fetched?.ok && Array.isArray(fetched.models) && fetched.models.length > 0) {
        liveModels = fetched.models.filter((m) => m && m.id);
      }
    }

    let model;
    if (liveModels.length > 0) {
      io.log(`\nPilih model awal sesuai paket API Key Anda (${liveModels.length} model aktif, bisa diganti kapan saja lewat Ctrl+P):`);
      liveModels.forEach((m, idx) => {
        const num = style.bold(`[${idx + 1}]`);
        const ctx = m.context ? ` · ${m.context}` : "";
        const role = m.role ? ` — ${m.role}` : "";
        const def = idx === 0 ? " (Default)" : "";
        io.log(`  ${num} ${style.cyan(m.id)}${ctx}${role}${def}`);
      });
      const pick = String((await step.ask(`\nPilihan [1-${liveModels.length}, default 1]: `)) ?? "").trim();
      const numIdx = /^\d+$/.test(pick) ? Number(pick) - 1 : -1;
      if (!pick) {
        model = liveModels[0].id;
      } else if (numIdx >= 0 && numIdx < liveModels.length) {
        model = liveModels[numIdx].id;
      } else {
        model = resolveModelAlias(pick);
      }
    } else {
      io.log("\nPilih profil model awal (bisa diganti kapan saja lewat Ctrl+P):");
      io.log(`  ${style.bold("[1]")} Hemat & Cepat Harian  — ${style.cyan("gemini-4-hydrogen")} (Rekomendasi pemula & harian)`);
      io.log(`  ${style.bold("[2]")} Pro & Multi-File      — ${style.cyan("gemini-4-neon")}`);
      io.log(`  ${style.bold("[3]")} Deep Thinking         — ${style.cyan("gemini-4-neon-thinking")}`);
      io.log(`  ${style.bold("[4]")} Coding Backend Cepat  — ${style.cyan("deepseek-v4.1-flash")}`);

      const pick = String((await step.ask("\nPilihan [1-4, default 1]: ")) ?? "").trim();
      const presetMap = {
        "1": "gemini-4-hydrogen",
        "2": "gemini-4-neon",
        "3": "gemini-4-neon-thinking",
        "4": "deepseek-v4.1-flash",
      };
      model = presetMap[pick] || (pick ? resolveModelAlias(pick) : DEFAULT_MODEL);
    }

    const patch = { apiKey: key, model };
    if (saved.localProvider?.enabled) {
      patch.localProvider = { ...saved.localProvider, enabled: false };
    }
    const { filePath } = saveConfigImpl(patch);
    config.baseUrl = cloudBaseUrl;
    config.apiKey = key;
    config.model = model;
    config.isLocal = false;
    if (patch.localProvider) config.localProvider = patch.localProvider;
    io.log(style.green(`\n[OK] Tersimpan di ${filePath}. Membuka Agentik Code...\n`));
    return true;
  } finally {
    step.close();
  }
}

async function runLogin(flags, io) {
  if (flags.local) {
    const config = resolveRuntimeConfig(flags);
    const ok = await runLocalOnboardingWizard(config, io);
    return ok ? 0 : 1;
  }

  let key = typeof flags.key === "string" ? flags.key.trim() : "";
  let model = flags.model ? resolveModelAlias(flags.model) : undefined;

  if (!key) {
    const config = resolveRuntimeConfig(flags);
    const ok = await runOnboardingWizard(config, io);
    return ok ? 0 : 1;
  }

  const patch = { apiKey: key };
  if (model) patch.model = model;
  const { filePath } = saveConfig(patch);
  io.log(style.green(`[OK] Konfigurasi tersimpan di ${filePath}`));
  return 0;
}

export function releaseStdinForChild(stdin = process.stdin) {
  if (!stdin) return;
  try {
    // Pause BEFORE leaving raw mode so Windows libuv stops reading cleanly
    // instead of spawning a blocking cooked-mode ReadConsoleW thread on CONIN$.
    stdin.pause?.();
  } catch {
    // ignore
  }
  try {
    if (stdin.isTTY && typeof stdin.setRawMode === "function") {
      stdin.setRawMode(false);
    }
  } catch {
    // ignore
  }
  try {
    stdin.removeAllListeners?.("data");
    stdin.removeAllListeners?.("keypress");
    stdin.removeAllListeners?.("readable");
    stdin.pause?.();
    stdin.unref?.();
  } catch {
    // ignore
  }
}

export async function relaunchProcess(entry, nextArgv = [], options = {}) {
  const {
    execPath = process.execPath,
    env = process.env,
    stdin = process.stdin,
    spawnImpl = spawn,
    settleDelayMs = 40,
  } = options;
  if (!entry) return 0;

  releaseStdinForChild(stdin);
  if (settleDelayMs > 0) {
    await new Promise((resolve) => setTimeout(resolve, settleDelayMs));
  }

  return new Promise((resolve) => {
    const ignoreSigint = () => {};
    process.on("SIGINT", ignoreSigint);
    let settled = false;
    const done = (code) => {
      if (settled) return;
      settled = true;
      process.off("SIGINT", ignoreSigint);
      resolve(typeof code === "number" ? code : 0);
    };
    let child;
    try {
      child = spawnImpl(execPath, [entry, ...nextArgv], {
        stdio: "inherit",
        env: { ...env, AGENTIK_SKIP_STARTUP_UPDATE: "1" },
      });
    } catch {
      done(1);
      return;
    }
    child.on("error", () => done(1));
    child.on("exit", (code, signal) => {
      if (typeof code === "number") {
        done(code);
      } else if (signal === "SIGINT") {
        done(130);
      } else {
        done(0);
      }
    });
  });
}

export async function runCli(
  argv,
  io = {
    log: (m) => console.log(m),
    error: (m) => console.error(m),
    write: (m) => process.stdout.write(m),
  }
) {
  const { command, positionals, flags } = parseCliArgs(argv);

  if (flags.version || command === "version") {
    io.log(`agentikcode v${VERSION}`);
    return 0;
  }

  if (flags.help || command === "help") {
    io.log(formatHelp());
    return 0;
  }

  if (command === "models") {
    printModels(io);
    return 0;
  }

  if (command === "update") {
    if (flags["auto-on"] || flags["auto-off"]) {
      const enabled = Boolean(flags["auto-on"]);
      const { filePath } = saveConfig({ autoUpdate: enabled });
      io.log(
        style.green(
          `[OK] Auto-update saat startup ${enabled ? "DIAKTIFKAN" : "DINONAKTIFKAN"} (${filePath}).`
        )
      );
      return 0;
    }
    const currentCfg = resolveRuntimeConfig(flags);
    io.log(style.dim(`Mengecek versi terbaru di npm (saat ini v${VERSION})...`));
    const info = await checkForUpdates({ force: true });
    if (!info) {
      io.log(style.green(`Agentik Code v${VERSION} sudah versi terbaru (atau registry npm tidak terjangkau).`));
      io.log(style.dim(`Auto-update startup: ${currentCfg.autoUpdate ? "AKTIF" : "NONAKTIF"} (ubah: acode update --auto-on / --auto-off)`));
      return 0;
    }
    io.log(style.yellow(formatUpdateNotice(info)));
    const details = formatUpdateDetails(info);
    if (details) {
      io.log(style.dim(details));
    }
    if (flags.check) {
      io.log(style.dim(`Auto-update startup: ${currentCfg.autoUpdate ? "AKTIF" : "NONAKTIF"} (ubah: acode update --auto-on / --auto-off)`));
      return 0;
    }
    let shouldInstall = Boolean(flags.auto);
    if (!shouldInstall && process.stdin.isTTY && process.stdout.isTTY) {
      const rl = createInterface({ input: process.stdin, output: process.stdout });
      try {
        const ans = (await rl.question(`Install v${info.latestVersion} sekarang via "${info.command}"? [Y/n]: `))
          .trim()
          .toLowerCase();
        shouldInstall = ans === "" || ans === "y" || ans === "yes";
      } finally {
        rl.close();
      }
    }
    if (!shouldInstall) {
      return 0;
    }
    const res = await installLatestUpdateWithProgress({
      currentVersion: info.currentVersion || VERSION,
      targetVersion: info.latestVersion,
    });
    if (res.ok) {
      const metaParts = [];
      if (res.summary) metaParts.push(res.summary);
      else if (typeof res.durationMs === "number" && res.durationMs > 0) {
        metaParts.push(`${(res.durationMs / 1000).toFixed(1)}s`);
      }
      const meta = metaParts.length > 0 ? ` ${style.dim(`(${metaParts.join(' · ')})`)}` : "";
      io.log(`${style.green(`[OK] Berhasil update ke Agentik Code v${info.latestVersion}!`)}${meta}`);
      return 0;
    }
    io.error(style.red(`[FAIL] Update gagal (exit ${res.status})${res.error ? `: ${res.error}` : ""}.`));
    return 1;
  }

  if (command === "login") {
    return runLogin(flags, io);
  }

  if (command === "local") {
    const localCfg = resolveRuntimeConfig(flags);
    const ok = await runLocalOnboardingWizard(localCfg, io);
    return ok ? 0 : 1;
  }

  const config = resolveRuntimeConfig(flags);

  if (command === "doctor") {
    return runDoctor(config, io);
  }

  // Startup update check & prompt (interactive TTY only, skips local dev git checkouts unless --auto-update)
  if (!flags.prompt && process.stdin.isTTY && process.stdout.isTTY) {
    const skipPrompt = Boolean(flags.auto || flags["auto-update"]);
    const startupUpdate = await maybeAutoUpdateOnStartup({
      autoUpdate: config.autoUpdate,
      forceAutoUpdate: Boolean(flags["auto-update"]),
      io,
      confirmUpdateImpl: skipPrompt
        ? null
        : async (info) => {
            const rl = createInterface({ input: process.stdin, output: process.stdout });
            try {
              const ans = (
                await rl.question(`Install v${info.latestVersion} sekarang via "${info.command}"? [Y/n]: `)
              )
                .trim()
                .toLowerCase();
              return ans === "" || ans === "y" || ans === "yes";
            } finally {
              process.stdin.pause?.();
              rl.close();
              releaseStdinForChild(process.stdin);
            }
          },
      // On Windows, spawning a nested child Node TUI from a parent process that
      // touched CONIN$ causes console input deadlocks; exit cleanly so the user
      // launches the newly installed version in a fresh console session.
      relaunchImpl:
        process.platform === "win32"
          ? null
          : async () => {
              return relaunchProcess(process.argv[1], argv);
            },
    });
    if (startupUpdate.status === "updated-relaunch") {
      return startupUpdate.exitCode;
    }
    if (startupUpdate.status === "updated") {
      io.log(style.cyan('Jalankan kembali "acode" untuk mulai memakai versi terbaru.'));
      return 0;
    }
  }

  if (!config.apiKey && !config.isLocal) {
    // Beginner-friendly automatic onboarding wizard in interactive terminal
    if (!flags.prompt && process.stdin.isTTY && process.stdout.isTTY) {
      const ok = await runOnboardingWizard(config, io);
      if (!ok) return 1;
    } else {
      io.error(
        style.red("API Key Agentik belum dikonfigurasi.") +
          `\nJalankan "${style.bold("acode login")}" atau set env ${style.bold("AGENTIK_API_KEY=agtk_live_...")}` +
          `\nDaftar & buat API Key di: ${ENDPOINTS.dashboard}`
      );
      return 1;
    }
  }

  let workspaceRoot = process.cwd();
  let explicitCwd = Boolean(flags.cwd);
  const rawWorkspaceTarget =
    flags.cwd ||
    (positionals.length > 0 && !KNOWN_CLI_COMMANDS.has(command) ? positionals.join(" ") : "");
  if (rawWorkspaceTarget) {
    try {
      workspaceRoot = resolveWorkspaceTarget(workspaceRoot, rawWorkspaceTarget);
      explicitCwd = true;
    } catch (err) {
      io.error(style.red(`Error: ${err.message}`));
      return 1;
    }
  }
  try {
    recordRecentWorkspace(workspaceRoot);
  } catch {
    // ignore disk errors
  }
  const usageTotals = { prompt: 0, completion: 0, total: 0, cached: 0 };

  let initialSession = null;
  if (flags.resume) {
    initialSession =
      typeof flags.resume === "string"
        ? loadSession(flags.resume)
        : getLatestSession(workspaceRoot);
    if (!initialSession && typeof flags.resume === "string") {
      io.error(style.yellow(`[!] Sesi "${flags.resume}" tidak ditemukan. Memulai sesi baru.`));
    }
    if (initialSession) {
      const resumedWs = resolveResumedWorkspaceRoot(workspaceRoot, initialSession, {
        explicitCwd,
      });
      if (resumedWs.switched) {
        workspaceRoot = resumedWs.workspaceRoot;
        try {
          recordRecentWorkspace(workspaceRoot);
        } catch {
          // ignore disk errors
        }
      } else if (resumedWs.missingOriginal && (flags.plain || !process.stdin.isTTY || !process.stdout.isTTY)) {
        io.error(style.yellow(`[!] Folder workspace sesi (${resumedWs.originalWorkspaceRoot}) tidak ditemukan, tetap di ${workspaceRoot}.`));
      }
    }
  }

  // One-shot headless mode (-p "...") with stdin pipe & @file mention support
  if (flags.prompt) {
    const messages = [{ role: "system", content: buildSystemPrompt(workspaceRoot, { autoMemory: config.autoMemory !== false }) }];
    const piped = await readPipedStdin();
    const expanded = expandFileMentions(flags.prompt, workspaceRoot);
    const fullPrompt = piped
      ? `${expanded.content}\n\n--- Input dari stdin ---\n${piped}`
      : expanded.content;
    messages.push({ role: "user", content: fullPrompt });

    const mcpManager = createMcpManager({ workspaceRoot, extraServers: config.mcpServers });
    const controller = new AbortController();
    const onSigint = () => controller.abort();
    process.on("SIGINT", onSigint);
    try {
      await mcpManager.connectAll();
      const res = await runAgentTurn({
        workspaceRoot,
        messages,
        config,
        usageTotals,
        signal: controller.signal,
        mcpManager,
        confirmAction: async () => {
          io.log(style.yellow("  [!] Mode non-interaktif menolak aksi mutasi tanpa --auto."));
          return false;
        },
        io,
      });
      return res?.aborted ? 130 : 0;
    } catch (err) {
      io.error(style.red(`Error: ${err.message}`));
      return 1;
    } finally {
      await mcpManager.closeAll().catch(() => {});
      process.off("SIGINT", onSigint);
    }
  }

  // Full-screen OpenCode-style TUI when running interactively in a TTY (unless --plain)
  if (!flags.plain && process.stdin.isTTY && process.stdout.isTTY) {
    return runTuiApp({
      workspaceRoot,
      config,
      usageTotals,
      initialSession,
    });
  }

  // Fallback classic interactive REPL (--plain or non-TTY)
  const messages = initialSession?.messages?.length
    ? initialSession.messages
    : [{ role: "system", content: buildSystemPrompt(workspaceRoot, { autoMemory: config.autoMemory !== false }) }];
  let undoManager = createUndoManager(workspaceRoot);
  let mcpManager = createMcpManager({ workspaceRoot, extraServers: config.mcpServers });
  await mcpManager.connectAll().catch(() => {});

  io.log(renderBanner({ version: VERSION, model: config.model, cwd: workspaceRoot, autoApprove: config.autoApprove }));
  let pendingUpdateInfo = null;
  checkForUpdates()
    .then((info) => {
      pendingUpdateInfo = info;
    })
    .catch(() => {
      // ignore update check errors
    });
  const rl = createInterface({ input: process.stdin, output: process.stdout });

  let activeController = null;
  let lastIdleSigintAt = 0;
  let pendingAttachments = [];

  const handleSigint = () => {
    if (activeController && !activeController.signal.aborted) {
      activeController.abort();
      return;
    }
    const now = Date.now();
    if (now - lastIdleSigintAt < 2000) {
      io.log(style.dim("\nSampai jumpa! Happy coding dengan Agentik.my.id."));
      rl.close();
      return;
    }
    lastIdleSigintAt = now;
    io.log(style.dim("\n(Tekan Ctrl+C lagi dalam 2 detik atau ketik /exit untuk keluar)"));
    rl.prompt(true);
  };

  rl.on("SIGINT", handleSigint);
  process.on("SIGINT", handleSigint);

  const confirmAction = async (toolName, args, opts = {}) => {
    const detail = toolName === "run_command" ? args.command : args.path;
    const warnPrefix = opts.dangerous ? style.red("  ⚠ PERINTAH BERISIKO! ") : "  ";
    const scopeHint =
      opts.dangerous
        ? "[y/N]"
        : toolName === "run_command" && opts.commandPrefix
          ? `[y/N/p=allow '${opts.commandPrefix}'/a=always]`
          : "[y/N/e=allow edits/a=always]";
    const ans = (
      await rl.question(`${warnPrefix}${style.yellow(`Izinkan ${toolName} (${detail})? ${scopeHint}: `)}`, {
        signal: opts.signal,
      })
    )
      .trim()
      .toLowerCase();
    if (!opts.dangerous && (ans === "a" || ans === "always")) return "always";
    if (!opts.dangerous && (ans === "e" || ans === "edits")) return "always_edits";
    if (!opts.dangerous && (ans === "p" || ans === "prefix")) return "always_prefix";
    return ans === "y" || ans === "yes";
  };

  try {
    while (true) {
      let input;
      try {
        input = (await rl.question(`${style.bold(style.cyan("you"))} ${style.dim(`(${config.model})`)}> `)).trim();
      } catch {
        break;
      }

      if (!input) continue;

      let effectiveInput = input;
      let isInitTurn = false;
      if (input.startsWith("/")) {
        const [cmd, ...rest] = input.split(/\s+/);
        const arg = rest.join(" ").trim();
        let runAsPrompt = false;
        switch (cmd.toLowerCase()) {
          case "/exit":
          case "/quit":
            io.log(style.dim("Sampai jumpa! Happy coding dengan Agentik.my.id."));
            return 0;
          case "/help":
            io.log(
              "Slash commands: /model <id|alias>, /models, /sessions [delete <id>|clear], /attach <path|clear>, /plan, /init [--force|catatan], /cd <path>, /workspace <path>, /undo, /rewind, /compact, /verbose, /auto, /thinking, /tokens, /diff, /clear, /new, /exit"
            );
            continue;
          case "/plan":
            config.planMode = !config.planMode;
            io.log(
              config.planMode
                ? style.cyan("Mode PLAN aktif (read-only: susun rencana tanpa mengubah file).")
                : style.green("Mode PLAN dimatikan — agent kembali bisa mengedit file.")
            );
            continue;
          case "/init": {
            if (config.planMode) {
              io.log(style.yellow("Mode PLAN aktif (read-only). Matikan /plan terlebih dahulu agar /init dapat menulis AGENTS.md."));
              continue;
            }
            const { force, extraInstructions } = parseInitArgs(arg);
            effectiveInput = buildInitPrompt(workspaceRoot, { force, extraInstructions });
            isInitTurn = true;
            runAsPrompt = true;
            break;
          }
          case "/attach": {
            if (!arg) {
              io.log(
                pendingAttachments.length > 0
                  ? style.cyan(`Gambar siap kirim (${pendingAttachments.length}): ${pendingAttachments.join(", ")}`)
                  : style.dim("Gunakan: /attach <path-foto> (bisa path absolut di folder lain) atau /attach clear")
              );
            } else if (arg.toLowerCase() === "clear" || arg.toLowerCase() === "reset") {
              pendingAttachments = [];
              io.log(style.dim("Lampiran gambar dibersihkan."));
            } else if (pendingAttachments.length >= 4) {
              io.log(style.yellow("Maksimal 4 gambar per pesan."));
            } else {
              const res = loadImageAttachment(arg, workspaceRoot);
              if (!res.ok) {
                io.log(style.yellow(res.error));
              } else {
                pendingAttachments.push(res.path);
                io.log(style.green(`📎 Gambar dilampirkan: ${res.label} (${Math.max(1, Math.round(res.size / 1024))} KB)`));
              }
            }
            continue;
          }
          case "/sessions": {
            const [subCmd = "", ...subRest] = arg.split(/\s+/).filter(Boolean);
            const subLower = subCmd.toLowerCase();
            if (subLower === "delete" || subLower === "del" || subLower === "rm") {
              const targetId = subRest.join("").trim();
              if (!targetId) {
                io.log(style.yellow("Gunakan: /sessions delete <id>"));
              } else {
                const res = deleteSession(targetId);
                io.log(
                  res.deleted
                    ? style.green(`Sesi ${res.id} berhasil dihapus.`)
                    : style.yellow(`Sesi tidak ditemukan: ${targetId}`)
                );
              }
            } else if (subLower === "clear") {
              const res = clearAllSessions();
              io.log(
                res.deletedCount > 0
                  ? style.green(`Semua sesi tersimpan (${res.deletedCount}) berhasil dihapus.`)
                  : style.dim("Tidak ada sesi tersimpan untuk dihapus.")
              );
            } else {
              const list = listSessions(undefined, 15);
              if (!list.length) {
                io.log(style.dim("Belum ada sesi tersimpan."));
              } else {
                io.log(style.bold("Daftar sesi tersimpan:"));
                for (const s of list) {
                  const wsName =
                    String(s.workspaceRoot || "")
                      .trim()
                      .replace(/[\\/]+$/, "")
                      .split(/[\\/]/)
                      .filter(Boolean)
                      .pop() || "-";
                  io.log(`  ${style.cyan(s.id)}  ${s.title} ${style.dim(`(${wsName})`)}`);
                }
                io.log(style.dim("Hapus satu: /sessions delete <id> · Hapus semua: /sessions clear"));
              }
            }
            continue;
          }
          case "/cd":
          case "/workspace":
          case "/ws":
            if (!arg) {
              io.log(`Workspace aktif: ${style.bold(workspaceRoot)} (ketik /cd <folder> untuk pindah)`);
            } else {
              try {
                const nextRoot = resolveWorkspaceTarget(workspaceRoot, arg);
                workspaceRoot = nextRoot;
                recordRecentWorkspace(workspaceRoot);
                undoManager = createUndoManager(workspaceRoot);
                messages.length = 0;
                messages.push({ role: "system", content: buildSystemPrompt(workspaceRoot, { autoMemory: config.autoMemory !== false }) });
                io.log(style.green(`Workspace dipindah ke: ${workspaceRoot}`));
              } catch (err) {
                io.log(style.red(err.message));
              }
            }
            continue;
          case "/models":
            printModels(io);
            continue;
          case "/model":
            if (!arg) {
              io.log(`Model aktif: ${style.bold(config.model)} (ketik /models untuk daftar & alias)`);
            } else {
              config.model = config.isLocal ? String(arg).trim() : resolveModelAlias(arg);
              try {
                if (config.isLocal && config.localProvider?.enabled) {
                  config.localProvider = { ...config.localProvider, model: config.model };
                  saveConfig({ localProvider: config.localProvider });
                } else {
                  saveConfig({ model: config.model });
                }
              } catch {
                // ignore
              }
              io.log(style.green(`Model diganti & disimpan sebagai default: ${config.model}`));
            }
            continue;
          case "/local": {
            const parsed = parseLocalCommandArgs(arg);
            if (parsed.action === "error") {
              io.log(style.yellow(parsed.error));
              continue;
            }
            if (parsed.action === "status") {
              const modeLabel = config.isLocal ? `LOKAL (${config.localProvider?.name || "Custom"})` : "Agentik Cloud";
              io.log(`Provider: ${style.bold(modeLabel)} | Base URL: ${config.baseUrl} | Model: ${config.model}`);
              io.log(style.dim(`Preset: ${Object.keys(LOCAL_PROVIDER_PRESETS).join(", ")} | custom: /local <url> [model] [key|none] | balik: /local off`));
              continue;
            }
            if (parsed.action === "off") {
              const saved = loadSavedConfig();
              const nextLocal = { ...(saved.localProvider || config.localProvider || {}), enabled: false };
              try {
                saveConfig({ localProvider: nextLocal });
              } catch {
                // ignore
              }
              config.baseUrl = (saved.baseUrl || ENDPOINTS.openaiBaseUrl).replace(/\/+$/, "");
              config.apiKey = saved.apiKey || process.env.AGENTIK_API_KEY || "";
              config.model = resolveModelAlias(saved.model || DEFAULT_MODEL);
              config.isLocal = false;
              config.localProvider = nextLocal;
              io.log(style.green(`Kembali ke Agentik Cloud (${config.baseUrl}) · model: ${config.model}`));
              continue;
            }
            const probe = await fetchAvailableModels({
              baseUrl: parsed.baseUrl,
              apiKey: parsed.apiKey,
              isLocal: true,
              timeoutMs: 4000,
            });
            const nextModel =
              parsed.model ||
              (probe.ok && probe.models[0]?.id) ||
              config.localProvider?.model ||
              config.model;
            const nextLocal = {
              enabled: true,
              name: parsed.name,
              baseUrl: parsed.baseUrl,
              apiKey: parsed.apiKey,
              model: nextModel,
            };
            config.baseUrl = parsed.baseUrl;
            config.apiKey = parsed.apiKey;
            config.model = nextModel;
            config.isLocal = true;
            config.localProvider = nextLocal;
            try {
              saveConfig({ localProvider: nextLocal });
            } catch {
              // ignore
            }
            if (probe.ok && probe.models.length > 0) {
              io.log(style.green(`AI Lokal aktif: ${parsed.name} (${parsed.baseUrl}) · model: ${nextModel} (${probe.models.length} model terdeteksi)`));
            } else {
              io.log(style.yellow(`AI Lokal disimpan: ${parsed.name} (${parsed.baseUrl}) · model: ${nextModel} (server belum merespons /models: ${probe.error || "offline"})`));
            }
            continue;
          }
          case "/undo": {
            const undone = undoManager.undoLast();
            io.log(undone.ok ? style.green(undone.message) : style.yellow(undone.message));
            continue;
          }
          case "/rewind": {
            const rewound = undoManager.rewindLastTurn();
            io.log(rewound.ok ? style.green(rewound.message) : style.yellow(rewound.message));
            continue;
          }
          case "/compact": {
            const compactSpinner = createSpinner("Meringkas riwayat percakapan via LLM...");
            compactSpinner.start();
            let res;
            try {
              res = await compactConversationWithLlm(messages, 6, {
                focus: arg,
                baseUrl: config.baseUrl,
                apiKey: config.apiKey,
                model: config.compactModel || config.model,
              });
            } finally {
              compactSpinner.stop();
            }
            if (res.usage) {
              usageTotals.prompt += res.usage.prompt_tokens || 0;
              usageTotals.completion += res.usage.completion_tokens || 0;
              usageTotals.total += res.usage.total_tokens || 0;
            }
            const via = res.method === "llm" ? " via LLM" : " (heuristik)";
            io.log(
              res.compacted
                ? style.green(
                    `Riwayat diringkas${via} (${res.removedCount} pesan lama di-compact, hemat ~${Math.round(res.savedChars / 4)} token).`
                  )
                : style.dim("Riwayat percakapan masih singkat, belum perlu di-compact.")
            );
            continue;
          }
          case "/remember": {
            const rawNote = String(arg || "").trim();
            if (!rawNote) {
              io.log(style.yellow("Format: /remember [global] <catatan>"));
              continue;
            }
            let scope = "project";
            let note = rawNote;
            if (/^global\s+/i.test(rawNote)) {
              scope = "global";
              note = rawNote.replace(/^global\s+/i, "").trim();
            }
            const res = addMemoryEntry({
              text: note,
              scope,
              category: scope === "global" ? "preference" : "note",
              workspaceRoot,
            });
            if (!res.ok) {
              io.log(style.yellow(res.error));
              continue;
            }
            if (messages[0]?.role === "system") {
              messages[0].content = buildSystemPrompt(workspaceRoot, { autoMemory: config.autoMemory !== false });
            }
            io.log(style.green(`🧠 Memori ${scope === "global" ? "global" : "proyek"} disimpan: ${res.entry.text}`));
            continue;
          }
          case "/memory": {
            const rawArg = String(arg || "").trim();
            const refreshSys = () => {
              if (messages[0]?.role === "system") {
                messages[0].content = buildSystemPrompt(workspaceRoot, { autoMemory: config.autoMemory !== false });
              }
            };
            if (!rawArg || rawArg.toLowerCase() === "status" || rawArg.toLowerCase() === "list") {
              io.log(formatMemorySummary(workspaceRoot, { enabled: config.autoMemory !== false }));
              continue;
            }
            const parts = rawArg.split(/\s+/);
            const sub = parts[0].toLowerCase();
            const rest = rawArg.slice(parts[0].length).trim();
            if (sub === "on" || sub === "enable") {
              config.autoMemory = true;
              saveConfig({ autoMemory: true });
              refreshSys();
              io.log(style.green("🧠 Memori persisten otomatis diaktifkan."));
            } else if (sub === "off" || sub === "disable") {
              config.autoMemory = false;
              saveConfig({ autoMemory: false });
              refreshSys();
              io.log(style.yellow("Memori persisten otomatis dimatikan."));
            } else if (sub === "add" || sub === "save") {
              let scope = "project";
              let note = rest;
              if (/^global\s+/i.test(rest)) {
                scope = "global";
                note = rest.replace(/^global\s+/i, "").trim();
              }
              const res = addMemoryEntry({ text: note, scope, workspaceRoot });
              if (!res.ok) io.log(style.yellow(res.error));
              else {
                refreshSys();
                io.log(style.green(`🧠 Memori ${scope === "global" ? "global" : "proyek"} disimpan: ${res.entry.text}`));
              }
            } else if (sub === "del" || sub === "rm" || sub === "delete" || sub === "remove") {
              let scope = "project";
              let target = rest;
              if (/^global\s+/i.test(rest)) {
                scope = "global";
                target = rest.replace(/^global\s+/i, "").trim();
              } else if (/^project\s+/i.test(rest)) {
                target = rest.replace(/^project\s+/i, "").trim();
              }
              const isNum = /^\d+$/.test(target);
              const res = removeMemoryEntry({
                scope,
                index: isNum ? Number(target) : 0,
                query: isNum ? "" : target,
                workspaceRoot,
              });
              if (!res.ok) io.log(style.yellow(res.error));
              else {
                refreshSys();
                io.log(style.green(`Memori dihapus: ${res.removed.text}`));
              }
            } else if (sub === "clear" || sub === "reset") {
              const targetScope = ["project", "global", "all"].includes(rest.toLowerCase()) ? rest.toLowerCase() : "project";
              const res = clearMemoryScope({ scope: targetScope, workspaceRoot });
              refreshSys();
              io.log(style.green(`Memori (${targetScope}) dikosongkan (${res.clearedCount} catatan).`));
            } else {
              io.log(style.yellow("Gunakan: /memory [on|off|add|del|clear]"));
            }
            continue;
          }
          case "/context": {
            const parsed = parseContextSettingArg(arg);
            const fmtTok = (n) => (n >= 1_000_000 ? `${(n / 1_000_000).toFixed(1)}M` : `${Math.round(n / 1000)}K`);
            const printCtx = () => {
              const modelLimit = getModelContextLimit(config.model);
              const cap = getEffectiveAutoCompactCap(config.model, config.autoCompactTokenLimit);
              const ratio =
                Number(config.autoCompactThreshold) >= 0.5 && Number(config.autoCompactThreshold) <= 0.95
                  ? Number(config.autoCompactThreshold)
                  : DEFAULT_AUTO_COMPACT_THRESHOLD;
              const triggerAt = getAutoCompactTriggerTokens(config.model, ratio, config.autoCompactTokenLimit);
              const status = config.autoCompact !== false ? `AKTIF @${fmtTok(triggerAt)} (${Math.round(ratio * 100)}%)` : "NONAKTIF";
              io.log(style.cyan(`Konteks (${config.model}): cap ${fmtTok(cap)} (limit model ${fmtTok(modelLimit)}) · auto-compact ${status}`));
              io.log(style.dim("Ubah: /context 200k · /context 300k · /context 85% · /context off · /context reset"));
            };
            if (parsed.action === "invalid") {
              io.log(style.yellow(parsed.error));
            } else if (parsed.action === "status") {
              printCtx();
            } else if (parsed.action === "limit") {
              config.autoCompactTokenLimit = parsed.value;
              saveConfig({ autoCompactTokenLimit: parsed.value });
              io.log(style.green(`Batas konteks diset ke ${fmtTok(parsed.value)} dan disimpan.`));
              printCtx();
            } else if (parsed.action === "threshold") {
              config.autoCompactThreshold = parsed.value;
              saveConfig({ autoCompactThreshold: parsed.value });
              io.log(style.green(`Threshold auto-compact diset ke ${Math.round(parsed.value * 100)}% dan disimpan.`));
              printCtx();
            } else if (parsed.action === "toggle") {
              config.autoCompact = parsed.enabled;
              saveConfig({ autoCompact: parsed.enabled });
              io.log(style.green(parsed.enabled ? "Auto-compact diaktifkan." : "Auto-compact dimatikan."));
              printCtx();
            } else if (parsed.action === "reset") {
              config.autoCompactTokenLimit = 0;
              config.autoCompactThreshold = DEFAULT_AUTO_COMPACT_THRESHOLD;
              config.autoCompact = true;
              saveConfig({ autoCompactTokenLimit: 0, autoCompactThreshold: DEFAULT_AUTO_COMPACT_THRESHOLD, autoCompact: true });
              io.log(style.green(`Pengaturan konteks direset ke default (${fmtTok(DEFAULT_AUTO_COMPACT_TOKEN_CAP)}).`));
              printCtx();
            }
            continue;
          }
          case "/verbose":
            config.verbose = !config.verbose;
            io.log(
              config.verbose
                ? style.cyan("Mode VERBOSE aktif (tampilkan latency, token per step, argumen & output tool lengkap).")
                : style.dim("Mode VERBOSE dimatikan (tampilan ringkas).")
            );
            continue;
          case "/auto":
            config.autoApprove = !config.autoApprove;
            io.log(
              config.autoApprove
                ? style.yellow("Mode AUTO-APPROVE aktif (edit & command jalan otomatis).")
                : style.green("Mode SAFE aktif (konfirmasi [y/N] sebelum edit & command).")
            );
            continue;
          case "/thinking":
            config.showThinking = !config.showThinking;
            io.log(
              config.showThinking
                ? style.green("Tampilan thinking/reasoning model AKTIF.")
                : style.dim("Tampilan thinking/reasoning model DISEMBUNYIKAN.")
            );
            continue;
          case "/tokens": {
            const cachedNote =
              usageTotals.cached > 0
                ? `, cached=${usageTotals.cached} (hemat ${Math.round(usageTotals.cached * 0.5)} / -50%)`
                : "";
            io.log(
              `Pemakaian token sesi: prompt=${usageTotals.prompt}, completion=${usageTotals.completion}, total=${usageTotals.total}${cachedNote}`
            );
            continue;
          }
          case "/mcp": {
            const sub = arg.trim().toLowerCase();
            if (sub === "trust" || sub === "approve") {
              const ok = trustProjectMcp(workspaceRoot);
              if (!ok) {
                io.log(style.dim("Tidak ada konfigurasi MCP proyek (.mcp.json / .agentik/mcp.json) di workspace ini."));
                continue;
              }
              io.log(style.dim("Konfigurasi MCP proyek disetujui. Menghubungkan ulang MCP servers..."));
              await mcpManager.closeAll().catch(() => {});
              mcpManager = createMcpManager({ workspaceRoot, extraServers: config.mcpServers });
              const status = await mcpManager.connectAll();
              io.log(formatMcpStatusSummary(status));
              continue;
            }
            if (sub === "reload" || sub === "reconnect") {
              io.log(style.dim("Menghubungkan ulang MCP servers..."));
              await mcpManager.closeAll().catch(() => {});
              mcpManager = createMcpManager({ workspaceRoot, extraServers: config.mcpServers });
              const status = await mcpManager.connectAll();
              io.log(formatMcpStatusSummary(status));
              continue;
            }
            io.log(formatMcpStatusSummary(mcpManager.getStatus()));
            continue;
          }
          case "/diff":
            try {
              const diff = execSync("git diff --stat", { cwd: workspaceRoot, encoding: "utf8" });
              io.log(diff.trim() || "(belum ada perubahan git)");
            } catch {
              io.log("(bukan repositori git atau git tidak tersedia)");
            }
            continue;
          case "/clear":
            if (process.stdout.isTTY) process.stdout.write("\x1b[2J\x1b[H");
            io.log(style.dim("Layar dibersihkan — konteks percakapan masih aktif. Ketik /new untuk sesi baru."));
            continue;
          case "/new":
            messages.length = 1;
            pendingAttachments = [];
            usageTotals.prompt = 0;
            usageTotals.completion = 0;
            usageTotals.total = 0;
            usageTotals.cached = 0;
            io.log(style.dim("Sesi baru dimulai (konteks & token di-reset)."));
            continue;
          case "/update": {
            io.log(style.dim("Mengecek versi terbaru di npm..."));
            const info = await checkForUpdates({ force: true });
            if (info) {
              pendingUpdateInfo = null;
              io.log(style.yellow(formatUpdateNotice(info)));
              const details = formatUpdateDetails(info);
              if (details) io.log(style.dim(details));
              const res = await installLatestUpdateWithProgress({
      currentVersion: info.currentVersion || VERSION,
      targetVersion: info.latestVersion,
    });
              if (res.ok) {
                const meta = res.summary ? ` ${style.dim(`(${res.summary})`)}` : "";
                io.log(
                  `${style.green(
                    `[OK] Berhasil update ke Agentik Code v${info.latestVersion}! Tutup dan buka lagi acode untuk memakai versi baru.`
                  )}${meta}`
                );
              } else {
                io.error(
                  style.red(
                    `[FAIL] Update gagal (exit ${res.status})${res.error ? `: ${res.error}` : ""}. Coba jalankan manual: ${info.command}`
                  )
                );
              }
            } else {
              io.log(style.green(`Agentik Code v${VERSION} sudah versi terbaru (atau registry npm tidak terjangkau).`));
            }
            continue;
          }
          default:
            io.log(style.yellow(`Slash command tidak dikenal: ${cmd}. Ketik /help.`));
            continue;
        }
        if (!runAsPrompt) continue;
      }

      const queuedImages = pendingAttachments;
      pendingAttachments = [];
      const expanded = expandFileMentions(effectiveInput, workspaceRoot, queuedImages);
      if (expanded.warnings?.length > 0) {
        for (const w of expanded.warnings) io.log(style.yellow(`  ⚠ ${w}`));
      }
      if (expanded.attached.length > 0) {
        io.log(style.dim(`  📎 Melampirkan: ${expanded.attached.join(", ")}`));
      }
      messages.push({ role: "user", content: expanded.content });
      activeController = new AbortController();
      try {
        await runAgentTurn({
          workspaceRoot,
          messages,
          config,
          usageTotals,
          confirmAction,
          undoManager,
          mcpManager,
          signal: activeController.signal,
          io,
        });
      } catch (err) {
        io.error(style.red(`\nError: ${err.message}\n`));
      } finally {
        activeController = null;
        if (isInitTurn && messages.length > 0 && messages[0].role === "system") {
          messages[0].content = buildSystemPrompt(workspaceRoot, { autoMemory: config.autoMemory !== false });
        }
      }
    }
  } finally {
    await mcpManager.closeAll().catch(() => {});
    process.off("SIGINT", handleSigint);
    rl.close();
    if (pendingUpdateInfo) {
      io.log(style.yellow(`\n[i] ${formatUpdateNotice(pendingUpdateInfo)}`));
    }
  }

  return 0;
}

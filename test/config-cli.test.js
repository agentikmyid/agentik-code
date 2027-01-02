import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { createServer } from "node:http";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { maskApiKey, parseCliArgs, promptMaskedSecret, runCli, runDoctor, runLocalOnboardingWizard, runOnboardingWizard, verifyApiKey } from "../src/cli.js";
import { fetchAvailableModels } from "../src/client.js";
import { isLocalBaseUrl, loadSavedConfig, parseLocalCommandArgs, resolveModelAlias, resolveRuntimeConfig, saveConfig, VERSION } from "../src/config.js";

test("resolveModelAlias maps shortcuts to live verified models", () => {
  assert.equal(resolveModelAlias("fast"), "gemini-4-hydrogen");
  assert.equal(resolveModelAlias("think"), "gemini-4-hydrogen-thinking");
  assert.equal(resolveModelAlias("neon"), "gemini-4-neon");
  assert.equal(resolveModelAlias("pro"), "gemini-4-neon");
  assert.equal(resolveModelAlias("deep"), "gemini-4-neon-thinking");
  assert.equal(resolveModelAlias("deepseek"), "deepseek-v4.1-flash");
  assert.equal(resolveModelAlias("glm"), "glm-5.3");
});

test("saveConfig and loadSavedConfig persist settings cleanly", () => {
  const fakeHome = mkdtempSync(join(tmpdir(), "acode-home-"));
  try {
    saveConfig({ apiKey: "agtk_live_demo", model: "gemini-4-neon" }, fakeHome);
    const loaded = loadSavedConfig(fakeHome);
    assert.equal(loaded.apiKey, "agtk_live_demo");
    assert.equal(loaded.model, "gemini-4-neon");
  } finally {
    rmSync(fakeHome, { recursive: true, force: true });
  }
});

test("CLI arg parsing and models subcommand work cleanly", async () => {
  const parsed = parseCliArgs(["-m", "neon", "-y", "-p", "review kode ini"]);
  assert.equal(parsed.flags.model, "neon");
  assert.equal(parsed.flags.auto, true);
  assert.equal(parsed.flags.prompt, "review kode ini");

  const logs = [];
  const code = await runCli(["models"], {
    log: (m) => logs.push(m),
    error: () => {},
    write: () => {},
  });
  assert.equal(code, 0);
  assert.match(logs.join("\n"), /gemini-4-hydrogen/);
  assert.match(logs.join("\n"), /deepseek-v4\.1-flash/);
});

test("VERSION matches package.json single source of truth", () => {

  const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));

  assert.equal(VERSION, pkg.version);

});

test("maskApiKey and promptMaskedSecret mask TTY input, support paste, backspace, and Ctrl+C", async () => {
  assert.equal(maskApiKey("agtk_live_1234567890abcd"), "agtk_live_••••abcd");
  assert.equal(maskApiKey("sk-1234567890xyzw"), "sk-1••••xyzw");
  assert.equal(maskApiKey("12345"), "•••••");

  const makeFakeTty = () => {
    const input = new EventEmitter();
    input.isTTY = true;
    input.isRaw = false;
    input.setRawMode = (v) => {
      input.isRaw = Boolean(v);
    };
    input.resume = () => {};
    input.pause = () => {};
    let written = "";
    const output = {
      write: (s) => {
        written += s;
      },
      get text() {
        return written;
      },
    };
    return { input, output };
  };

  // Paste with bracketed paste + backspace + Enter
  const tty1 = makeFakeTty();
  const p1 = promptMaskedSecret("Key: ", tty1);
  tty1.input.emit("data", Buffer.from("\x1b[200~agtk_live_secret999X\x1b[201~"));
  tty1.input.emit("data", Buffer.from("\x7f")); // delete trailing X
  tty1.input.emit("data", Buffer.from("\r"));
  const res1 = await p1;
  assert.equal(res1, "agtk_live_secret999");
  assert.equal(tty1.input.isRaw, false);
  assert.doesNotMatch(tty1.output.text, /agtk_live_secret/);
  assert.match(tty1.output.text, /^Key: \*+\x08 \x08\n$/);

  // Ctrl+C cancels cleanly
  const tty2 = makeFakeTty();
  const p2 = promptMaskedSecret("Key: ", tty2);
  tty2.input.emit("data", Buffer.from("abc\x03"));
  const res2 = await p2;
  assert.equal(res2, "");
  assert.equal(tty2.input.isRaw, false);
});

test("/local provider presets, URL detection, config preservation, and keyless model discovery", async () => {
  assert.equal(isLocalBaseUrl("http://localhost:11434/v1"), true);
  assert.equal(isLocalBaseUrl("http://127.0.0.1:1234/v1"), true);
  assert.equal(isLocalBaseUrl("http://192.168.1.20:8080/v1"), true);
  assert.equal(isLocalBaseUrl("https://api.agentik.my.id/v1"), false);

  assert.deepEqual(parseLocalCommandArgs(""), { action: "status" });
  assert.deepEqual(parseLocalCommandArgs("off"), { action: "off" });
  const ollama = parseLocalCommandArgs("ollama qwen2.5-coder:7b");
  assert.equal(ollama.action, "enable");
  assert.equal(ollama.baseUrl, "http://127.0.0.1:11434/v1");
  assert.equal(ollama.model, "qwen2.5-coder:7b");
  assert.equal(ollama.apiKey, "ollama");

  const keyless = parseLocalCommandArgs("http://localhost:8080/v1 llama3 none");
  assert.equal(keyless.action, "enable");
  assert.equal(keyless.apiKey, "");
  assert.equal(keyless.model, "llama3");

  // Preserves Agentik cloud apiKey & model when toggling localProvider on/off
  const fakeHome = mkdtempSync(join(tmpdir(), "acode-local-"));
  try {
    saveConfig(
      {
        apiKey: "agtk_live_keepme",
        model: "gemini-4-neon",
        localProvider: {
          enabled: true,
          name: "Ollama",
          baseUrl: "http://127.0.0.1:11434/v1",
          apiKey: "",
          model: "qwen2.5-coder:7b",
        },
      },
      fakeHome
    );
    const localCfg = resolveRuntimeConfig({}, {}, fakeHome);
    assert.equal(localCfg.isLocal, true);
    assert.equal(localCfg.baseUrl, "http://127.0.0.1:11434/v1");
    assert.equal(localCfg.apiKey, "");
    assert.equal(localCfg.model, "qwen2.5-coder:7b");

    saveConfig({ localProvider: { enabled: false } }, fakeHome);
    const cloudCfg = resolveRuntimeConfig({}, {}, fakeHome);
    assert.equal(cloudCfg.isLocal, false);
    assert.equal(cloudCfg.apiKey, "agtk_live_keepme");
    assert.equal(cloudCfg.model, "gemini-4-neon");
  } finally {
    rmSync(fakeHome, { recursive: true, force: true });
  }

  // fetchAvailableModels works without API key on local server and omits Authorization header
  let seenAuth = "not-called";
  const server = createServer((req, res) => {
    seenAuth = req.headers.authorization || "";
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ data: [{ id: "qwen2.5-coder:7b" }, { id: "deepseek-r1:8b" }] }));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const port = server.address().port;
    const res = await fetchAvailableModels({
      baseUrl: `http://127.0.0.1:${port}/v1`,
      apiKey: "",
      isLocal: true,
      timeoutMs: 3000,
    });
    assert.equal(res.ok, true);
    assert.equal(seenAuth, "");
    assert.deepEqual(
      res.models.map((m) => m.id),
      ["qwen2.5-coder:7b", "deepseek-r1:8b"]
    );
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test("runDoctor checks runtime, git, local/cloud endpoint, MCP config, and npm update", async () => {
  const logs = [];
  const errs = [];
  const io = {
    log: (m) => logs.push(m),
    error: (m) => errs.push(m),
    write: () => {},
  };

  // Keyless local provider succeeds cleanly + reports MCP servers & update notice
  const localCode = await runDoctor(
    {
      isLocal: true,
      localName: "Ollama",
      baseUrl: "http://127.0.0.1:11434/v1",
      apiKey: "",
      model: "qwen2.5-coder:7b",
    },
    io,
    {
      fetchImpl: async () => ({ ok: true, status: 200 }),
      loadMcpServerConfigsImpl: () => ({ servers: { filesystem: { command: "npx" } }, sources: [".agentik/mcp.json"] }),
      checkForUpdatesImpl: async () => ({ currentVersion: VERSION, latestVersion: "9.9.9" }),
      spawnSyncImpl: () => ({ status: 0, stdout: "git version 2.47.0\n" }),
      nodeVersion: "v22.12.0",
      platform: "win32",
    }
  );
  assert.equal(localCode, 0);
  assert.equal(errs.length, 0);
  const out = logs.join("\n");
  assert.match(out, /Node v22\.12\.0/);
  assert.match(out, /git version 2\.47\.0/);
  assert.match(out, /Endpoint lokal/);
  assert.match(out, /MCP: 1 server terkonfigurasi \(filesystem\)/);
  assert.match(out, /Tersedia v9\.9\.9/);

  // Cloud endpoint error returns exit code 1
  const failLogs = [];
  const failErrs = [];
  const failCode = await runDoctor(
    {
      isLocal: false,
      baseUrl: "https://api.agentik.my.id/v1",
      apiKey: "agtk_live_invalid1234",
      model: "gemini-4-hydrogen",
    },
    { log: (m) => failLogs.push(m), error: (m) => failErrs.push(m), write: () => {} },
    {
      fetchImpl: async () => ({ ok: false, status: 403 }),
      loadMcpServerConfigsImpl: () => ({ servers: {}, sources: [] }),
      checkForUpdatesImpl: async () => null,
      spawnSyncImpl: () => ({ status: 1, stdout: "" }),
    }
  );
  assert.equal(failCode, 1);
  assert.match(failErrs.join("\n"), /HTTP 403/);
});

test("resolveRuntimeConfig resolves saved, env, and flag context-limit and autoCompact settings", () => {
  const home = mkdtempSync(join(tmpdir(), "acode-ctx-cfg-"));
  try {
    saveConfig({ autoCompactTokenLimit: 250_000, autoCompactThreshold: 0.85, autoCompact: false }, home);
    const fromSaved = resolveRuntimeConfig({}, {}, home);
    assert.equal(fromSaved.autoCompactTokenLimit, 250_000);
    assert.equal(fromSaved.autoCompactThreshold, 0.85);
    assert.equal(fromSaved.autoCompact, false);

    const fromEnv = resolveRuntimeConfig({}, { AGENTIK_CONTEXT_LIMIT: "300k", AGENTIK_COMPACT_THRESHOLD: "0.9" }, home);
    assert.equal(fromEnv.autoCompactTokenLimit, 300_000);
    assert.equal(fromEnv.autoCompactThreshold, 0.9);

    const { flags } = parseCliArgs(["--context-limit", "500k"]);
    const fromFlag = resolveRuntimeConfig(flags, {}, home);
    assert.equal(fromFlag.autoCompactTokenLimit, 500_000);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("resolveRuntimeConfig never forwards OPENAI_API_KEY to Agentik gateway or saved local providers", async () => {
  const { isAgentikBaseUrl } = await import("../src/config.js");
  assert.equal(isAgentikBaseUrl("https://api.agentik.my.id/v1"), true);
  assert.equal(isAgentikBaseUrl("https://agentik.my.id/v1"), true);
  assert.equal(isAgentikBaseUrl("https://api.openai.com/v1"), false);
  assert.equal(isAgentikBaseUrl("http://127.0.0.1:11434/v1"), false);

  const home = mkdtempSync(join(tmpdir(), "acode-openai-key-isolation-"));
  try {
    // Default Agentik gateway must never read OPENAI_API_KEY
    const defaultCfg = resolveRuntimeConfig({}, { OPENAI_API_KEY: "sk-third-party-secret" }, home);
    assert.equal(defaultCfg.baseUrl, "https://api.agentik.my.id/v1");
    assert.equal(defaultCfg.apiKey, "");

    // Even explicit --base-url or OPENAI_BASE_URL pointing to agentik.my.id must not read OPENAI_API_KEY
    const explicitAgentikCfg = resolveRuntimeConfig(
      {},
      { OPENAI_BASE_URL: "https://api.agentik.my.id/v1", OPENAI_API_KEY: "sk-third-party-secret" },
      home
    );
    assert.equal(explicitAgentikCfg.apiKey, "");

    // Explicit third-party base URL may use OPENAI_API_KEY
    const thirdPartyCfg = resolveRuntimeConfig(
      {},
      { OPENAI_BASE_URL: "https://api.openai.com/v1", OPENAI_API_KEY: "sk-third-party-secret" },
      home
    );
    assert.equal(thirdPartyCfg.baseUrl, "https://api.openai.com/v1");
    assert.equal(thirdPartyCfg.apiKey, "sk-third-party-secret");

    // Saved local provider must not forward OPENAI_API_KEY either
    saveConfig(
      { localProvider: { enabled: true, name: "Ollama", baseUrl: "http://127.0.0.1:11434/v1", model: "qwen2.5-coder:7b" } },
      home
    );
    const localCfg = resolveRuntimeConfig({}, { OPENAI_API_KEY: "sk-third-party-secret" }, home);
    assert.equal(localCfg.isLocal, true);
    assert.equal(localCfg.apiKey, "local");
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("runOnboardingWizard supports AI Lokal / Custom Endpoint with optional API key", async () => {
  const home = mkdtempSync(join(tmpdir(), "acode-onboard-local-"));
  try {
    const logs = [];
    const errors = [];
    const io = { log: (m) => logs.push(String(m)), error: (m) => errors.push(String(m)) };

    // 1. Choose [2] Local -> [5] Tambah Endpoint Custom -> URL -> skip API key (empty) -> pick model #2
    const answers = ["2", "5", "192.168.1.25:11434/v1/", "2"];
    const config = { baseUrl: "https://api.agentik.my.id/v1", apiKey: "", model: "gemini-4-hydrogen", isLocal: false };
    let probedArgs = null;

    const ok = await runOnboardingWizard(config, io, {
      ask: async () => answers.shift() ?? "",
      askSecret: async () => "",
      fetchModelsImpl: async (args) => {
        probedArgs = args;
        return {
          ok: true,
          models: [{ id: "llama3.1:8b" }, { id: "qwen2.5-coder:14b" }],
        };
      },
      saveConfigImpl: (patch) => saveConfig(patch, home),
      loadSavedConfigImpl: () => loadSavedConfig(home),
    });

    assert.equal(ok, true);
    assert.equal(errors.length, 0);
    assert.equal(config.isLocal, true);
    assert.equal(config.baseUrl, "http://192.168.1.25:11434/v1");
    assert.equal(config.apiKey, "");
    assert.equal(config.model, "qwen2.5-coder:14b");
    assert.equal(probedArgs.baseUrl, "http://192.168.1.25:11434/v1");
    assert.equal(probedArgs.apiKey, "");

    const saved = loadSavedConfig(home);
    assert.equal(saved.localProvider.enabled, true);
    assert.equal(saved.localProvider.baseUrl, "http://192.168.1.25:11434/v1");
    assert.equal(saved.localProvider.apiKey, "");
    assert.equal(saved.localProvider.model, "qwen2.5-coder:14b");

    // 2. Direct local wizard with optional API key + offline server manual model entry
    const directAnswers = ["https://my-vllm.example.com/v1", "deepseek-r1:14b"];
    const config2 = { baseUrl: "", apiKey: "", model: "", isLocal: false };
    const ok2 = await runLocalOnboardingWizard(config2, io, {
      ask: async () => directAnswers.shift() ?? "",
      askSecret: async () => "sk-custom-local-key",
      fetchModelsImpl: async () => ({ ok: false, models: [], error: "ECONNREFUSED" }),
      saveConfigImpl: (patch) => saveConfig(patch, home),
    });

    assert.equal(ok2, true);
    assert.equal(config2.isLocal, true);
    assert.equal(config2.baseUrl, "https://my-vllm.example.com/v1");
    assert.equal(config2.apiKey, "sk-custom-local-key");
    assert.equal(config2.model, "deepseek-r1:14b");

    // 3. Switching back to Agentik Cloud via onboarding disables localProvider.enabled
    const cloudAnswers = ["1", "2"];
    const ok3 = await runOnboardingWizard(config2, io, {
      ask: async () => cloudAnswers.shift() ?? "",
      askSecret: async () => "agtk_live_testkey12345",
      verifyApiKeyImpl: async () => ({ ok: true, status: 200 }),
      saveConfigImpl: (patch) => saveConfig(patch, home),
      loadSavedConfigImpl: () => loadSavedConfig(home),
    });

    assert.equal(ok3, true);
    assert.equal(config2.isLocal, false);
    assert.equal(config2.apiKey, "agtk_live_testkey12345");
    assert.equal(config2.model, "gemini-4-neon");
    assert.equal(loadSavedConfig(home).localProvider.enabled, false);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("verifyApiKey & runOnboardingWizard build initial model choices from live /v1/models of API key", async () => {
  const home = mkdtempSync(join(tmpdir(), "agentik-live-wizard-"));
  try {
    const check = await verifyApiKey("https://api.agentik.my.id/v1", "agtk_live_gemini_only", async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        data: [
          { id: "gemini-4-hydrogen", context_length: 1000000 },
          { id: "gemini-4-hydrogen-thinking", context_length: 1000000 },
        ],
      }),
    }));
    assert.equal(check.ok, true);
    assert.deepEqual(
      check.models.map((m) => m.id),
      ["gemini-4-hydrogen", "gemini-4-hydrogen-thinking"]
    );

    const logs = [];
    const io = { log: (m) => logs.push(String(m)), error: (m) => logs.push(String(m)) };
    const config = { baseUrl: "https://api.agentik.my.id/v1", apiKey: "", model: "gemini-4-hydrogen", isLocal: false };
    const answers = ["1", "2"];
    const ok = await runOnboardingWizard(config, io, {
      ask: async () => answers.shift() ?? "",
      askSecret: async () => "agtk_live_gemini_only",
      verifyApiKeyImpl: async () => check,
      saveConfigImpl: (patch) => saveConfig(patch, home),
      loadSavedConfigImpl: () => loadSavedConfig(home),
    });

    assert.equal(ok, true);
    assert.equal(config.model, "gemini-4-hydrogen-thinking");
    const joined = logs.join("\n");
    assert.match(joined, /gemini-4-hydrogen-thinking/);
    assert.doesNotMatch(joined, /deepseek-v4\.1-flash/);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("resolveRuntimeConfig defaults maxSteps to 100 and supports 0 / unlimited via flag, env, and saved config", async () => {
  const { DEFAULT_MAX_STEPS } = await import("../src/config.js");
  assert.equal(DEFAULT_MAX_STEPS, 100);

  const home = mkdtempSync(join(tmpdir(), "acode-maxsteps-"));
  try {
    assert.equal(resolveRuntimeConfig({}, {}, home).maxSteps, 100);
    assert.equal(resolveRuntimeConfig({ "max-steps": "0" }, {}, home).maxSteps, 0);
    assert.equal(resolveRuntimeConfig({ "max-steps": "unlimited" }, {}, home).maxSteps, 0);
    assert.equal(resolveRuntimeConfig({}, { AGENTIK_MAX_STEPS: "0" }, home).maxSteps, 0);
    assert.equal(resolveRuntimeConfig({ "max-steps": "25" }, { AGENTIK_MAX_STEPS: "0" }, home).maxSteps, 25);

    saveConfig({ maxSteps: 0 }, home);
    assert.equal(resolveRuntimeConfig({}, {}, home).maxSteps, 0);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});


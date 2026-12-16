import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { parseCliArgs, runCli } from "../src/cli.js";
import { loadSavedConfig, resolveModelAlias, resolveRuntimeConfig, saveConfig, VERSION } from "../src/config.js";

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

import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { maskApiKey, parseCliArgs, promptMaskedSecret, runCli } from "../src/cli.js";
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

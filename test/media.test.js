import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { CLIENT_IDENTITY_HEADERS } from "../src/client.js";
import { VERSION } from "../src/config.js";
import {
  createStreamImageFilter,
  ensureGitExcludeEntry,
  extractAndSaveInlineImages,
  findLatestGeneratedImage,
  openFileInOsViewer,
  stripInlineBase64Images,
} from "../src/media.js";
import { sanitizeMessagesForPersistence } from "../src/session.js";

const FAKE_PNG_BYTES = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  Buffer.alloc(320, 0xab),
]);
const FAKE_PNG_B64 = FAKE_PNG_BYTES.toString("base64");

test("createStreamImageFilter suppresses split base64 image chunks and preserves surrounding text", () => {
  const filter = createStreamImageFilter();
  const full = `Ini logonya bro:\n\n![image](data:image/png;base64,${FAKE_PNG_B64})\n\nSemoga cocok!`;
  let emitted = "";
  for (let i = 0; i < full.length; i += 19) {
    emitted += filter.push(full.slice(i, i + 19));
  }
  emitted += filter.flush();

  assert.equal(filter.suppressedCount, 1);
  assert.ok(emitted.includes("Ini logonya bro:"));
  assert.ok(emitted.includes("Menerima gambar #1"));
  assert.ok(emitted.includes("Semoga cocok!"));
  assert.ok(!emitted.includes(FAKE_PNG_B64.slice(0, 40)), "raw base64 must never leak to terminal");
});

test("createStreamImageFilter leaves normal markdown links untouched", () => {
  const filter = createStreamImageFilter();
  const full = "Lihat contoh ![logo](https://example.com/logo.png) dan kode `data:text/plain` biasa.";
  let emitted = "";
  for (let i = 0; i < full.length; i += 13) {
    emitted += filter.push(full.slice(i, i + 13));
  }
  emitted += filter.flush();

  assert.equal(filter.suppressedCount, 0);
  assert.equal(emitted, full);
});

test("extractAndSaveInlineImages saves PNG to generated-images/ and cleans text", () => {
  const ws = mkdtempSync(join(tmpdir(), "acode-media-"));
  try {
    const raw = `Hasil logo:\n![logo](data:image/png;base64,${FAKE_PNG_B64})\nSelesai.`;
    const res = extractAndSaveInlineImages(raw, ws, { now: new Date(2027, 0, 2, 19, 5, 30) });

    assert.equal(res.savedImages.length, 1);
    const img = res.savedImages[0];
    assert.equal(img.relativePath, "generated-images/img-20270102-190530.png");
    assert.equal(img.bytes, FAKE_PNG_BYTES.length);
    assert.ok(existsSync(img.path));
    assert.deepEqual(readFileSync(img.path), FAKE_PNG_BYTES);

    assert.ok(res.text.includes("Hasil logo:"));
    assert.ok(res.text.includes("generated-images/img-20270102-190530.png"));
    assert.ok(res.text.includes("Selesai."));
    assert.ok(!res.text.includes("data:image/png;base64"));
  } finally {
    rmSync(ws, { recursive: true, force: true });
  }
});

test("sanitizeMessagesForPersistence strips stray inline base64 strings from assistant messages", () => {
  const raw = `Teks ![image](data:image/png;base64,${FAKE_PNG_B64}) akhir`;
  const cleaned = stripInlineBase64Images(raw);
  assert.ok(!cleaned.includes(FAKE_PNG_B64.slice(0, 20)));

  const sanitized = sanitizeMessagesForPersistence([
    { role: "user", content: "buat logo" },
    { role: "assistant", content: raw },
  ]);
  assert.equal(sanitized[0].content, "buat logo");
  assert.ok(!sanitized[1].content.includes("base64,"));
});

test("ensureGitExcludeEntry adds generated-images/ once to .git/info/exclude and findLatestGeneratedImage + openFileInOsViewer work", () => {
  const ws = mkdtempSync(join(tmpdir(), "acode-media-git-"));
  try {
    const gitInfo = join(ws, ".git", "info");
    mkdirSync(gitInfo, { recursive: true });
    assert.equal(ensureGitExcludeEntry(ws, "generated-images/"), true);
    assert.equal(ensureGitExcludeEntry(ws, "generated-images/"), false);
    const exc = readFileSync(join(gitInfo, "exclude"), "utf8");
    assert.equal(exc.split(/\r?\n/).filter((l) => l.trim() === "generated-images/").length, 1);

    const res = extractAndSaveInlineImages(`![a](data:image/png;base64,${FAKE_PNG_B64})`, ws, {
      now: new Date(2027, 0, 2, 19, 10, 0),
    });
    assert.equal(res.savedImages.length, 1);
    const latest = findLatestGeneratedImage(ws);
    assert.ok(latest);
    assert.equal(latest.relativePath, "generated-images/img-20270102-191000.png");

    let called = null;
    const opened = openFileInOsViewer(latest.full, {
      platform: "win32",
      spawnImpl: (cmd, args) => {
        called = { cmd, args };
        return { unref() {} };
      },
    });
    assert.equal(opened.ok, true);
    assert.equal(called.cmd, "cmd.exe");
    assert.deepEqual(called.args.slice(0, 3), ["/c", "start", ""]);
  } finally {
    rmSync(ws, { recursive: true, force: true });
  }
});

test("CLIENT_IDENTITY_HEADERS exposes standard User-Agent, X-Title, and HTTP-Referer", () => {
  assert.equal(CLIENT_IDENTITY_HEADERS["User-Agent"], `agentik-code/${VERSION}`);
  assert.equal(CLIENT_IDENTITY_HEADERS["X-Title"], "AgentikCode");
  assert.equal(CLIENT_IDENTITY_HEADERS["HTTP-Referer"], "https://agentik.my.id");
});

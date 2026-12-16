import assert from "node:assert/strict";
import test from "node:test";
import { getAtMentionContext, renderTuiFrame, resolveSlashEnter } from "../src/tui/app.js";
import { createInputParser } from "../src/tui/input.js";
import { renderMarkdownLines, stripAnsi, truncateVisible, visibleWidth, wrapPlainText } from "../src/tui/text.js";

test("TUI text utilities handle ANSI, emoji width, wrapping, and markdown", () => {
  assert.equal(stripAnsi("\x1b[36mhello\x1b[0m"), "hello");
  assert.equal(visibleWidth("⚡ hi"), 5);
  assert.equal(visibleWidth(truncateVisible("abcdefghij", 5)), 5);

  const wrapped = wrapPlainText("satu dua tiga empat lima", 10);
  assert.ok(wrapped.length >= 2);
  for (const line of wrapped) {
    assert.ok(visibleWidth(line) <= 10);
  }

  const md = renderMarkdownLines("# Judul\n- item **penting** dengan `kode`\n```js\nconst x = 1;\n```", 60);
  const plainMd = md.map(stripAnsi).join("\n");
  assert.match(plainMd, /Judul/);
  assert.match(plainMd, /■ item penting dengan  kode/);
  assert.match(plainMd, /┌─ ■ js/);
  assert.match(plainMd, /const x = 1;/);
});

test("TUI input parser handles keys, mouse wheel, and multi-chunk bracketed paste", () => {
  const parse = createInputParser();
  const keyEvents = parse("\x1b[A\x1b[5~\x10\x0a\x1b[<64;10;5M\x1b[<65;10;5M");
  assert.deepEqual(
    keyEvents.map((e) => (e.type === "mouse" ? e.action : `${e.ctrl ? "ctrl+" : ""}${e.name}`)),
    ["up", "pageup", "ctrl+p", "ctrl+j", "wheel_up", "wheel_down"]
  );

  // Bracketed paste split across two chunks
  const p1 = parse("\x1b[200~baris 1\r\n");
  assert.equal(p1.length, 0);
  const p2 = parse("baris 2\x1b[201~");
  assert.deepEqual(p2, [{ type: "paste", text: "baris 1\nbaris 2" }]);
});

test("TUI renderTuiFrame renders welcome, timeline cards, approval bar, and model picker modal", () => {
  const baseState = {
    workspaceName: "agentik-code",
    gitBranch: "main",
    config: { model: "gemini-4-hydrogen", autoApprove: false, showThinking: true },
    usageTotals: { prompt: 100, completion: 50, total: 150 },
    timeline: [],
    input: "",
    cursor: 0,
    scrollOffset: 0,
    busy: false,
    busyStartedAt: 0,
    statusText: "",
    spinnerFrame: 0,
    modal: null,
    modalIdx: 0,
    slashIdx: 0,
    pendingConfirm: null,
    toast: "",
  };

  // Welcome screen (Command Center Crest + Deck)
  const welcome = renderTuiFrame(baseState, 96, 26);
  const welcomePlain = stripAnsi(welcome.frame);
  assert.match(welcomePlain, /AGENTIK CODE/);
  assert.match(welcomePlain, /▄▀█ █▀▀ █▀▀/);
  assert.match(welcomePlain, /gemini-4-hydrogen/);
  assert.ok(welcome.cursor && welcome.cursor.row > 0 && welcome.cursor.col >= 5);

  // Active timeline + tool diff card + inline approval bar
  const activeState = {
    ...baseState,
    timeline: [
      { kind: "user", text: "perbaiki bug" },
      { kind: "assistant", reasoning: "cek file dulu", text: "Baik, saya ubah `app.js`." },
      {
        kind: "tool",
        id: "t1",
        name: "edit_file",
        args: { path: "app.js", target: "old", replacement: "new" },
        summary: "edit_file(app.js)",
        status: "confirm",
        preview: "",
      },
    ],
    pendingConfirm: {
      toolName: "edit_file",
      args: { path: "app.js" },
      summary: "edit_file(app.js)",
      selectedIdx: 2,
    },
  };
  const confirmFrame = renderTuiFrame(activeState, 96, 26);
  const confirmPlain = stripAnsi(confirmFrame.frame);
  assert.match(confirmPlain, /KONFIRMASI: EDIT_FILE/);
  assert.match(confirmPlain, /\[Y\] IZINKAN/);
  assert.match(confirmPlain, /»\s+\[A\] ALWAYS/);
  assert.equal(confirmFrame.cursor, null);

  // Model picker modal
  const modalFrame = renderTuiFrame({ ...baseState, modal: "models", modalIdx: 2 }, 96, 26);
  const modalPlain = stripAnsi(modalFrame.frame);
  assert.match(modalPlain, /MODEL PICKER/);
  assert.match(modalPlain, /gemini-4-neon/);
  assert.equal(modalFrame.cursor, null);
});

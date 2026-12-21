import { parseSseStream } from "../src/client.js";
import assert from "node:assert/strict";
import { PassThrough } from "node:stream";
import test from "node:test";
import React from "react";
import { render as renderInk } from "ink-testing-library";
import {
  AgentikTuiApp,
  buildTrajectoryItems,
  createMouseFilteringStdin,
  extractCopyTarget,
  getAtMentionContext,
  getModelContextLimit,
  renderTuiFrame,
  resolveSlashEnter,
} from "../src/tui/app.js";
import { formatElapsed } from "../src/tui/constants.js";
import { getInkIcons, getInkPalette, resolveIconMode, resolveThemeName, THEME_PRESETS } from "../src/tui/ink/theme.js";
import { resolveRenderRows } from "../src/tui/ink/App.js";
import { getToolVisualMeta } from "../src/tui/ink/Timeline.js";
import { createInputParser } from "../src/tui/input.js";
import {
  charWidth,
  createTheme,
  detectColorMode,
  expandTabs,
  padVisible,
  renderMarkdownLines,
  stripAnsi,
  truncateVisible,
  visibleWidth,
  wrapPlainText,
} from "../src/tui/text.js";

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
  assert.match(plainMd, /• item penting dengan kode/);
  assert.match(plainMd, /┌─ js/);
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

test("TUI text utilities normalize tabs, Unicode width, color fallbacks, and rich Markdown", () => {
  // 1.2 Tab normalization & Unicode width
  assert.equal(charWidth("\t"), 2);
  assert.equal(expandTabs("a\tb"), "a  b");
  assert.equal(visibleWidth("\tindented"), 10);
  assert.equal(stripAnsi(padVisible("\thi", 6)), "  hi  ");
  assert.equal(charWidth("⏭"), 2);
  assert.equal(charWidth("\uFE0F"), 0);

  // 1.4 Color mode detection & fallback themes
  assert.equal(detectColorMode({ NO_COLOR: "1" }), "none");
  assert.equal(detectColorMode({ AGENTIK_COLOR_MODE: "basic" }), "basic");
  assert.equal(detectColorMode({ COLORTERM: "truecolor" }), "truecolor");
  assert.equal(createTheme("none").gold, "");
  assert.equal(createTheme("basic").gold, "\x1b[33m");

  // 1.1 Rich Markdown: table, numbered list hanging indent, blockquote, divider, italic, link
  const richMd = [
    "| Fitur | Status |",
    "| :--- | ---: |",
    "| Tabel | **OK** |",
    "| *Italic* | [Docs](https://agentik.my.id) |",
    "",
    "---",
    "",
    "> Catatan penting untuk *developer*",
    "",
    "1. Item bernomor pertama yang cukup panjang untuk memastikan hanging indent rapi di baris kedua",
  ].join("\n");

  const rendered = renderMarkdownLines(richMd, 46);
  const plainLines = rendered.map(stripAnsi);
  const plainAll = plainLines.join("\n");

  assert.match(plainAll, /┌─+┬─+┐/);
  assert.match(plainAll, /│ Fitur\s+│\s+Status │/);
  assert.match(plainAll, /└─+┴─+┘/);
  assert.match(plainAll, /─{40,}/);
  assert.match(plainAll, /│ Catatan penting untuk developer/);
  assert.match(plainAll, /Docs \(https:\/\/agentik\.my\.id\)/);

  const numberedIdx = plainLines.findIndex((l) => l.startsWith("1. Item bernomor"));
  assert.ok(numberedIdx >= 0);
  assert.ok(plainLines[numberedIdx + 1]?.startsWith("   "), "Numbered list continuation should have hanging indent");

  for (const line of plainLines) {
    assert.ok(visibleWidth(line) <= 46, `Line exceeded width 46: ${line}`);
  }
});

test("TUI supports /copy extraction, assistant header, unread banner, full diff expand, narrow indicator, and onboarding", () => {
  // 2.1 extractCopyTarget (full response & code block)
  const timeline = [
    { kind: "user", text: "buat fungsi" },
    {
      kind: "assistant",
      model: "gemini-4-neon",
      text: "Ini contohnya:\n```js\nconst a = 1;\n```\nDan ini final:\n```js\nconst b = 2;\n```",
    },
  ];
  assert.equal(extractCopyTarget(timeline, "code")?.text, "const b = 2;");
  assert.equal(extractCopyTarget(timeline, "code")?.kind, "code");
  assert.match(extractCopyTarget(timeline, "all")?.text || "", /Ini contohnya/);
  assert.equal(resolveSlashEnter("/cop", 0), "/copy");
  assert.equal(getAtMentionContext("cek @src/app", 12)?.query, "src/app");

  // 2.2 Ctrl+Down and End parsing
  const parse = createInputParser();
  const navEvents = parse("\x1b[1;5B\x1b[F");
  assert.deepEqual(
    navEvents.map((e) => `${e.ctrl ? "ctrl+" : ""}${e.name}`),
    ["ctrl+down", "end"]
  );

  // 2.5 Welcome onboarding + 1.4 narrow sidebar indicator + 2.4 multiline prompt hint
  const baseState = {
    workspaceName: "agentik-code",
    gitBranch: "main",
    sidebarOpen: true,
    config: { model: "gemini-4-neon", autoApprove: false, showThinking: true },
    usageTotals: { prompt: 10, completion: 20, total: 30 },
    timeline: [],
    input: "",
    cursor: 0,
    scrollOffset: 0,
    hasUnreadBelow: false,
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
  const narrowWelcome = stripAnsi(renderTuiFrame(baseState, 96, 28).frame);
  assert.match(narrowWelcome, /Ctrl\+B/);
  assert.match(narrowWelcome, /Ctrl\+Y/);
  assert.match(narrowWelcome, /Shift\+Drag/);
  assert.match(narrowWelcome, /Sidebar auto-hide \(<104 kol\)/);
  assert.match(narrowWelcome, /Shift\+Enter \/ Ctrl\+J baris baru/);

  // 1.3 Minimal inline user/assistant markers (❯ / ●) + 2.2 Unread banner when scrolled up
  const scrolledPlain = stripAnsi(
    renderTuiFrame(
      {
        ...baseState,
        timeline,
        scrollOffset: 2,
        hasUnreadBelow: true,
      },
      110,
      28
    ).frame
  );
  assert.match(scrolledPlain, /❯ buat fungsi/);
  assert.match(scrolledPlain, /● Ini contohnya:/);
  assert.doesNotMatch(scrolledPlain, /▸ YOU|■ ASSISTANT/);
  assert.match(scrolledPlain, /↓ Ada pesan baru · tekan End \/ Ctrl\+↓/);

  // 2.3 Full diff expand in SAFE confirmation mode
  const longOld = Array.from({ length: 18 }, (_, i) => `old_line_${i + 1}`).join("\n");
  const longNew = Array.from({ length: 18 }, (_, i) => `new_line_${i + 1}`).join("\n");
  const diffState = {
    ...baseState,
    timeline: [
      {
        kind: "tool",
        id: "t-diff",
        name: "edit_file",
        args: { path: "big.js", target: longOld, replacement: longNew },
        summary: "edit_file(big.js)",
        status: "confirm",
        preview: "",
      },
    ],
    pendingConfirm: {
      toolId: "t-diff",
      toolName: "edit_file",
      args: { path: "big.js" },
      summary: "edit_file(big.js)",
      selectedIdx: 0,
      showFullDiff: false,
    },
  };
  const compactDiffPlain = stripAnsi(renderTuiFrame(diffState, 110, 48).frame);
  assert.match(compactDiffPlain, /\[D\] DIFF PENUH/);
  assert.match(compactDiffPlain, /baris lama lainnya/);

  const expandedDiffPlain = stripAnsi(
    renderTuiFrame(
      {
        ...diffState,
        pendingConfirm: { ...diffState.pendingConfirm, showFullDiff: true },
      },
      110,
      60
    ).frame
  );
  assert.match(expandedDiffPlain, /\[D\] RINGKAS DIFF/);
  assert.match(expandedDiffPlain, /old_line_18/);
  assert.match(expandedDiffPlain, /new_line_18/);
});

test("TUI fixes context gauge, clarifies sidebar token labels, and supports Trajectory Inspector & /collapse", () => {
  // 1.3 Model context limits
  assert.equal(getModelContextLimit("gemini-4-neon"), 1_000_000);
  assert.equal(getModelContextLimit("deepseek-v4.1-flash"), 1_000_000);
  assert.equal(getModelContextLimit("custom-unknown-model"), 200_000);

  const timeline = [
    { kind: "user", text: "Audit bug context gauge" },
    {
      kind: "assistant",
      model: "gemini-4-neon",
      reasoning: "Cek renderSidebarLines baris 466\ndan periksa usageTotals.",
      text: "Saya temukan bug di rumus Ctx.",
      telemetry: { step: 1, model: "gemini-4-neon", durationMs: 420, usage: { prompt_tokens: 50000, completion_tokens: 1200 } },
    },
    {
      kind: "tool",
      id: "t-read",
      name: "read_file",
      args: { path: "src/tui/render.js" },
      summary: "read_file(src/tui/render.js)",
      status: "ok",
      preview: "baris 1\nbaris 2\nbaris 3",
      durationMs: 35,
    },
  ];

  // 2.6 buildTrajectoryItems structure
  const traj = buildTrajectoryItems(timeline);
  assert.equal(traj.length, 4);
  assert.deepEqual(
    traj.map((t) => t.kind),
    ["turn", "thinking", "assistant", "tool"]
  );
  assert.equal(traj[3].icon, "✓");
  assert.equal(traj[3].durationMs, 35);

  // 1.3 Context bar uses lastPromptTokens against effective 150k auto-compact cap (50k / 150k = 33%, NOT 100% from cumulative 673k)
  // 1.4 Token label uses explicit ↑in ↓out arrows
  // 2.6.2 Live mini-trajectory in right sidebar
  const baseState = {
    workspaceName: "agentik-code",
    gitBranch: "main",
    workspaceFiles: ["AGENTS.md", "src/index.js"],
    gitChangedFiles: ["M agentik-code/src/tui/ink/Timeline.js", "?? newfile.js"],
    sidebarOpen: true,
    config: { model: "gemini-4-neon", autoApprove: false, showThinking: true, verbose: true },
    usageTotals: { prompt: 661000, completion: 12000, total: 673000 },
    lastPromptTokens: 50000,
    collapsedBlocks: false,
    trajectoryPeek: false,
    timeline,
    input: "",
    cursor: 0,
    scrollOffset: 0,
    hasUnreadBelow: false,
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

  const wideResult = renderTuiFrame(baseState, 120, 34);
  const widePlain = stripAnsi(wideResult.frame);
  assert.match(widePlain, /673\.0k \(in 661\.0k out 12\.0k\)/);
  assert.match(widePlain, /Ctx\s+[█░]+\s+33%/);
  assert.doesNotMatch(widePlain, /Ctx\s+[█░]+\s+100%/);
  assert.match(widePlain, /50\.0k\/150\.0k · auto @120\.0k/);
  assert.match(widePlain, /AGENTS\.md ✓/);
  assert.match(widePlain, /VERBOSE/);
  assert.match(widePlain, /Timeline\.js/);
  assert.match(widePlain, /\^B hide · \^T traj \(4\)/);
  assert.doesNotMatch(widePlain, /■ TRAJECTORY/);
  assert.match(widePlain, /newfile\.js/);
  assert.ok(wideResult.entryLineOffsets instanceof Map && wideResult.entryLineOffsets.has(2));

  // 2.6.1 Trajectory Inspector modal + Space peek detail
  const modalPlain = stripAnsi(
    renderTuiFrame(
      { ...baseState, modal: "trajectory", modalIdx: 3, trajectoryPeek: true },
      120,
      34
    ).frame
  );
  assert.match(modalPlain, /TRAJECTORY INSPECTOR · 4 LANGKAH/);
  assert.match(modalPlain, /read_file\(src\/tui\/render\.js\)/);
  assert.match(modalPlain, /■ DETAIL:/);
  assert.match(modalPlain, /args: \{"path":"src\/tui\/render\.js"\}/);

  // 2.6.3 Collapsible thinking & completed tool blocks
  const collapsedPlain = stripAnsi(
    renderTuiFrame({ ...baseState, collapsedBlocks: true }, 120, 34).frame
  );
  assert.match(collapsedPlain, /▸ THINKING \(2 baris diringkas/);
  assert.match(collapsedPlain, /✓ read_file\(src\/tui\/render\.js\) \(35 ms\) · ringkas/);
  assert.equal(resolveSlashEnter("/traj", 0), "/trajectory");
  assert.equal(resolveSlashEnter("/coll", 0), "/collapse");
});

test("Ink TUI interactive keyboard navigation opens Model Picker, types text, and toggles Help modal", async () => {
  const config = { model: "gemini-4-hydrogen", autoApprove: false, showThinking: true, verbose: false };
  const usageTotals = { prompt: 0, completion: 0, total: 0 };
  const instance = renderInk(
    React.createElement(AgentikTuiApp, {
      workspaceRoot: process.cwd(),
      config,
      usageTotals,
    })
  );
  const waitTick = () => new Promise((r) => setTimeout(r, 35));
  try {
    await waitTick();
    assert.match(stripAnsi(instance.lastFrame()), /AGENTIK CODE/);

    // Ctrl+P opens Model Picker
    instance.stdin.write("\x10");
    await waitTick();
    assert.match(stripAnsi(instance.lastFrame()), /MODEL PICKER/);

    // Escape closes Model Picker
    instance.stdin.write("\x1b");
    await waitTick();
    assert.doesNotMatch(stripAnsi(instance.lastFrame()), /MODEL PICKER/);

    // Typing /help shows slash popup, Enter opens Help modal
    instance.stdin.write("/help");
    await waitTick();
    assert.match(stripAnsi(instance.lastFrame()), /\/help/);
    instance.stdin.write("\r");
    await waitTick();
    assert.match(stripAnsi(instance.lastFrame()), /BANTUAN & SHORTCUT AGENTIK CODE/);
  } finally {
    instance.unmount();
  }
});

test("TUI mouse wheel filtering proxy, visual scrollbar, and scroll banner work cleanly", async () => {
  const raw = new PassThrough();
  const wheelEvents = [];
  const pointerEvents = [];
  const forwarded = [];
  const { stdin, cleanup } = createMouseFilteringStdin(
    raw,
    (dir) => wheelEvents.push(dir),
    (ev) => pointerEvents.push(ev)
  );
  stdin.on("data", (buf) => forwarded.push(buf.toString("utf8")));

  // Mixed keyboard text + SGR wheel up + wheel down + split sequence + left click/drag/release
  raw.write("ab\x1b[<64;12;5Mcd\x1b[<65;12;5M");
  raw.write("\x1b[<64;10");
  raw.write(";8M\x1b[<0;98;5M\x1b[<32;98;10M\x1b[<0;98;10mef");
  cleanup();

  assert.deepEqual(wheelEvents, ["up", "down", "up"]);
  assert.deepEqual(pointerEvents, [
    { action: "down", x: 98, y: 5 },
    { action: "drag", x: 98, y: 10 },
    { action: "up", x: 98, y: 10 },
  ]);
  assert.equal(forwarded.join(""), "abcdef");

  // On a real TTY stream, data listener must wait until setRawMode(true) is called
  const ttyRaw = new PassThrough();
  const order = [];
  ttyRaw.isTTY = true;
  ttyRaw.isRaw = false;
  ttyRaw.setRawMode = (mode) => {
    order.push(`raw:${mode}`);
    ttyRaw.isRaw = mode;
    return ttyRaw;
  };
  const origOn = ttyRaw.on.bind(ttyRaw);
  ttyRaw.on = (ev, fn) => {
    if (ev === "data") order.push("attach:data");
    return origOn(ev, fn);
  };
  const ttyForwarded = [];
  const ttyProxy = createMouseFilteringStdin(ttyRaw, () => {});
  ttyProxy.stdin.on("data", (buf) => ttyForwarded.push(buf.toString("utf8")));
  assert.deepEqual(order, []);
  ttyProxy.stdin.setRawMode(true);
  ttyRaw.write("ok");
  ttyProxy.stdin.setRawMode(false);
  ttyProxy.cleanup();
  assert.deepEqual(order, ["raw:true", "attach:data", "raw:false"]);
  assert.equal(ttyForwarded.join(""), "ok");

  // Visual scrollbar & scroll percentage banner appear when timeline overflows and scrollOffset > 0
  const longTimeline = Array.from({ length: 20 }, (_, i) => ({
    kind: "assistant",
    text: `Baris respons ke-${i + 1} untuk menguji scrollbar visual.`,
  }));
  const rendered = renderTuiFrame(
    {
      workspaceName: "demo",
      gitBranch: "main",
      workspaceFiles: [],
      gitChangedFiles: [],
      undoCount: 0,
      sidebarOpen: false,
      config: { model: "gemini-4-hydrogen", autoApprove: false, showThinking: true, verbose: false },
      usageTotals: { prompt: 0, completion: 0, total: 0 },
      timeline: longTimeline,
      input: "",
      cursor: 0,
      scrollOffset: 5,
      hasUnreadBelow: false,
      busy: false,
      busyStartedAt: 0,
      statusText: "",
      spinnerFrame: 0,
      modal: null,
      modalIdx: 0,
      sessionList: [],
      slashIdx: 0,
      fileIdx: 0,
      pendingConfirm: null,
      toast: "",
    },
    100,
    20
  );
  assert.ok(rendered.maxScroll > 0);
  const plain = stripAnsi(rendered.frame);
  assert.match(plain, /┃/);
  assert.match(plain, /↕ Scroll \d+%/);

  // ConfirmBar & Header stay single-line and unbroken on narrow 80-col terminals with multi-line summaries
  const confirmRendered = renderTuiFrame(
    {
      workspaceName: "demo",
      gitBranch: "main",
      workspaceFiles: [],
      gitChangedFiles: [],
      undoCount: 0,
      sidebarOpen: true,
      config: { model: "gemini-4-neon", autoApprove: false, showThinking: true, verbose: false },
      usageTotals: { prompt: 100, completion: 50, total: 150 },
      timeline: [
        {
          kind: "tool",
          id: "t1",
          name: "run_command",
          status: "confirm",
          summary: "npm install express cors dotenv helmet\n&& node server.js --port=3000",
        },
      ],
      input: "",
      cursor: 0,
      scrollOffset: 0,
      hasUnreadBelow: false,
      busy: true,
      busyStartedAt: Date.now(),
      statusText: "Menunggu izin",
      spinnerFrame: 0,
      modal: null,
      modalIdx: 0,
      sessionList: [],
      slashIdx: 0,
      fileIdx: 0,
      pendingConfirm: {
        toolId: "t1",
        toolName: "run_command",
        summary: "npm install express cors dotenv helmet\n&& node server.js --port=3000",
        selectedIdx: 0,
        showFullDiff: false,
      },
      toast: "",
    },
    80,
    24
  );
  const confirmPlain = stripAnsi(confirmRendered.frame);
  assert.match(confirmPlain, /■ KONFIRMASI: RUN_COMMAND — /);
  assert.match(confirmPlain, /» \[Y\] IZINKAN/);
  assert.match(confirmPlain, /Sidebar auto-hide \(<104 kol\) │ SAFE/);
});

test("TUI renders animated thinking indicator while waiting and during active reasoning stream", () => {
  const base = {
    workspaceName: "agentik-code",
    gitBranch: "main",
    config: { model: "gemini-4-neon-thinking", autoApprove: false, showThinking: true, verbose: false },
    usageTotals: { prompt: 10, completion: 0, total: 10 },
    input: "",
    cursor: 0,
    scrollOffset: 0,
    hasUnreadBelow: false,
    busy: true,
    busyStartedAt: Date.now() - 3000,
    statusText: "gemini-4-neon-thinking sedang berpikir...",
    modal: null,
    modalIdx: 0,
    slashIdx: 0,
    pendingConfirm: null,
    toast: "",
  };

  // 1. Waiting for first token after user message
  const waitF0 = stripAnsi(
    renderTuiFrame({ ...base, timeline: [{ kind: "user", text: "cek bug" }], spinnerFrame: 0 }, 96, 24).frame
  );
  const waitF2 = stripAnsi(
    renderTuiFrame({ ...base, timeline: [{ kind: "user", text: "cek bug" }], spinnerFrame: 2 }, 96, 24).frame
  );
  assert.match(waitF0, /⠋ THINKING · gemini-4-neon-thinking sedang berpikir\.\.\. \(\d+s\)/);
  assert.match(waitF2, /⠹ THINKING · gemini-4-neon-thinking sedang berpikir\.\.\. \(\d+s\)/);
  assert.doesNotMatch(waitF0, /▰▱▱▱▱/);

  // 2. Actively streaming reasoning_delta (animates header + blinking cursor)
  const reasoningEntry = { kind: "assistant", model: "gemini-4-neon-thinking", reasoning: "Menganalisis kode", text: "" };
  const streamF0 = stripAnsi(
    renderTuiFrame({ ...base, timeline: [{ kind: "user", text: "cek bug" }, reasoningEntry], spinnerFrame: 0 }, 96, 24).frame
  );
  const streamF3 = stripAnsi(
    renderTuiFrame({ ...base, timeline: [{ kind: "user", text: "cek bug" }, reasoningEntry], spinnerFrame: 3 }, 96, 24).frame
  );
  assert.match(streamF0, /⠋ THINKING \(\d+s\)/);
  assert.match(streamF0, /│ Menganalisis kode▌/);
  assert.match(streamF3, /⠸ THINKING \(\d+s\)/);
  assert.doesNotMatch(streamF3, /Menganalisis kode▌/);

  // 3. Settled state once turn finishes
  const doneFrame = stripAnsi(
    renderTuiFrame(
      { ...base, busy: false, statusText: "", timeline: [{ kind: "user", text: "cek bug" }, reasoningEntry], spinnerFrame: 0 },
      96,
      24
    ).frame
  );
  assert.match(doneFrame, /◈ THINKING/);
  assert.doesNotMatch(doneFrame, /▰▱▱▱▱/);
});

test("TUI shows contextual thinking phases, collapsed live thought ticker, and client parses <think> streams", async () => {
  const base = {
    workspaceName: "agentik-code",
    gitBranch: "main",
    config: { model: "gemini-4-neon-thinking", autoApprove: false, showThinking: true, verbose: false },
    usageTotals: { prompt: 10, completion: 0, total: 10 },
    input: "",
    cursor: 0,
    scrollOffset: 0,
    hasUnreadBelow: false,
    busy: true,
    busyStartedAt: Date.now() - 1000,
    statusText: "Menunggu gemini-4-neon-thinking...",
    modal: null,
    modalIdx: 0,
    slashIdx: 0,
    pendingConfirm: null,
    toast: "",
  };

  const waitPrompt = stripAnsi(
    renderTuiFrame({ ...base, timeline: [{ kind: "user", text: "perbaiki bug auth" }], spinnerFrame: 0 }, 96, 24).frame
  );
  assert.ok(waitPrompt.includes('Memahami permintaan: "perbaiki bug auth"'));

  const waitAfterTool = stripAnsi(
    renderTuiFrame(
      {
        ...base,
        timeline: [
          { kind: "user", text: "perbaiki bug auth" },
          { kind: "tool", name: "read_file", summary: "read_file(src/auth.js)", status: "ok" },
        ],
        spinnerFrame: 0,
      },
      96,
      24
    ).frame
  );
  assert.ok(waitAfterTool.includes("Menganalisis hasil read_file(src/auth.js)"));

  const collapsedLive = stripAnsi(
    renderTuiFrame(
      {
        ...base,
        collapsedBlocks: true,
        timeline: [
          { kind: "user", text: "perbaiki bug auth" },
          { kind: "assistant", model: "gemini-4-neon-thinking", reasoning: "Baris awal\nCek token refresh", text: "" },
        ],
        spinnerFrame: 0,
      },
      96,
      24
    ).frame
  );
  assert.ok(collapsedLive.includes("│ ⋯ Cek token refresh▌"));

  const enc = new TextEncoder();
  const chunks = [
    "data: " + JSON.stringify({ choices: [{ delta: { content: "<thi" } }] }) + "\n\n",
    "data: " + JSON.stringify({ choices: [{ delta: { content: "nk>Analisa dulu" } }] }) + "\n\n",
    "data: " + JSON.stringify({ choices: [{ delta: { content: "</think>\nJawaban final" } }] }) + "\n\n",
    "data: [DONE]\n\n",
  ];
  const stream = new ReadableStream({
    start(controller) {
      for (const c of chunks) controller.enqueue(enc.encode(c));
      controller.close();
    },
  });
  const rDeltas = [];
  const tDeltas = [];
  const parsed = await parseSseStream(stream, {
    onReasoningDelta: (d) => rDeltas.push(d),
    onTextDelta: (d) => tDeltas.push(d),
  });
  assert.equal(parsed.reasoning, "Analisa dulu");
  assert.equal(parsed.message.content, "Jawaban final");
  assert.equal(rDeltas.join(""), "Analisa dulu");
  assert.equal(tDeltas.join(""), "Jawaban final");
});

test("TUI renders live streaming tool-call code preview, running tool timer, and client emits onToolCallDelta", async () => {
  // 1. Verify parseSseStream emits incremental onToolCallDelta
  const enc = new TextEncoder();
  const sseChunks = [
    "data: " + JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, id: "call_1", function: { name: "write_file", arguments: '{"path":"src/demo.js","content":"const a = 1;\n' } }] } }] }) + "\n\n",
    "data: " + JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: 'const b = 2;"}' } }] } }] }) + "\n\n",
    "data: [DONE]\n\n",
  ];
  const stream = new ReadableStream({
    start(controller) {
      for (const c of sseChunks) controller.enqueue(enc.encode(c));
      controller.close();
    },
  });
  const toolDeltas = [];
  await parseSseStream(stream, {
    onToolCallDelta: (info) => toolDeltas.push(info),
  });
  assert.equal(toolDeltas.length, 2);
  assert.equal(toolDeltas[0].name, "write_file");
  assert.ok(toolDeltas[1].argumentsSoFar.includes("const b = 2;"));

  // 2. Verify renderTuiFrame shows live code streaming preview for write_file
  const base = {
    workspaceName: "agentik-code",
    gitBranch: "main",
    config: { model: "gemini-4-neon-thinking", autoApprove: false, showThinking: true, verbose: false },
    usageTotals: { prompt: 10, completion: 0, total: 10 },
    input: "",
    cursor: 0,
    scrollOffset: 0,
    hasUnreadBelow: false,
    busy: true,
    busyStartedAt: Date.now() - 4000,
    statusText: "Menulis kode src/demo.js...",
    modal: null,
    modalIdx: 0,
    slashIdx: 0,
    pendingConfirm: null,
    toast: "",
  };

  const rawWriteArgs = '{"path":"src/demo.js","content":"const a = 1;\nconst b = 2;\nconsole.log(a + b);';
  const writeFrame = stripAnsi(
    renderTuiFrame(
      {
        ...base,
        timeline: [{ kind: "user", text: "buat demo.js" }],
        streamingTools: [{ index: 0, id: "call_1", name: "write_file", rawArgs: rawWriteArgs, startedAt: Date.now() - 2000 }],
        spinnerFrame: 0,
      },
      96,
      24
    ).frame
  );
  assert.ok(writeFrame.includes("MENULIS KODE · src/demo.js"));
  assert.ok(writeFrame.includes("+ const a = 1;"));
  assert.ok(writeFrame.includes("+ console.log(a + b);▌"));
  assert.doesNotMatch(writeFrame, /THINKING/);

  // 3. Verify running tool shows live elapsed seconds
  const runFrame = stripAnsi(
    renderTuiFrame(
      {
        ...base,
        timeline: [
          { kind: "user", text: "jalankan test" },
          { kind: "tool", id: "t1", name: "run_command", summary: "run_command(npm test)", status: "running", startedAt: Date.now() - 3200 },
        ],
        streamingTools: [],
        spinnerFrame: 0,
      },
      96,
      24
    ).frame
  );
  assert.match(runFrame, /run_command\(npm test\) \(3s\)/);
});

test("TUI renders calm verbose mode: live telemetry, streaming cursor, live command output, immediate logs, and summarized args", () => {
  const now = Date.now();
  const base = {
    workspaceName: "agentik-code",
    gitBranch: "main",
    config: { model: "gemini-4-hydrogen", autoApprove: false, showThinking: true, verbose: true },
    usageTotals: { prompt: 120, completion: 40, total: 160 },
    input: "",
    cursor: 0,
    scrollOffset: 0,
    hasUnreadBelow: false,
    busy: true,
    busyStartedAt: now - 3500,
    statusText: "Menulis jawaban...",
    modal: null,
    modalIdx: 0,
    slashIdx: 0,
    pendingConfirm: null,
    toast: "",
    streamingTools: [],
  };

  // 1. Live verbose telemetry (whole seconds, no wave noise) + streaming cursor on assistant text
  const liveTelemetryFrame = stripAnsi(
    renderTuiFrame(
      {
        ...base,
        timeline: [
          { kind: "user", text: "cek verbose" },
          {
            kind: "assistant",
            step: 2,
            startedAt: now - 2400,
            model: "gemini-4-hydrogen",
            reasoning: "",
            text: "Sedang mengetik jawaban",
            streaming: true,
          },
        ],
        spinnerFrame: 0,
      },
      100,
      24
    ).frame
  );
  assert.match(liveTelemetryFrame, /⠋ \[step 2 · gemini-4-hydrogen · \d+s · 23 ch\]/);
  assert.doesNotMatch(liveTelemetryFrame, /▰▱▱▱▱/);
  assert.ok(liveTelemetryFrame.includes("Sedang mengetik jawaban▌"));

  // 2. Live streaming command output during running tool (single spinner, no wave bar)
  const liveCmdFrame = stripAnsi(
    renderTuiFrame(
      {
        ...base,
        timeline: [
          { kind: "user", text: "run test" },
          {
            kind: "tool",
            id: "cmd_1",
            name: "run_command",
            summary: "run_command(npm test)",
            status: "running",
            startedAt: now - 2000,
            liveOutput: "Running suite 1\nok 1 - test passed",
          },
        ],
        spinnerFrame: 0,
      },
      100,
      24
    ).frame
  );
  assert.match(liveCmdFrame, /run_command\(npm test\) \(2s\)/);
  assert.doesNotMatch(liveCmdFrame, /▰▱▱▱▱/);
  assert.ok(liveCmdFrame.includes("│ Running suite 1"));
  assert.ok(liveCmdFrame.includes("│ ok 1 - test passed▌"));

  // 3. Completed verbose tool renders full log immediately (no layout-jumping reveal) & summarizes large args
  const tenLines = Array.from({ length: 10 }, (_, idx) => `baris-${idx + 1}`).join("\n");
  const doneFrame = stripAnsi(
    renderTuiFrame(
      {
        ...base,
        busy: false,
        timeline: [
          { kind: "user", text: "baca file" },
          {
            kind: "tool",
            id: "read_1",
            name: "write_file",
            summary: "write_file(README.md)",
            args: { path: "README.md", content: "line1\nline2\nline3\nline4" },
            status: "ok",
            durationMs: 25,
            preview: "baris-1\nbaris-2",
            fullPreview: tenLines,
          },
        ],
        spinnerFrame: 0,
      },
      100,
      24
    ).frame
  );
  assert.doesNotMatch(doneFrame, /memuat log verbose/);
  assert.ok(doneFrame.includes("baris-1"));
  assert.ok(doneFrame.includes("baris-10"));
  assert.doesNotMatch(doneFrame, /args:/);

  // 4. Non-diff verbose tools still render summarized multiline args
  const cmdArgsFrame = stripAnsi(
    renderTuiFrame(
      {
        ...base,
        busy: false,
        timeline: [
          { kind: "user", text: "jalankan script" },
          {
            kind: "tool",
            id: "cmd_2",
            name: "run_command",
            summary: "run_command(multiline)",
            args: { command: "line1\nline2\nline3\nline4" },
            status: "ok",
            durationMs: 25,
            preview: "ok",
          },
        ],
        spinnerFrame: 0,
      },
      100,
      24
    ).frame
  );
  assert.match(cmdArgsFrame, /args: .*<4 baris, \d+ ch>/);
});

test("WelcomeScreen renders latest workspace session resume box only when present", () => {
  const base = {
    workspaceName: "demo",
    workspaceRoot: "D:/demo",
    model: "gemini-4-hydrogen",
    timeline: [],
    input: "",
    cursor: 0,
    busy: false,
    scrollOffset: 0,
    sidebarOpen: false,
  };

  const withoutSession = stripAnsi(renderTuiFrame({ ...base, latestWorkspaceSession: null }, 100, 24).frame);
  assert.ok(!withoutSession.includes("Sesi terakhir:"));
  assert.ok(!withoutSession.includes("Ctrl+R"));

  const withSession = stripAnsi(
    renderTuiFrame(
      {
        ...base,
        latestWorkspaceSession: {
          id: "sess_123",
          title: "Refactor login flow",
          updatedAt: new Date(Date.now() - 5 * 60 * 1000).toISOString(),
          messageCount: 12,
        },
      },
      100,
      24
    ).frame
  );
  assert.ok(withSession.includes("Sesi terakhir:"));
  assert.ok(withSession.includes("Refactor login flow"));
  assert.ok(withSession.includes("12 pesan"));
  assert.ok(withSession.includes("Ctrl+R"));
});

test("TUI renders permanent compact diff with stats badge, progressive reveal, tool category glyphs, and step rail", () => {
  const now = Date.now();
  const base = {
    workspaceName: "demo",
    workspaceRoot: "D:/demo",
    model: "gemini-4-neon-thinking",
    input: "",
    cursor: 0,
    scrollOffset: 0,
    sidebarOpen: false,
    config: { model: "gemini-4-neon-thinking", showThinking: true, verbose: false },
  };

  // 1. Progressive diff reveal while edit_file just completed (< 420ms)
  const revealingFrame = stripAnsi(
    renderTuiFrame(
      {
        ...base,
        busy: true,
        busyStartedAt: now - 3000,
        spinnerFrame: 1,
        currentStep: 3,
        statusText: "Menunggu gemini-4-neon-thinking...",
        timeline: [
          { kind: "user", text: "Perbaiki fungsi login" },
          { kind: "tool", id: "t1", name: "read_file", summary: "read_file(src/auth.js)", status: "ok", durationMs: 4 },
          {
            kind: "tool",
            id: "t2",
            name: "edit_file",
            summary: "edit_file(src/auth.js)",
            args: {
              path: "src/auth.js",
              target: "const ok = false;\nreturn null;",
              replacement: "const ok = true;\nconst user = loadUser();\nreturn user;",
            },
            status: "ok",
            durationMs: 3,
            completedAt: now - 60,
          },
          { kind: "tool", id: "t3", name: "run_command", summary: "run_command(npm test)", status: "ok", durationMs: 120 },
        ],
      },
      110,
      32
    ).frame
  );
  assert.ok(revealingFrame.includes("◇ read_file(src/auth.js)"), "read tool should display ◇ glyph");
  assert.ok(revealingFrame.includes("✎ edit_file(src/auth.js) [+3 -2] (3 ms) · menerapkan patch..."), "revealing edit should show glyph, diff badge, and reveal status");
  assert.ok(revealingFrame.includes("@@ edit · -2 / +3 baris @@"), "should display hunk header");
  assert.ok(revealingFrame.includes("$ run_command(npm test)"), "shell tool should display $ glyph");
  assert.match(revealingFrame, /\[Step 3 [●○]{3}\]/, "thinking phase should include step badge and progress rail");

  // 2. Settled completed edit_file (> 420ms) shows full compact diff with numbered lines and divider
  const settledRaw = renderTuiFrame(
    {
      ...base,
      busy: false,
      timeline: [
        { kind: "user", text: "Perbaiki fungsi login" },
        {
          kind: "tool",
          id: "t2",
          name: "edit_file",
          summary: "edit_file(src/auth.js)",
          args: {
            path: "src/auth.js",
            target: "const ok = false;\nreturn null;",
            replacement: "const ok = true;\nconst user = loadUser();\nreturn user;",
          },
          status: "ok",
          durationMs: 3,
          completedAt: now - 1500,
          preview: "Edited src/auth.js",
        },
      ],
    },
    110,
    28
  ).frame;
  const settledFrame = stripAnsi(settledRaw);
  assert.ok(settledFrame.includes("✓ ✎ edit_file(src/auth.js) [+3 -2] (3 ms)"));
  assert.ok(!settledFrame.includes("menerapkan patch..."));
  assert.ok(settledFrame.includes("- 1 │ const ok = false;"));
  assert.ok(settledFrame.includes("───"));
  assert.ok(settledFrame.includes("+ 3 │ return user;"));
  const plusSpan = /(\x1b\[[0-9;]+m)\+3/.exec(settledRaw);
  const minusSpan = /(\x1b\[[0-9;]+m)-2/.exec(settledRaw);
  assert.ok(plusSpan && minusSpan, "diff badge +3 and -2 should each have their own ANSI color span");
  assert.notEqual(plusSpan[1], minusSpan[1], "minus count (-2) should be colored red/rose separately from +3");
});

test("InputBar busy footer displays only active model name and formatted elapsed time", () => {
  assert.equal(formatElapsed(0), "0s");
  assert.equal(formatElapsed(45), "45s");
  assert.equal(formatElapsed(65), "1m 05s");
  assert.equal(formatElapsed(3665), "1h 01m 05s");

  const now = Date.now();
  const base = {
    workspaceName: "agentik-code",
    gitBranch: "main",
    config: { model: "gemini-4-neon-thinking", showThinking: true, verbose: false },
    usageTotals: { prompt: 100, completion: 20, total: 120 },
    input: "",
    cursor: 0,
    scrollOffset: 0,
    hasUnreadBelow: false,
    busy: true,
    busyStartedAt: now - 65_000,
    statusText: "gemini-4-neon-thinking menulis jawaban...",
    spinnerFrame: 1,
    timeline: [{ kind: "user", text: "buat fitur baru" }],
    modal: null,
    modalIdx: 0,
    slashIdx: 0,
    pendingConfirm: null,
    toast: "",
  };

  const frame = stripAnsi(renderTuiFrame(base, 110, 24).frame);
  const footerLine = frame.split("\n").find((l) => l.includes("Ctrl+C batal")) || "";
  assert.match(footerLine, /⠙ gemini-4-neon-thinking · ⏱ 1m 05s/);
  assert.doesNotMatch(footerLine, /menulis jawaban/i);
  assert.match(footerLine, /Ctrl\+C batal/);
});

test("Built-in TUI theme presets resolve aliases, cache palettes, and render /theme picker modal", () => {
  assert.ok(THEME_PRESETS.length >= 13);
  assert.equal(resolveThemeName("opencode"), "opencode");
  assert.equal(resolveThemeName("oc"), "opencode");
  assert.equal(resolveThemeName("vesper"), "vesper");
  assert.equal(resolveThemeName("onedark"), "one-dark");
  assert.equal(resolveThemeName("rosepine"), "rose-pine");
  assert.equal(resolveThemeName("kanagawa"), "kanagawa");
  assert.equal(resolveThemeName("github"), "github-dark");
  assert.equal(resolveThemeName("GitHub Dimmed"), "github-dimmed");
  assert.equal(resolveThemeName("tokyo"), "tokyo-night");
  assert.equal(resolveThemeName("catppuccin"), "catppuccin-mocha");
  assert.equal(resolveThemeName("unknown-theme"), null);

  const tcEnv = { COLORTERM: "truecolor" };
  const oc = getInkPalette("opencode", tcEnv);
  assert.equal(oc.bg, "#0A0A0A");
  assert.equal(oc.surface, "#141414");
  assert.equal(oc.goldBright, "#FAB283");
  assert.ok(oc.diffAddBg && oc.diffDelBg, "truecolor palettes should expose diffAddBg and diffDelBg");

  const gh1 = getInkPalette("github-dark", tcEnv);
  const gh2 = getInkPalette("github", tcEnv);
  assert.equal(gh1, gh2, "truecolor palettes should return cached frozen object references");
  assert.equal(gh1.cyan, "#58A6FF");
  assert.equal(getInkPalette("github-dark", { NO_COLOR: "1" }).mode, "none");

  const modalFrame = stripAnsi(
    renderTuiFrame(
      {
        workspaceName: "agentik-code",
        gitBranch: "main",
        config: { model: "gemini-4-hydrogen", theme: "opencode", showThinking: true, verbose: false },
        usageTotals: { prompt: 0, completion: 0, total: 0 },
        input: "",
        cursor: 0,
        scrollOffset: 0,
        hasUnreadBelow: false,
        busy: false,
        busyStartedAt: 0,
        statusText: "",
        spinnerFrame: 0,
        timeline: [],
        modal: "themes",
        modalIdx: 1,
        slashIdx: 0,
        pendingConfirm: null,
        toast: "",
      },
      110,
      26
    ).frame
  );
  assert.match(modalFrame, /THEME PICKER/);
  assert.match(modalFrame, /▸ OpenCode Dark.*\[AKTIF\]/);
  assert.match(modalFrame, /Vesper/);
  assert.match(modalFrame, /GitHub Dark/);
  assert.match(modalFrame, /Tokyo Night/);
});

test("Icon modes resolve aliases and render Nerd Font glyphs in header, sidebar, and tools when enabled", () => {
  assert.equal(resolveIconMode("unicode"), "unicode");
  assert.equal(resolveIconMode("nerd"), "nerd");
  assert.equal(resolveIconMode("nerdfont"), "nerd");
  assert.equal(resolveIconMode("nf"), "nerd");
  assert.equal(resolveIconMode("invalid"), null);

  const uni = getInkIcons("unicode");
  const nerd = getInkIcons("nerd");
  assert.equal(uni.brand, "■");
  assert.equal(nerd.brand, "\uf489");
  assert.equal(getToolVisualMeta("edit_file", "nerd").glyph, "\uf044");
  assert.equal(getToolVisualMeta("run_command", "nerd").glyph, "\uf489");

  const nerdFrame = stripAnsi(
    renderTuiFrame(
      {
        workspaceName: "agentik-code",
        gitBranch: "main",
        workspaceFiles: ["AGENTS.md", "src/index.js"],
        gitChangedFiles: [{ code: "M", file: "src/index.js" }],
        sidebarOpen: true,
        config: { model: "gemini-4-hydrogen", theme: "obsidian-gold", icons: "nerd", showThinking: true, verbose: false },
        usageTotals: { prompt: 100, completion: 50, total: 150 },
        lastPromptTokens: 100,
        input: "",
        cursor: 0,
        scrollOffset: 0,
        hasUnreadBelow: false,
        busy: false,
        busyStartedAt: 0,
        statusText: "",
        spinnerFrame: 0,
        timeline: [
          { kind: "tool", id: "t1", name: "read_file", summary: "read_file(src/index.js)", status: "ok", durationMs: 12 },
        ],
        modal: null,
        modalIdx: 0,
        slashIdx: 0,
        pendingConfirm: null,
        toast: "",
      },
      120,
      28
    ).frame
  );
  assert.ok(nerdFrame.includes("\uf489 AGENTIK CODE"), "Header should render Nerd Font brand icon");
  assert.ok(nerdFrame.includes("\ue725 main"), "Header/Sidebar should render Nerd Font git branch icon");
  assert.ok(nerdFrame.includes("\uf0e7 SESSION"), "Sidebar should render Nerd Font session icon");
  assert.ok(nerdFrame.includes("\uf07b WORKSPACE"), "Sidebar should render Nerd Font workspace icon");
  assert.ok(nerdFrame.includes("\uf440 MODIFIED (1)"), "Sidebar should render Nerd Font modified icon");
});

test("resolveRenderRows keeps Windows frame 1 row below viewport to preserve Ink incremental rendering", () => {
  assert.equal(resolveRenderRows(30, "win32"), 29);
  assert.equal(resolveRenderRows(13, "win32"), 12);
  assert.equal(resolveRenderRows(12, "win32"), 12);
  assert.equal(resolveRenderRows(30, "linux"), 30);
  assert.equal(resolveRenderRows(30, "darwin"), 30);

  const rendered = renderTuiFrame(
    {
      workspaceName: "agentik-code",
      gitBranch: "main",
      workspaceFiles: [],
      gitChangedFiles: [],
      sidebarOpen: true,
      config: { model: "gemini-4-hydrogen", theme: "opencode", showThinking: true, verbose: false },
      usageTotals: { prompt: 0, completion: 0, total: 0 },
      input: "line1\nline2\nline3",
      cursor: 0,
      scrollOffset: 0,
      hasUnreadBelow: false,
      busy: true,
      busyStartedAt: Date.now(),
      statusText: "Bekerja...",
      spinnerFrame: 1,
      timeline: Array.from({ length: 30 }, (_, i) => ({
        kind: "assistant",
        text: `Baris panjang ${i} ` + "x".repeat(90),
      })),
      modal: null,
      modalIdx: 0,
      slashIdx: 0,
      pendingConfirm: null,
      toast: "",
    },
    100,
    resolveRenderRows(30, "win32")
  );
  assert.equal(rendered.frame.split("\n").length, 29);
});


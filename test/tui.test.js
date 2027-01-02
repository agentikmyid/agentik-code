import { fetchAvailableModels, mergeLiveModelsWithCatalog, parseSseStream } from "../src/client.js";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { createServer } from "node:http";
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
import { buildTrajectoryView, toggleTrajectoryStep } from "../src/tui/ink/Modals.js";
import { formatElapsed } from "../src/tui/constants.js";
import {
  buildBottomRowFillEscape,
  getInkIcons,
  getInkPalette,
  hexToBgAnsi,
  resolveIconMode,
  resolveThemeName,
  THEME_PRESETS,
} from "../src/tui/ink/theme.js";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  buildAutoCommitPrompt,
  collectWorkspaceGitDiff,
  resolveQueuedPromptsAfterTurn,
  resolveRenderRows,
  tryAutoAttachPastedImages,
} from "../src/tui/ink/App.js";
import {
  buildTimelineLines,
  computeDiffStats,
  computeScrollOffsetForRow,
  extractSelectedTimelineText,
  findTimelineMatches,
  formatAssistantReplyMeta,
  getToolVisualMeta,
  hasTruncatedDiff,
  normalizeSelectionRange,
  pruneOldTimelinePayloads,
  resolveThinkingExpanded,
  Timeline,
  toggleTimelineClickTarget,
} from "../src/tui/ink/Timeline.js";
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
  assert.match(welcomePlain, /█████╗\s+██████╗\s+███████╗/);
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

  // 1.3 Minimal inline user/assistant markers (❯ / ✧) + 2.2 Unread banner when scrolled up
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
  assert.match(scrolledPlain, /✧ Ini contohnya:/);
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

  // 1.3 Context bar uses lastPromptTokens against effective 200k auto-compact cap (50k / 200k = 25%, NOT 100% from cumulative 673k)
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
  assert.match(widePlain, /Ctx\s+[█░]+\s+25%/);
  assert.doesNotMatch(widePlain, /Ctx\s+[█░]+\s+100%/);
  assert.match(widePlain, /50\.0k\/200\.0k · auto @160\.0k/);

  // Custom context cap & threshold override reflects immediately in Sidebar
  const customCtxPlain = stripAnsi(
    renderTuiFrame(
      {
        ...baseState,
        config: { ...baseState.config, autoCompactTokenLimit: 250000, autoCompactThreshold: 0.85 },
      },
      120,
      34
    ).frame
  );
  assert.match(customCtxPlain, /50\.0k\/250\.0k · auto @212\.5k/);

  const disabledCtxPlain = stripAnsi(
    renderTuiFrame(
      {
        ...baseState,
        config: { ...baseState.config, autoCompact: false },
      },
      120,
      34
    ).frame
  );
  assert.match(disabledCtxPlain, /50\.0k\/200\.0k · auto OFF/);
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
  assert.match(modalPlain, /TRAJECTORY INSPECTOR · 1 TURN · 4 LANGKAH/);
  assert.match(modalPlain, /read_file\(src\/tui\/render\.js\)/);
  assert.match(modalPlain, /■ DETAIL:/);
  assert.match(modalPlain, /args: \{"path":"src\/tui\/render\.js"\}/);

  // 2.6.3 Collapsible thinking & completed tool blocks
  const collapsedPlain = stripAnsi(
    renderTuiFrame({ ...baseState, collapsedBlocks: true }, 120, 34).frame
  );
  assert.match(collapsedPlain, /╭─ ▸ Thinking · 2 baris diringkas/);
  assert.match(collapsedPlain, /✓ ▸ read_file\(src\/tui\/render\.js\) \(35 ms\) · klik untuk buka/);
  assert.equal(resolveSlashEnter("/traj", 0), "/trajectory");
  assert.equal(resolveSlashEnter("/coll", 0), "/collapse");
});

test("Ink TUI interactive keyboard navigation opens Model Picker, types text, and toggles Help modal", async () => {
  const prevNoUpdate = process.env.AGENTIK_NO_UPDATE_NOTIFIER;
  process.env.AGENTIK_NO_UPDATE_NOTIFIER = "1";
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

    // Regression: scrolling to bottom then pressing Up once must immediately scroll up (no dead-zone overshoot)
    for (let i = 0; i < 12; i++) {
      instance.stdin.write("\x1b[6~"); // PageDown past bottom
      await waitTick();
    }
    const bottomFrame = stripAnsi(instance.lastFrame());
    const bottomMatch = bottomFrame.match(/Baris (\d+)-(\d+)\/(\d+)/);
    assert.ok(bottomMatch, "Expected Baris X-Y/Z indicator at bottom of Help modal");
    const bottomStart = Number(bottomMatch[1]);
    assert.equal(Number(bottomMatch[2]), Number(bottomMatch[3]), "Should reach the very last row");
    assert.ok(bottomStart > 1, "Help modal should have scrolled down");
    instance.stdin.write("\x1b[A"); // Single Up arrow
    await waitTick();
    const afterUpMatch = stripAnsi(instance.lastFrame()).match(/Baris (\d+)-(\d+)\/(\d+)/);
    assert.ok(afterUpMatch, "Expected Baris indicator after pressing Up");
    assert.equal(Number(afterUpMatch[1]), bottomStart - 1, "Single Up press from bottom must move up immediately");
    instance.stdin.write("\x1b[H"); // Home back to top
    await waitTick();
    assert.match(stripAnsi(instance.lastFrame()), /Baris 1-/);

    // Compact 24-row terminal with update banner + toast must still keep Help modal header visible
    const compactHelp = stripAnsi(
      renderTuiFrame(
        {
          config,
          usageTotals,
          workspaceRoot: process.cwd(),
          input: "",
          cursor: 0,
          timeline: [],
          modal: "help",
          updateInfo: { hasUpdate: true, currentVersion: "2.2.25", latestVersion: "2.2.26", updateCommand: "acode update" },
          toast: { text: "Update tersedia: v2.2.26", tone: "info" },
        },
        100,
        24
      ).frame
    );
    assert.match(compactHelp, /BANTUAN & SHORTCUT AGENTIK CODE/);
    assert.match(compactHelp, /Shortcut Keyboard \(/);
    assert.match(compactHelp, /Baris 1-/);

    // Scrolling Help modal reaches the bottom slash commands (/exit) cleanly
    const scrolledHelp = stripAnsi(
      renderTuiFrame(
        {
          config,
          usageTotals,
          workspaceRoot: process.cwd(),
          input: "",
          cursor: 0,
          timeline: [],
          modal: "help",
          helpScroll: 999,
        },
        100,
        24
      ).frame
    );
    assert.match(scrolledHelp, /BANTUAN & SHORTCUT AGENTIK CODE/);
    assert.match(scrolledHelp, /\/exit\s+Keluar dari Agentik Code/);

    // Tab switching and live filter inside Help modal
    instance.stdin.write("\t"); // Semua -> Shortcut
    await waitTick();
    assert.match(stripAnsi(instance.lastFrame()), /Shortcut Keyboard \(/);
    instance.stdin.write("git"); // Live filter across all commands
    await waitTick();
    const filteredFrame = stripAnsi(instance.lastFrame());
    assert.match(filteredFrame, /Filter: git/);
    assert.match(filteredFrame, /\/diff/);
    assert.match(filteredFrame, /\/commit/);
    // First Esc clears filter, second Esc closes Help modal
    instance.stdin.write("\x1b");
    await waitTick();
    assert.match(stripAnsi(instance.lastFrame()), /BANTUAN & SHORTCUT AGENTIK CODE/);
    assert.doesNotMatch(stripAnsi(instance.lastFrame()), /Filter: git/);
    instance.stdin.write("\x1b");
    await waitTick();
    assert.doesNotMatch(stripAnsi(instance.lastFrame()), /BANTUAN & SHORTCUT AGENTIK CODE/);
  } finally {
    instance.unmount();
    if (prevNoUpdate === undefined) delete process.env.AGENTIK_NO_UPDATE_NOTIFIER;
    else process.env.AGENTIK_NO_UPDATE_NOTIFIER = prevNoUpdate;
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
  assert.match(waitF0, /╭─ ⠋ Thinking ─+ \d+s ─╮/);
  assert.match(waitF2, /╭─ ⠹ Thinking ─+ \d+s ─╮/);
  assert.doesNotMatch(waitF0, /▰▱▱▱▱/);

  // 2. Actively streaming reasoning_delta (animates card header spinner + timer)
  const reasoningEntry = { kind: "assistant", model: "gemini-4-neon-thinking", reasoning: "Menganalisis kode", text: "" };
  const streamF0 = stripAnsi(
    renderTuiFrame({ ...base, timeline: [{ kind: "user", text: "cek bug" }, reasoningEntry], spinnerFrame: 0 }, 96, 24).frame
  );
  const streamF3 = stripAnsi(
    renderTuiFrame({ ...base, timeline: [{ kind: "user", text: "cek bug" }, reasoningEntry], spinnerFrame: 3 }, 96, 24).frame
  );
  assert.match(streamF0, /╭─ ⠋ Thinking ▾ ─+ \d+s ─╮/);
  assert.match(streamF0, /│ Menganalisis kode/);
  assert.match(streamF3, /╭─ ⠸ Thinking ▾ ─+ \d+s ─╮/);
  assert.doesNotMatch(streamF3, /Menganalisis kode▌/);

  // 3. Settled state once turn finishes (defaults to compact clickable dropdown preview)
  const doneFrame = stripAnsi(
    renderTuiFrame(
      { ...base, busy: false, statusText: "", timeline: [{ kind: "user", text: "cek bug" }, reasoningEntry], spinnerFrame: 0 },
      96,
      24
    ).frame
  );
  assert.match(doneFrame, /╭─ ▸ Thinking · 1 baris · klik untuk buka ─+╮/);
  assert.match(doneFrame, /│ ⋯ Menganalisis kode/);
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
  assert.ok(collapsedLive.includes("│ ⋯ Cek token refresh"));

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
  assert.match(revealingFrame, /╭─ [⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏] Thinking · Step 3 ─+ \d+s ─╮/, "thinking card should include spinner, Step 3 badge, and elapsed timer");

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
  assert.match(footerLine, /[›·]{5}  gemini-4-neon-thinking · ⏱ 1m 05s/);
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
  assert.equal(hexToBgAnsi("#08090A"), "\x1b[48;2;8;9;10m");
  assert.equal(hexToBgAnsi("invalid"), "");
  assert.equal(buildBottomRowFillEscape(30, 30, "#08090A"), "");
  assert.equal(buildBottomRowFillEscape(30, 29, "#08090A"), "\x1b7\x1b[30;1H\x1b[48;2;8;9;10m\x1b[2K\x1b[0m\x1b8");
});

test("fetchAvailableModels and Model Picker sync strictly to API key package models (no Bundle leak into Gemini)", async () => {
  let seenAuth = "";
  const server = createServer((req, res) => {
    seenAuth = req.headers.authorization || "";
    res.writeHead(200, { "Content-Type": "application/json" });
    if (seenAuth.includes("bundle")) {
      res.end(
        JSON.stringify({
          object: "list",
          data: [
            { id: "deepseek-v4.1-flash", context_length: 1048576 },
            { id: "glm-5.3", context_length: 1048576 },
          ],
        })
      );
      return;
    }
    res.end(
      JSON.stringify({
        object: "list",
        data: [
          { id: "gemini-4-hydrogen", context_length: 1048576 },
          { id: "gemini-4-hydrogen-thinking", context_length: 1048576 },
          { id: "gemini-4-neon", context_length: 1048576 },
        ],
      })
    );
  });

  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const { port } = server.address();
  try {
    // 1. Builder key -> ONLY 3 Gemini models (zero DeepSeek/GLM)
    const builderRes = await fetchAvailableModels({
      baseUrl: `http://127.0.0.1:${port}/v1`,
      apiKey: "agtk_live_builder_mock",
    });
    assert.equal(builderRes.ok, true);
    assert.equal(seenAuth, "Bearer agtk_live_builder_mock");
    assert.deepEqual(
      builderRes.models.map((m) => m.id),
      ["gemini-4-hydrogen", "gemini-4-hydrogen-thinking", "gemini-4-neon"]
    );

    const pickerFrame = stripAnsi(
      renderTuiFrame(
        {
          workspaceName: "demo",
          gitBranch: "main",
          workspaceFiles: [],
          config: { model: "gemini-4-hydrogen", showThinking: true, verbose: false },
          usageTotals: { prompt: 0, completion: 0, total: 0 },
          timeline: [],
          input: "",
          cursor: 0,
          scrollOffset: 0,
          busy: false,
          busyStartedAt: 0,
          statusText: "",
          spinnerFrame: 0,
          modal: "models",
          modalIdx: 0,
          availableModels: builderRes.models,
          modelsSynced: true,
          slashIdx: 0,
          pendingConfirm: null,
          toast: "",
        },
        104,
        26
      ).frame
    );
    assert.match(pickerFrame, /Sinkron sesuai paket API Key/);
    assert.match(pickerFrame, /gemini-4-neon/);
    assert.doesNotMatch(pickerFrame, /deepseek-v4\.1-flash/);
    assert.doesNotMatch(pickerFrame, /glm-5\.3/);

    // 2. Bundle key -> ONLY DeepSeek/GLM models (zero Gemini)
    const bundleRes = await fetchAvailableModels({
      baseUrl: `http://127.0.0.1:${port}/v1`,
      apiKey: "agtk_live_bundle_mock",
    });
    assert.equal(bundleRes.ok, true);
    assert.deepEqual(
      bundleRes.models.map((m) => m.id),
      ["deepseek-v4.1-flash", "glm-5.3"]
    );

    // 3. Unknown future server model is also preserved cleanly
    const extra = mergeLiveModelsWithCatalog([{ id: "gemini-5-alpha", context_length: 2000000, description: "Next gen" }]);
    assert.equal(extra[0].id, "gemini-5-alpha");
    assert.equal(extra[0].context, "2M");
  } finally {
    server.close();
  }
});

test("Sidebar and verbose telemetry render Prompt Prefix Cache (-50%) badge when cached_tokens > 0", () => {
  const frame = stripAnsi(
    renderTuiFrame(
      {
        workspaceName: "agentik-code",
        gitBranch: "main",
        workspaceFiles: ["AGENTS.md"],
        gitChangedFiles: [],
        sidebarOpen: true,
        config: { model: "gemini-4-neon", showThinking: true, verbose: true },
        usageTotals: { prompt: 40000, completion: 1000, total: 41000, cached: 32000 },
        lastPromptTokens: 40000,
        timeline: [
          {
            kind: "assistant",
            text: "Selesai.",
            telemetry: {
              step: 2,
              model: "gemini-4-neon",
              durationMs: 320,
              usage: {
                prompt_tokens: 40000,
                completion_tokens: 1000,
                total_tokens: 41000,
                prompt_tokens_details: { cached_tokens: 32000 },
              },
            },
          },
        ],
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
      },
      110,
      26
    ).frame
  );
  assert.match(frame, /Hemat: 16\.0k \(80% cache\)/);
  assert.match(frame, /cache 32000 \(-50%\)/);
});

test("TUI supports clickable dropdown expand/collapse for edit_file diffs and THINKING blocks", () => {
  const longOld = Array.from({ length: 8 }, (_, i) => `oldLine_${i + 1}`).join("\n");
  const longNew = Array.from({ length: 8 }, (_, i) => `newLine_${i + 1}`).join("\n");
  const editEntry = {
    kind: "tool",
    id: "edit-1",
    name: "edit_file",
    summary: "edit_file(src/app.js)",
    status: "ok",
    durationMs: 18,
    args: { path: "src/app.js", target: longOld, replacement: longNew },
  };
  const assistantEntry = {
    kind: "assistant",
    reasoning: "Langkah 1: cek file\nLangkah 2: bandingkan diff\nLangkah 3: verifikasi test",
    text: "Sudah diperbaiki.",
  };
  const state = {
    workspaceName: "agentik-code",
    gitBranch: "main",
    workspaceFiles: [],
    gitChangedFiles: [],
    sidebarOpen: false,
    config: { model: "gemini-4-neon", theme: "opencode", showThinking: true, verbose: false },
    usageTotals: { prompt: 100, completion: 50, total: 150 },
    input: "",
    cursor: 0,
    scrollOffset: 0,
    hasUnreadBelow: false,
    busy: false,
    busyStartedAt: 0,
    statusText: "",
    spinnerFrame: 0,
    timeline: [{ kind: "user", text: "ubah src/app.js" }, assistantEntry, editEntry],
    modal: null,
    modalIdx: 0,
    slashIdx: 0,
    pendingConfirm: null,
    toast: "",
  };

  assert.equal(hasTruncatedDiff(editEntry, false), true);
  assert.equal(resolveThinkingExpanded(assistantEntry, { collapsed: false, isThinkingActive: false }), false);
  assert.equal(resolveThinkingExpanded(assistantEntry, { collapsed: false, isThinkingActive: true }), true);

  // 1. Default collapsed/compact state
  const initial = renderTuiFrame(state, 100, 34);
  const initialPlain = stripAnsi(initial.frame);
  assert.match(initialPlain, /╭─ ▸ Thinking · 3 baris · klik untuk buka ─+╮/);
  assert.doesNotMatch(initialPlain, /Langkah 1: cek file/);
  assert.match(initialPlain, /edit_file\(src\/app\.js\).*▸/);
  assert.match(initialPlain, /klik untuk lihat semua/);
  assert.doesNotMatch(initialPlain, /newLine_8/);

  const thinkTarget = initial.visibleClickTargets.find((t) => t?.kind === "thinking");
  const diffTarget = initial.visibleClickTargets.find((t) => t?.kind === "diff");
  assert.ok(thinkTarget, "visibleClickTargets should expose clickable thinking target");
  assert.ok(diffTarget, "visibleClickTargets should expose clickable diff target");

  // 2. Click thinking & diff -> both expand fully
  assert.equal(toggleTimelineClickTarget(thinkTarget, state), true);
  assert.equal(toggleTimelineClickTarget(diffTarget, state), true);
  const expanded = renderTuiFrame(state, 100, 46);
  const expandedPlain = stripAnsi(expanded.frame);
  assert.match(expandedPlain, /╭─ ▾ Thinking · 3 baris · klik untuk tutup ─+╮/);
  assert.match(expandedPlain, /Langkah 1: cek file/);
  assert.match(expandedPlain, /Langkah 3: verifikasi test/);
  assert.match(expandedPlain, /edit_file\(src\/app\.js\).*▾/);
  assert.match(expandedPlain, /newLine_8/);
  assert.doesNotMatch(expandedPlain, /klik untuk lihat semua/);

  // 3. Click again -> both collapse back to compact preview
  assert.equal(toggleTimelineClickTarget(thinkTarget, state), true);
  assert.equal(toggleTimelineClickTarget(diffTarget, state), true);
  const collapsedAgain = stripAnsi(renderTuiFrame(state, 100, 34).frame);
  assert.match(collapsedAgain, /╭─ ▸ Thinking · 3 baris · klik untuk buka ─+╮/);
  assert.match(collapsedAgain, /edit_file\(src\/app\.js\).*▸/);
  assert.doesNotMatch(collapsedAgain, /newLine_8/);
});

test("Timeline drag-to-select normalizes ranges, extracts clean text, and isolates selection from Sidebar", () => {
  // Forward & reverse normalization
  assert.deepEqual(
    normalizeSelectionRange({ anchorRow: 3, anchorCol: 10, focusRow: 1, focusCol: 4 }),
    { startRow: 1, startCol: 4, endRow: 3, endCol: 10 }
  );
  assert.deepEqual(
    normalizeSelectionRange({ anchorRow: 2, anchorCol: 8, focusRow: 2, focusCol: 2 }),
    { startRow: 2, startCol: 2, endRow: 2, endCol: 8 }
  );

  const plainLines = [
    "  Analisis alur mouse click dan scroll",
    "  di src/tui/ink/App.js dan Timeline.js   ",
    "  saat terminal di-resize.",
  ];
  assert.equal(
    extractSelectedTimelineText(plainLines, { anchorRow: 0, anchorCol: 2, focusRow: 0, focusCol: 9 }),
    "Analisis"
  );
  assert.equal(
    extractSelectedTimelineText(plainLines, { anchorRow: 0, anchorCol: 11, focusRow: 2, focusCol: 14 }),
    "alur mouse click dan scroll\n  di src/tui/ink/App.js dan Timeline.js\n  saat terminal"
  );
  // Reverse drag produces identical extracted text
  assert.equal(
    extractSelectedTimelineText(plainLines, { anchorRow: 2, anchorCol: 14, focusRow: 0, focusCol: 11 }),
    "alur mouse click dan scroll\n  di src/tui/ink/App.js dan Timeline.js\n  saat terminal"
  );

  // Rendering with an active selection alongside open Sidebar succeeds cleanly
  const rendered = renderTuiFrame(
    {
      workspaceName: "agentik-code",
      gitBranch: "main",
      workspaceFiles: ["AGENTS.md"],
      gitChangedFiles: [],
      sidebarOpen: true,
      config: { model: "gemini-4-neon", theme: "opencode", showThinking: true, verbose: false },
      usageTotals: { prompt: 10, completion: 10, total: 20 },
      input: "",
      cursor: 0,
      scrollOffset: 0,
      hasUnreadBelow: false,
      busy: false,
      busyStartedAt: 0,
      statusText: "",
      spinnerFrame: 0,
      timeline: [
        { kind: "user", text: "uji seleksi teks" },
        { kind: "assistant", text: "Baris pertama di timeline\nBaris kedua di timeline" },
      ],
      selection: { anchorRow: 0, anchorCol: 0, focusRow: 2, focusCol: 12 },
      modal: null,
      modalIdx: 0,
      slashIdx: 0,
      pendingConfirm: null,
      toast: "",
    },
    120,
    28
  );
  const plainFrame = stripAnsi(rendered.frame);
  assert.match(plainFrame, /Baris pertama di timeline/);
  assert.match(plainFrame, /WORKSPACE/);
});

test("TUI supports clickable dropdown expand/collapse for run_command, search_files, list_dir, and read_file outputs", () => {
  const longRunOut = Array.from({ length: 10 }, (_, i) => `run_line_${i + 1}`).join("\n");
  const longSearchOut = Array.from({ length: 9 }, (_, i) => `src/file_${i + 1}.js:10: match`).join("\n");
  const longDirOut = Array.from({ length: 8 }, (_, i) => `dir_item_${i + 1}/`).join("\n");
  const longReadOut = Array.from({ length: 7 }, (_, i) => `${i + 1}: const line_${i + 1} = true;`).join("\n");
  const runEntry = {
    kind: "tool",
    id: "run-1",
    name: "run_command",
    summary: "run_command(npm test)",
    status: "ok",
    durationMs: 120,
    preview: longRunOut.split("\n").slice(0, 5).join("\n"),
    fullPreview: longRunOut,
  };
  const searchEntry = {
    kind: "tool",
    id: "search-1",
    name: "search_files",
    summary: "search_files(Timeline)",
    status: "ok",
    durationMs: 14,
    preview: longSearchOut.split("\n").slice(0, 5).join("\n"),
    fullPreview: longSearchOut,
  };
  const dirEntry = {
    kind: "tool",
    id: "dir-1",
    name: "list_dir",
    summary: "list_dir(.)",
    status: "ok",
    durationMs: 6,
    preview: longDirOut.split("\n").slice(0, 5).join("\n"),
    fullPreview: longDirOut,
  };
  const readEntry = {
    kind: "tool",
    id: "read-1",
    name: "read_file",
    summary: "read_file(src/app.js)",
    status: "ok",
    durationMs: 8,
    preview: longReadOut.split("\n").slice(0, 5).join("\n"),
    fullPreview: longReadOut,
  };
  const state = {
    workspaceName: "agentik-code",
    gitBranch: "main",
    workspaceFiles: [],
    gitChangedFiles: [],
    sidebarOpen: false,
    config: { model: "gemini-4-neon", theme: "opencode", showThinking: true, verbose: true },
    usageTotals: { prompt: 10, completion: 10, total: 20 },
    input: "",
    cursor: 0,
    scrollOffset: 0,
    hasUnreadBelow: false,
    busy: false,
    busyStartedAt: 0,
    statusText: "",
    spinnerFrame: 0,
    timeline: [{ kind: "user", text: "cek test, cari, dir & read" }, runEntry, searchEntry, dirEntry, readEntry],
    modal: null,
    modalIdx: 0,
    slashIdx: 0,
    pendingConfirm: null,
    toast: "",
  };

  // 1. Default compact dropdown state (even with verbose=true)
  const initial = renderTuiFrame(state, 100, 52);
  const initialPlain = stripAnsi(initial.frame);
  assert.match(initialPlain, /run_command\(npm test\).*▸/);
  assert.match(initialPlain, /search_files\(Timeline\).*▸/);
  assert.match(initialPlain, /list_dir\(\.\).*▸/);
  assert.match(initialPlain, /read_file\(src\/app\.js\).*▸/);
  assert.match(initialPlain, /5 baris lainnya — klik untuk lihat semua/);
  assert.match(initialPlain, /4 baris lainnya — klik untuk lihat semua/);
  assert.match(initialPlain, /3 baris lainnya — klik untuk lihat semua/);
  assert.match(initialPlain, /2 baris lainnya — klik untuk lihat semua/);
  assert.doesNotMatch(initialPlain, /run_line_10/);
  assert.doesNotMatch(initialPlain, /src\/file_9\.js/);
  assert.doesNotMatch(initialPlain, /dir_item_8\//);
  assert.doesNotMatch(initialPlain, /const line_7 = true;/);

  const runTarget = initial.visibleClickTargets.find((t) => t?.kind === "output" && t?.entry?.id === "run-1");
  const searchTarget = initial.visibleClickTargets.find((t) => t?.kind === "output" && t?.entry?.id === "search-1");
  const dirTarget = initial.visibleClickTargets.find((t) => t?.kind === "output" && t?.entry?.id === "dir-1");
  const readTarget = initial.visibleClickTargets.find((t) => t?.kind === "output" && t?.entry?.id === "read-1");
  assert.ok(runTarget, "run_command should expose clickable output target");
  assert.ok(searchTarget, "search_files should expose clickable output target");
  assert.ok(dirTarget, "list_dir should expose clickable output target");
  assert.ok(readTarget, "read_file should expose clickable output target");

  // 2. Click all four -> expand full output
  assert.equal(toggleTimelineClickTarget(runTarget, state), true);
  assert.equal(toggleTimelineClickTarget(searchTarget, state), true);
  assert.equal(toggleTimelineClickTarget(dirTarget, state), true);
  assert.equal(toggleTimelineClickTarget(readTarget, state), true);
  const expandedPlain = stripAnsi(renderTuiFrame(state, 100, 68).frame);
  assert.match(expandedPlain, /run_command\(npm test\).*▾/);
  assert.match(expandedPlain, /search_files\(Timeline\).*▾/);
  assert.match(expandedPlain, /list_dir\(\.\).*▾/);
  assert.match(expandedPlain, /read_file\(src\/app\.js\).*▾/);
  assert.match(expandedPlain, /run_line_10/);
  assert.match(expandedPlain, /src\/file_9\.js/);
  assert.match(expandedPlain, /dir_item_8\//);
  assert.match(expandedPlain, /const line_7 = true;/);
  assert.doesNotMatch(expandedPlain, /klik untuk lihat semua/);

  // 3. Click again -> collapse back to compact preview
  assert.equal(toggleTimelineClickTarget(runTarget, state), true);
  assert.equal(toggleTimelineClickTarget(searchTarget, state), true);
  assert.equal(toggleTimelineClickTarget(dirTarget, state), true);
  assert.equal(toggleTimelineClickTarget(readTarget, state), true);
  const collapsedAgain = stripAnsi(renderTuiFrame(state, 100, 52).frame);
  assert.match(collapsedAgain, /run_command\(npm test\).*▸/);
  assert.match(collapsedAgain, /search_files\(Timeline\).*▸/);
  assert.match(collapsedAgain, /list_dir\(\.\).*▸/);
  assert.match(collapsedAgain, /read_file\(src\/app\.js\).*▸/);
  assert.doesNotMatch(collapsedAgain, /run_line_10/);
  assert.doesNotMatch(collapsedAgain, /src\/file_9\.js/);
  assert.doesNotMatch(collapsedAgain, /dir_item_8\//);
  assert.doesNotMatch(collapsedAgain, /const line_7 = true;/);
});

test("TUI exposes clickable [salin] copy_code targets on assistant markdown code blocks", () => {
  const state = {
    workspaceName: "agentik-code",
    gitBranch: "main",
    workspaceFiles: [],
    gitChangedFiles: [],
    sidebarOpen: false,
    config: { model: "gemini-4-neon", theme: "opencode", showThinking: true, verbose: false },
    usageTotals: { prompt: 10, completion: 10, total: 20 },
    input: "",
    cursor: 0,
    scrollOffset: 0,
    hasUnreadBelow: false,
    busy: false,
    busyStartedAt: 0,
    statusText: "",
    spinnerFrame: 0,
    timeline: [
      { kind: "user", text: "contoh fungsi" },
      {
        kind: "assistant",
        text: "Ini contohnya:\n```js\nconst hi = 'halo';\nconsole.log(hi);\n```",
        streaming: false,
      },
    ],
    modal: null,
    modalIdx: 0,
    slashIdx: 0,
    pendingConfirm: null,
    toast: "",
  };

  const rendered = renderTuiFrame(state, 90, 28);
  const plain = stripAnsi(rendered.frame);
  assert.match(plain, /┌─ js .*\[salin\]/);
  const copyTarget = rendered.visibleClickTargets.find((t) => t?.kind === "copy_code");
  assert.ok(copyTarget, "assistant code block header should expose copy_code clickTarget");
  assert.equal(copyTarget.lang, "js");
  assert.equal(copyTarget.code, "const hi = 'halo';\nconsole.log(hi);");

  // During streaming, copy badge and clickTarget are suppressed
  state.timeline[1].streaming = true;
  const streamingRendered = renderTuiFrame(state, 90, 28);
  assert.doesNotMatch(stripAnsi(streamingRendered.frame), /\[salin\]/);
  assert.equal(streamingRendered.visibleClickTargets.some((t) => t?.kind === "copy_code"), false);
});

test("Quick Git /diff and /commit helpers collect diff and build auto-commit prompt", () => {
  assert.equal(resolveSlashEnter("/comm", 0), "/commit");
  assert.equal(resolveSlashEnter("/dif", 0), "/diff");

  const diffRes = collectWorkspaceGitDiff(process.cwd());
  assert.equal(diffRes.ok, true);
  assert.equal(typeof diffRes.hasChanges, "boolean");

  const prompt = buildAutoCommitPrompt(" M src/agent.js", " src/agent.js | 10 +++++-----");
  assert.match(prompt, /Conventional Commits/);
  assert.match(prompt, /git add -A/);
  assert.match(prompt, /src\/agent\.js/);
});

test("pruneOldTimelinePayloads caps old tool/thinking memory while preserving recent entries and diff stats", () => {
  const bigBlock = Array.from({ length: 120 }, (_, i) => `const line_${i} = "${"x".repeat(40)}";`).join("\n");
  const oldWrite = {
    kind: "tool",
    id: "t-old",
    name: "write_file",
    status: "ok",
    preview: "wrote file",
    fullPreview: bigBlock,
    args: { path: "src/old.js", content: bigBlock },
  };
  const oldThink = {
    kind: "assistant",
    streaming: false,
    reasoning: bigBlock,
    text: "Selesai menulis file.",
  };
  const recentWrite = {
    kind: "tool",
    id: "t-recent",
    name: "write_file",
    status: "ok",
    preview: "wrote recent",
    fullPreview: bigBlock,
    args: { path: "src/recent.js", content: bigBlock },
  };
  const timeline = [oldWrite, oldThink, recentWrite];
  const origStats = computeDiffStats(oldWrite);
  assert.equal(origStats.added, 120);

  const prunedCount = pruneOldTimelinePayloads(timeline, 1, 512);
  assert.equal(prunedCount, 2);
  assert.ok(oldWrite.fullPreview.length < 700, "old fullPreview should be bounded");
  assert.ok(oldWrite.args.content.length < 700, "old args.content should be bounded");
  assert.ok(oldThink.reasoning.length < 700, "old reasoning should be bounded");
  assert.equal(oldThink.text, "Selesai menulis file.");
  assert.equal(computeDiffStats(oldWrite).added, 120, "cached diff stats must remain accurate after pruning");
  assert.equal(recentWrite.fullPreview.length, bigBlock.length, "recent entries must stay intact");

  // Streaming sub-cache check: repeated spinner frames reuse reasoning/markdown lines cleanly
  const streamState = {
    busy: true,
    busyStartedAt: Date.now() - 3000,
    spinnerFrame: 1,
    config: { model: "gemini-4-neon", showThinking: true, verbose: false },
    timeline: [
      {
        kind: "assistant",
        streaming: true,
        reasoning: "Langkah 1\nLangkah 2\nLangkah 3",
        thinkingExpanded: true,
        text: "Ringkasan hasil:\n```js\nconst a = 1;\n```",
      },
    ],
  };
  const f1 = buildTimelineLines(streamState, 80);
  streamState.spinnerFrame = 2;
  const f2 = buildTimelineLines(streamState, 80);
  assert.equal(f1.lines.length, f2.lines.length);
  assert.ok(f2.lines.some((l) => stripAnsi(String(l.text || (Array.isArray(l.segments) ? l.segments.map((s) => s.text || "").join("") : ""))).includes("Langkah 1")));
  assert.ok(f2.lines.some((l) => stripAnsi(String(l.text || "")).includes("const a = 1")));
});

test("tryAutoAttachPastedImages auto-attaches dropped/pasted image paths and ignores normal text", () => {
  const ws = mkdtempSync(join(tmpdir(), "acode-paste-img-"));
  try {
    const pngBytes = Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
      "base64"
    );
    const img1 = join(ws, "screen 1.png");
    const img2 = join(ws, "diagram.webp");
    writeFileSync(img1, pngBytes);
    writeFileSync(img2, pngBytes);

    const pending = [];
    // Plain prose or code paste must not be hijacked
    const plain = tryAutoAttachPastedImages("const x = 1; // screenshot.png", ws, pending);
    assert.equal(plain.handled, false);
    assert.equal(pending.length, 0);

    // Quoted Windows/POSIX drag-and-drop path with spaces + unquoted relative path
    const dropped = tryAutoAttachPastedImages(`"${img1}" diagram.webp`, ws, pending);
    assert.equal(dropped.handled, true);
    assert.equal(dropped.attached.length, 2);
    assert.equal(pending.length, 2);

    // Re-pasting same image does not duplicate
    const dup = tryAutoAttachPastedImages(`"${img1}"`, ws, pending);
    assert.equal(dup.handled, true);
    assert.equal(pending.length, 2);
  } finally {
    rmSync(ws, { recursive: true, force: true });
  }
});

test("findTimelineMatches and computeScrollOffsetForRow locate and center timeline search results", () => {
  const lines = [
    "Halo dunia",
    "Error: koneksi timeout pada server",
    "Mencoba ulang koneksi ke server...",
    "Selesai",
    "Log tambahan 1",
    "Log tambahan 2",
    "Log tambahan 3",
    "Log tambahan 4",
    "Log tambahan 5",
    "Log tambahan 6",
  ];
  const matches = findTimelineMatches(lines, "SERVER");
  assert.equal(matches.length, 2);
  assert.equal(matches[0].row, 1);
  assert.equal(matches[1].row, 2);
  assert.ok(matches[0].endCol >= matches[0].startCol);

  // Centering row 1 in a 10-line timeline with viewport height 4 scrolls upward (offset > 0)
  const offsetTop = computeScrollOffsetForRow(1, lines.length, 4);
  assert.ok(offsetTop > 0 && offsetTop <= lines.length - 4);
  // Jumping to the last row scrolls to bottom (offset 0)
  assert.equal(computeScrollOffsetForRow(9, lines.length, 4), 0);
  // No matches for empty query
  assert.deepEqual(findTimelineMatches(lines, ""), []);
});

test("Sidebar omits price estimate and redundant VERBOSE/AUTO badges while keeping cache stats", () => {
  const frame = stripAnsi(
    renderTuiFrame(
      {
        workspaceName: "agentik-code",
        gitBranch: "main",
        workspaceFiles: ["AGENTS.md"],
        gitChangedFiles: [],
        sidebarOpen: true,
        config: { model: "gemini-4-neon", showThinking: true, verbose: true, autoApprove: true },
        usageTotals: { prompt: 100000, completion: 10000, total: 110000, cached: 80000 },
        lastPromptTokens: 100000,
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
      },
      110,
      28
    ).frame
  );
  assert.doesNotMatch(frame, /Est:/);
  assert.doesNotMatch(frame, /VERBOSE\s*·\s*AUTO/);
  assert.match(frame, /Hemat: 40\.0k \(80% cache\)/);
});


test("All 13 TUI themes enforce 3-tier text > muted > subtle hierarchy with clear contrast and no double-dimming", () => {
  const relLum = (hex) => {
    const r = parseInt(hex.slice(1, 3), 16) / 255;
    const g = parseInt(hex.slice(3, 5), 16) / 255;
    const b = parseInt(hex.slice(5, 7), 16) / 255;
    const lin = (c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
    return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
  };
  const ratio = (a, b) => {
    const l1 = relLum(a);
    const l2 = relLum(b);
    return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
  };

  for (const preset of THEME_PRESETS) {
    const { bg, surface, text, muted, subtle } = preset.tokens;
    const textOnBg = ratio(text, bg);
    const textOnSurf = ratio(text, surface);
    const mutedOnBg = ratio(muted, bg);
    const mutedOnSurf = ratio(muted, surface);
    const subtleOnBg = ratio(subtle, bg);
    const subtleOnSurf = ratio(subtle, surface);
    const textVsMuted = ratio(text, muted);
    const mutedVsSubtle = ratio(muted, subtle);
    assert.ok(textOnBg >= 7.0, `${preset.id}: text on bg contrast ${textOnBg.toFixed(2)} < 7.0`);
    assert.ok(textOnSurf >= 6.5, `${preset.id}: text on surface contrast ${textOnSurf.toFixed(2)} < 6.5`);
    assert.ok(mutedOnBg >= 4.7 && mutedOnBg <= 6.3, `${preset.id}: muted on bg contrast ${mutedOnBg.toFixed(2)} out of [4.7, 6.3]`);
    assert.ok(mutedOnSurf >= 4.3, `${preset.id}: muted on surface contrast ${mutedOnSurf.toFixed(2)} < 4.3`);
    assert.ok(subtleOnBg >= 2.25 && subtleOnBg <= 2.65, `${preset.id}: subtle on bg contrast ${subtleOnBg.toFixed(2)} out of [2.25, 2.65]`);
    assert.ok(subtleOnSurf >= 2.0, `${preset.id}: subtle on surface contrast ${subtleOnSurf.toFixed(2)} < 2.0`);
    assert.ok(textVsMuted >= 1.7, `${preset.id}: text/muted separation ${textVsMuted.toFixed(2)} < 1.7`);
    assert.ok(mutedVsSubtle >= 2.05, `${preset.id}: muted/subtle separation ${mutedVsSubtle.toFixed(2)} < 2.05`);
  }

  // Verify truecolor Rose Pine uses distinct subtle (#58546E -> 88;84;110) for ^B hide & Working tree bersih
  // vs muted (#908CAA -> 144;140;170) for Turns/Files, without \x1b[2m double-dimming
  const prevColorTerm = process.env.COLORTERM;
  const prevNoColor = process.env.NO_COLOR;
  process.env.COLORTERM = "truecolor";
  delete process.env.NO_COLOR;
  let rendered;
  try {
    rendered = renderTuiFrame(
      {
        workspaceRoot: "D:\\proj",
        workspaceName: "proj",
        gitBranch: "main",
        workspaceFiles: ["AGENTS.md"],
        gitChangedFiles: [],
        sidebarOpen: true,
        config: { model: "gemini-4-neon", theme: "rose-pine", showThinking: true, verbose: false },
        usageTotals: { prompt: 1000, completion: 200, total: 1200 },
        input: "",
        cursor: 0,
        scrollOffset: 0,
        hasUnreadBelow: false,
        busy: false,
        busyStartedAt: 0,
        statusText: "",
        spinnerFrame: 0,
        timeline: [
          { kind: "user", text: "cek tema" },
          { kind: "assistant", reasoning: "Analisis singkat", text: "OK" },
        ],
        modal: null,
        modalIdx: 0,
        slashIdx: 0,
        pendingConfirm: null,
        toast: "",
      },
      120,
      28
    );
  } finally {
    if (prevColorTerm === undefined) delete process.env.COLORTERM;
    else process.env.COLORTERM = prevColorTerm;
    if (prevNoColor === undefined) delete process.env.NO_COLOR;
    else process.env.NO_COLOR = prevNoColor;
  }
  assert.doesNotMatch(rendered.frame, /\x1b\[2m\x1b\[38;2;(?:144;140;170|88;84;110)m/);
  assert.match(rendered.frame, /\x1b\[38;2;144;140;170mTurns:/);
  assert.match(rendered.frame, /\x1b\[38;2;88;84;110m\^B hide/);
  assert.match(rendered.frame, /\x1b\[38;2;88;84;110mWorking tree bersih/);
});

test("Timeline renders elapsed seconds and token count below completed assistant replies", () => {
  assert.equal(
    formatAssistantReplyMeta({
      durationMs: 2340,
      usage: { prompt_tokens: 1200, completion_tokens: 300, total_tokens: 1500 },
    }),
    "2.3s · 1.5k tok (in 1.2k · out 300)"
  );
  assert.equal(
    formatAssistantReplyMeta({
      durationMs: 65000,
      usage: { total_tokens: 420 },
    }),
    "1m 05s · 420 tok"
  );
  assert.equal(formatAssistantReplyMeta(null), "");

  const doneFrame = stripAnsi(
    renderTuiFrame(
      {
        workspaceName: "agentik-code",
        gitBranch: "main",
        workspaceFiles: ["AGENTS.md"],
        gitChangedFiles: [],
        sidebarOpen: false,
        config: { model: "gemini-4-hydrogen", showThinking: true, verbose: false },
        usageTotals: { prompt: 1200, completion: 300, total: 1500 },
        timeline: [
          { kind: "user", text: "Halo" },
          {
            kind: "assistant",
            text: "Halo juga!",
            streaming: false,
            telemetry: {
              step: 1,
              model: "gemini-4-hydrogen",
              durationMs: 1850,
              usage: { prompt_tokens: 1200, completion_tokens: 300, total_tokens: 1500 },
            },
          },
        ],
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
      },
      100,
      24
    ).frame
  );
  const doneLines = doneFrame.split("\n");
  const replyIdx = doneLines.findIndex((l) => l.includes("Halo juga!"));
  const metaIdx = doneLines.findIndex((l) => l.includes("1.9s · 1.5k tok (in 1.2k · out 300)"));
  assert.ok(replyIdx >= 0, "expected assistant reply line");
  assert.equal(metaIdx, replyIdx + 1, "expected seconds & token meta directly below assistant reply");

  // Should not show meta footer while still streaming
  const streamingFrame = stripAnsi(
    renderTuiFrame(
      {
        workspaceName: "agentik-code",
        gitBranch: "main",
        workspaceFiles: ["AGENTS.md"],
        gitChangedFiles: [],
        sidebarOpen: false,
        config: { model: "gemini-4-hydrogen", showThinking: true, verbose: false },
        usageTotals: { prompt: 0, completion: 0, total: 0 },
        timeline: [
          {
            kind: "assistant",
            text: "Sedang menjawab...",
            streaming: true,
            telemetry: { durationMs: 500, usage: { total_tokens: 100 } },
          },
        ],
        input: "",
        cursor: 0,
        scrollOffset: 0,
        busy: true,
        busyStartedAt: Date.now() - 1000,
        statusText: "Menulis...",
        spinnerFrame: 1,
        modal: null,
        modalIdx: 0,
        slashIdx: 0,
        pendingConfirm: null,
        toast: "",
      },
      100,
      24
    ).frame
  );
  assert.doesNotMatch(streamingFrame, /0\.5s · 100 tok/);
});

test("Prompt queue restores queued prompt on abort or turn failure and renders compact preview strip", () => {
  // 1. Success runs next queued prompt
  const q1 = ["jalankan npm test", "update readme"];
  const runRes = resolveQueuedPromptsAfterTurn(q1, { aborted: false, failed: false, currentInput: "" });
  assert.deepEqual(runRes, { action: "run", nextPrompt: "jalankan npm test" });
  assert.deepEqual(q1, ["update readme"]);

  // 2. Failure restores first queued prompt and drops extras instead of running blindly
  const q2 = ["commit perubahan", "push"];
  const failRes = resolveQueuedPromptsAfterTurn(q2, { aborted: false, failed: true, currentInput: "" });
  assert.deepEqual(failRes, {
    action: "restore",
    reason: "failed",
    restoredInput: "commit perubahan",
    droppedCount: 1,
  });
  assert.equal(q2.length, 0);

  // 3. Abort with existing draft input keeps draft intact and clears queue
  const q3 = ["lanjutan"];
  const abortRes = resolveQueuedPromptsAfterTurn(q3, { aborted: true, failed: false, currentInput: "draft" });
  assert.deepEqual(abortRes, {
    action: "restore",
    reason: "aborted",
    restoredInput: null,
    droppedCount: 1,
  });
  assert.equal(q3.length, 0);

  // 3b. Forced steer abort (Alt+Enter) immediately runs first queued prompt instead of restoring
  const q4 = ["fokus ke file B", "tes ulang"];
  const forceRes = resolveQueuedPromptsAfterTurn(q4, { aborted: true, failed: false, forcedSteer: true, currentInput: "" });
  assert.deepEqual(forceRes, { action: "run", nextPrompt: "fokus ke file B" });
  assert.deepEqual(q4, ["tes ulang"]);

  // 4. Compact 24-row frame shows queued prompt preview strip cleanly
  const frame = stripAnsi(
    renderTuiFrame(
      {
        workspaceName: "agentik-code",
        gitBranch: "main",
        workspaceFiles: ["AGENTS.md"],
        gitChangedFiles: [],
        sidebarOpen: false,
        config: { model: "gemini-4-hydrogen", showThinking: true, verbose: false },
        usageTotals: { prompt: 0, completion: 0, total: 0 },
        timeline: [{ kind: "user", text: "sedang jalan" }],
        queuedPrompts: ["jalankan npm test setelah ini"],
        input: "",
        cursor: 0,
        scrollOffset: 0,
        busy: true,
        busyStartedAt: Date.now() - 2000,
        statusText: "Bekerja...",
        spinnerFrame: 1,
        modal: null,
        modalIdx: 0,
        slashIdx: 0,
        pendingConfirm: null,
        toast: "",
      },
      100,
      24
    ).frame
  );
  assert.match(frame, /Antrian \(1\): "jalankan npm test setelah ini"/);
  assert.match(frame, /Esc tarik kembali/);
});

test("Trajectory Inspector supports per-step inline dropdowns, exact click coordinates, and mouse toggle", async () => {
  // 1. toggleTrajectoryStep helper
  assert.deepEqual(toggleTrajectoryStep([], 1, { itemCount: 4 }), [1]);
  assert.deepEqual(toggleTrajectoryStep([1], 3, { itemCount: 4 }), [1, 3]);
  assert.deepEqual(toggleTrajectoryStep([1, 3], 1, { itemCount: 4 }), [3]);
  assert.deepEqual(toggleTrajectoryStep([3], 2, { mode: "expand", itemCount: 4 }), [2, 3]);
  assert.deepEqual(toggleTrajectoryStep([2, 3], 3, { mode: "collapse", itemCount: 4 }), [2]);

  const timeline = [
    { kind: "user", text: "cek bug login\nbaris kedua prompt" },
    {
      kind: "tool",
      id: "t1",
      name: "read_file",
      summary: "read_file(src/auth.js)",
      status: "ok",
      durationMs: 24,
      args: { path: "src/auth.js" },
      preview: "export function login() { return true; }",
    },
    { kind: "assistant", text: "Sudah diperbaiki di src/auth.js.", reasoning: "Analisa alur auth" },
    { kind: "user", text: "lanjut tambah test" },
    { kind: "assistant", text: "Test sudah ditambahkan." },
  ];

  // 2. Per-turn grouping: collapsed turns show only Turn rows; expanding a turn reveals its steps
  const collapsedState = {
    workspaceName: "agentik-code",
    gitBranch: "main",
    workspaceFiles: ["AGENTS.md"],
    gitChangedFiles: [],
    sidebarOpen: false,
    config: { model: "gemini-4-hydrogen", showThinking: true, verbose: false },
    usageTotals: { prompt: 10, completion: 5, total: 15 },
    timeline,
    input: "",
    cursor: 0,
    scrollOffset: 0,
    busy: false,
    modal: "trajectory",
    modalIdx: 0,
    trajectoryExpanded: [],
    trajectoryScroll: 0,
    slashIdx: 0,
    pendingConfirm: null,
    toast: "",
  };
  const collapsedView = buildTrajectoryView(collapsedState, { maxRows: 16, maxWidth: 94 });
  assert.equal(collapsedView.turnCount, 2);
  assert.deepEqual(collapsedView.selectableStepIdxs, [0, 4]);
  assert.equal(collapsedView.rows.length, 2);
  const collapsedRendered = stripAnsi(renderTuiFrame(collapsedState, 100, 30).frame);
  assert.match(collapsedRendered, /TRAJECTORY INSPECTOR · 2 TURN · 6 LANGKAH/);
  assert.match(collapsedRendered, /▸ ■ Turn 1: cek bug login \(3 langkah\)/);
  assert.match(collapsedRendered, /▸ ■ Turn 2: lanjut tambah test \(1 langkah\)/);
  assert.doesNotMatch(collapsedRendered, /read_file\(src\/auth\.js\)/);

  // 2b. Multi-step inline expansion inside Turn 1 & exact row coordinate alignment (listTopRow = 9 => line index 8)
  const state = {
    ...collapsedState,
    trajectoryExpanded: [0, 1],
  };

  const view = buildTrajectoryView(state, { maxRows: 16, maxWidth: 94 });
  assert.equal(view.listTopRow, 9);
  assert.equal(view.expandedSet.size, 2);
  assert.deepEqual(view.selectableStepIdxs, [0, 1, 2, 3, 4]);

  const rendered = stripAnsi(renderTuiFrame(state, 100, 30).frame);
  const lines = rendered.split("\n");
  assert.match(lines[view.listTopRow - 1], /▾ ■ Turn 1: cek bug login \(3 langkah\)/);
  assert.match(rendered, /baris kedua prompt/);
  assert.match(rendered, /▾ ✓ read_file\(src\/auth\.js\) \(24 ms\)/);
  assert.match(rendered, /export function login\(\) \{ return true; \}/);
  assert.match(rendered, /2 terbuka/);

  // 3. Interactive mouse click on Turn 1 expands its steps, clicking Turn 1 again collapses them
  const mouseEmitter = new EventEmitter();
  const instance = renderInk(
    React.createElement(AgentikTuiApp, {
      workspaceRoot: process.cwd(),
      config: { model: "gemini-4-hydrogen", autoApprove: false, showThinking: true, verbose: false },
      usageTotals: { prompt: 0, completion: 0, total: 0 },
      initialSession: { id: "sess_traj_click", timeline },
      mouseEmitter,
    })
  );
  try {
    await new Promise((r) => setTimeout(r, 80));
    // Open Trajectory Inspector via Ctrl+T (\x14)
    instance.stdin.write("\x14");
    await new Promise((r) => setTimeout(r, 80));
    let plain = stripAnsi(instance.lastFrame() || "");
    assert.match(plain, /TRAJECTORY INSPECTOR · 2 TURN · 6 LANGKAH/);
    assert.match(plain, /▸ ■ Turn 1: cek bug login \(3 langkah\)/);
    assert.match(plain, /▸ ■ Turn 2: lanjut tambah test \(1 langkah\)/);
    assert.doesNotMatch(plain, /read_file\(src\/auth\.js\)/);
    assert.doesNotMatch(plain, /baris kedua prompt/);

    // Click row 9 (Turn 1) to expand Turn 1 dropdown and reveal its child steps
    mouseEmitter.emit("pointer", { action: "down", x: 10, y: 9 });
    await new Promise((r) => setTimeout(r, 60));
    plain = stripAnsi(instance.lastFrame() || "");
    assert.match(plain, /▾ ■ Turn 1: cek bug login \(3 langkah\)/);
    assert.match(plain, /baris kedua prompt/);
    assert.match(plain, /▸ ✓ read_file\(src\/auth\.js\) \(24 ms\)/);

    // Click row 11 (child step: read_file) to expand step detail inline
    mouseEmitter.emit("pointer", { action: "down", x: 10, y: 11 });
    await new Promise((r) => setTimeout(r, 60));
    plain = stripAnsi(instance.lastFrame() || "");
    assert.match(plain, /▾ ✓ read_file\(src\/auth\.js\) \(24 ms\)/);
    assert.match(plain, /export function login\(\) \{ return true; \}/);

    // Click row 9 (Turn 1) again to collapse Turn 1 and its expanded child steps
    mouseEmitter.emit("pointer", { action: "down", x: 10, y: 9 });
    await new Promise((r) => setTimeout(r, 60));
    plain = stripAnsi(instance.lastFrame() || "");
    assert.match(plain, /▸ ■ Turn 1: cek bug login \(3 langkah\)/);
    assert.doesNotMatch(plain, /read_file\(src\/auth\.js\)/);
    assert.doesNotMatch(plain, /baris kedua prompt/);
  } finally {
    instance.unmount();
  }
});

test("TUI renders dedicated animated COMPACTING indicator with low-CPU animation intervals", async () => {
  const { BUSY_FOOTER_ANIM_INTERVAL_MS, formatBusyFooterAnsiLine, formatTimelineSpinnersAnsi, getFooterChevronFlow, renderShimmerText } = await import("../src/tui/ink/InputBar.js");
  const {
    BUSY_SPINNER_INTERVAL_MS,
    DIRECT_ANSI_SPINNER_INTERVAL_MS,
    REASONING_BUMP_INTERVAL_MS,
    REVEAL_SPINNER_INTERVAL_MS,
    STREAM_BUMP_INTERVAL_MS,
    TIMELINE_PHASE_SYNC_MS,
  } = await import("../src/tui/ink/App.js");
  assert.ok(BUSY_FOOTER_ANIM_INTERVAL_MS >= 1000, "Footer animation must stay unified at <= 1 FPS (no separate InputBar setInterval)");
  assert.ok(BUSY_SPINNER_INTERVAL_MS >= 1000, "Full-app busy ticker must stay <= 1 FPS");
  assert.ok(STREAM_BUMP_INTERVAL_MS >= 120, "Stream bump throttle must avoid excessive Ink full-screen rasterizations");
  assert.ok(REASONING_BUMP_INTERVAL_MS >= 500, "Reasoning delta throttle must avoid high-FPS Yoga reflows while thinking");
  assert.ok(DIRECT_ANSI_SPINNER_INTERVAL_MS >= 60 && DIRECT_ANSI_SPINNER_INTERVAL_MS <= 120, "Direct ANSI footer overlay should run smoothly at ~8-16 FPS");
  assert.ok(TIMELINE_PHASE_SYNC_MS >= 1000 && TIMELINE_PHASE_SYNC_MS <= 1000, "Timeline phase/timer React sync must stay at 1s (<= 1 FPS, synced with footer seconds)");
  assert.ok(REVEAL_SPINNER_INTERVAL_MS >= 120, "Diff reveal interval must stay low-CPU");

  // Direct ANSI 1-cell Timeline spinner overlay updates only the spinner glyph without erasing the row (protects Sidebar/scrollbar)
  const tlSpinnerAnsi = formatTimelineSpinnersAnsi(
    [{ row: 6, col: 4, tone: "cyan" }],
    2,
    { bg: "#08090A", amber: "#F5C56B", goldBright: "#FDE68A", cyan: "#38BDF8" }
  );
  assert.ok(tlSpinnerAnsi.startsWith("\x1b[?2026h\x1b7\x1b[6;4H"), "Timeline spinner ANSI must target exact 1-based row/col with sync output");
  assert.ok(tlSpinnerAnsi.endsWith("\x1b8\x1b[?2026l"), "Timeline spinner ANSI must restore cursor and end sync output");
  assert.ok(!tlSpinnerAnsi.includes("\x1b[2K"), "Timeline spinner ANSI must never erase full line");
  assert.equal(stripAnsi(tlSpinnerAnsi).replace(/\x1b[78]/g, ""), "⠹");
  assert.equal(formatTimelineSpinnersAnsi([], 2, {}), "");

  // Shimmer text sweeps smoothly without altering plain text
  const shimmerA = renderShimmerText("gemini-4-hydrogen", 2, "#38BDF8", "#FDE68A");
  const shimmerB = renderShimmerText("gemini-4-hydrogen", 8, "#38BDF8", "#FDE68A");
  assert.equal(stripAnsi(shimmerA), "gemini-4-hydrogen");
  assert.notEqual(shimmerA, shimmerB, "Shimmer gradient should advance smoothly across frames");

  // Direct ANSI 1-line footer overlay renders cleanly with synchronized output, cursor save/restore, and exact row targeting
  const ansiFooter = formatBusyFooterAnsiLine(
    {
      busy: true,
      busyStartedAt: Date.now() - 4000,
      spinnerFrame: 3,
      statusText: "gemini-4-hydrogen sedang berpikir...",
      config: { model: "gemini-4-hydrogen" },
      queuedPrompts: ["next task"],
      timeline: [],
    },
    { bg: "#08090A", amber: "#F5C56B", goldBright: "#FDE68A", cyan: "#38BDF8", muted: "#74849C" },
    100,
    24
  );
  assert.ok(ansiFooter.startsWith("\x1b[?2026h\x1b7\x1b[24;1H"), "Direct ANSI overlay must use sync output, save cursor, and target bottom row");
  assert.ok(ansiFooter.endsWith("\x1b8\x1b[?2026l"), "Direct ANSI overlay must restore cursor and end sync output");
  const plainFooter = stripAnsi(ansiFooter).replace(/\x1b[78]/g, "");
  assert.deepEqual(
    [0, 1, 2, 3, 4].map((f) => getFooterChevronFlow(f).plain),
    ["››···", "·››··", "··››·", "···››", "›···›"],
    "Chevron Flow / Warp should cycle cleanly across 5 cells"
  );
  assert.match(plainFooter, /···››  gemini-4-hydrogen/);
  assert.match(plainFooter, /Antrian: 1 · Ctrl\+C batal/);

  const now = Date.now();
  const base = {
    workspaceName: "agentik-code",
    gitBranch: "main",
    workspaceFiles: ["src/app.js"],
    gitChangedFiles: [],
    sidebarOpen: false,
    config: { model: "gemini-4-hydrogen", autoApprove: false, showThinking: true, verbose: false },
    usageTotals: { prompt: 165000, completion: 4000, total: 169000 },
    lastPromptTokens: 165000,
    collapsedBlocks: false,
    trajectoryPeek: false,
    timeline: [{ kind: "user", text: "lanjut refactor" }],
    input: "",
    cursor: 0,
    scrollOffset: 0,
    hasUnreadBelow: false,
    busy: true,
    busyStartedAt: now - 3000,
    statusText: "Meringkas riwayat percakapan via LLM...",
    spinnerFrame: 2,
    modal: null,
    modalIdx: 0,
    slashIdx: 0,
    fileIdx: 0,
    pendingConfirm: null,
    toast: "",
  };

  const frame = stripAnsi(renderTuiFrame(base, 110, 24).frame);
  assert.match(frame, /╭─ ⠹ Compacting · ▱▰▰▱▱ ─+ \d+s ─╮/);
  assert.match(frame, /│ Menyusun ringkasan terstruktur via LLM\.\.\./);
  assert.match(frame, /[›·]{5}  Meringkas riwayat percakapan via LLM\.\.\. · gemini-4-hydrogen · ⏱ [234]s/);
});

test("Timeline smooth scroll uses ease-out stepping and keeps stable displayHeight on first scroll", async () => {
  const { computeSmoothScrollStep, SMOOTH_SCROLL_FRAME_MS } = await import("../src/tui/ink/App.js");
  assert.ok(SMOOTH_SCROLL_FRAME_MS >= 16 && SMOOTH_SCROLL_FRAME_MS <= 40, "Smooth scroll frame interval should feel fluid");
  assert.equal(computeSmoothScrollStep(5, 5), 0);
  // 3-line wheel notch glides 1 line per frame
  assert.equal(computeSmoothScrollStep(0, 3), 1);
  assert.equal(computeSmoothScrollStep(1, 3), 1);
  assert.equal(computeSmoothScrollStep(2, 3), 1);
  // 8-line PgUp eases out cleanly (3 -> 2 -> 1 -> 1 -> 1)
  const steps = [];
  let pos = 0;
  while (pos !== 8) {
    const s = computeSmoothScrollStep(pos, 8);
    steps.push(s);
    pos += s;
  }
  assert.deepEqual(steps, [3, 2, 1, 1, 1]);
  assert.equal(computeSmoothScrollStep(8, 5), -1);

  // Overflowing timeline preserves constant displayHeight between scrollOffset=0 and scrollOffset=1 (no 1-row jump)
  const longTimeline = Array.from({ length: 18 }, (_, i) => ({
    kind: i % 2 === 0 ? "user" : "assistant",
    text: `Pesan panjang nomor ${i + 1} untuk menguji stabilitas tinggi viewport saat mulai scroll.`,
  }));
  const base = {
    workspaceName: "agentik-code",
    gitBranch: "main",
    workspaceFiles: [],
    gitChangedFiles: [],
    sidebarOpen: false,
    config: { model: "gemini-4-hydrogen", autoApprove: false, showThinking: true, verbose: false },
    usageTotals: { prompt: 0, completion: 0, total: 0 },
    collapsedBlocks: false,
    trajectoryPeek: false,
    timeline: longTimeline,
    input: "",
    cursor: 0,
    scrollOffset: 0,
    hasUnreadBelow: false,
    busy: false,
    statusText: "",
    spinnerFrame: 0,
    modal: null,
    modalIdx: 0,
    slashIdx: 0,
    fileIdx: 0,
    pendingConfirm: null,
    toast: "",
  };
  const atBottom = renderTuiFrame(base, 90, 20);
  const scrolledOne = renderTuiFrame({ ...base, scrollOffset: 1 }, 90, 20);
  assert.ok(atBottom.maxScroll > 0, "Long timeline should overflow viewport");
  assert.equal(atBottom.visibleClickTargets.length, scrolledOne.visibleClickTargets.length, "displayHeight must not jump by 1 row when starting to scroll");
  assert.equal(atBottom.maxScroll, scrolledOne.maxScroll);
});

test("createSynchronizedStdout brackets TTY writes with DEC 2026 and preserves stream methods", async () => {
  const { EventEmitter } = await import("node:events");
  const { createSynchronizedStdout, SYNC_OUTPUT_START, SYNC_OUTPUT_END } = await import("../src/tui/app.js");

  const nonTty = { isTTY: false, write: () => true };
  assert.equal(createSynchronizedStdout(nonTty), nonTty, "Non-TTY streams should pass through untouched");

  const written = [];
  const fakeTty = Object.assign(new EventEmitter(), {
    isTTY: true,
    columns: 120,
    rows: 40,
    write(chunk) {
      written.push(chunk);
      return true;
    },
  });

  const synced = createSynchronizedStdout(fakeTty);
  assert.equal(synced.columns, 120);
  assert.equal(synced.rows, 40);
  let resized = false;
  synced.on("resize", () => {
    resized = true;
  });
  fakeTty.emit("resize");
  assert.equal(resized, true, "Bound EventEmitter methods should work on the proxy");

  synced.write("hello frame");
  synced.write("");
  synced.write(`${SYNC_OUTPUT_START}already wrapped${SYNC_OUTPUT_END}`);
  assert.equal(written[0], `${SYNC_OUTPUT_START}hello frame${SYNC_OUTPUT_END}`);
  assert.equal(written[1], "");
  assert.equal(written[2], `${SYNC_OUTPUT_START}already wrapped${SYNC_OUTPUT_END}`, "Should not double-wrap DEC 2026 markers");
});

test("computeWheelScrollDelta accelerates smoothly on rapid streaks and caps at 8 lines", async () => {
  const { computeWheelScrollDelta, SMOOTH_SCROLL_FRAME_MS } = await import("../src/tui/ink/App.js");
  assert.equal(SMOOTH_SCROLL_FRAME_MS, 16, "Smooth scroll frame interval should match 60 FPS");
  assert.equal(computeWheelScrollDelta("up", 0), 3);
  assert.equal(computeWheelScrollDelta("up", 1), 3);
  assert.equal(computeWheelScrollDelta("up", 2), 4);
  assert.equal(computeWheelScrollDelta("up", 4), 5);
  assert.equal(computeWheelScrollDelta("up", 10), 8);
  assert.equal(computeWheelScrollDelta("up", 20), 8);
  assert.equal(computeWheelScrollDelta("down", 0), -3);
  assert.equal(computeWheelScrollDelta("down", 6), -6);
  assert.equal(computeWheelScrollDelta("down", 12), -8);
  assert.equal(computeWheelScrollDelta("left", 3), 0);
});

test("parseSseStream resolves immediately on [DONE] without waiting for slow socket close", async () => {
  const encoder = new TextEncoder();
  let cancelledStandard = false;
  const hangingStandardStream = new ReadableStream({
    start(controller) {
      controller.enqueue(
        encoder.encode(
          'data: {"choices":[{"delta":{"content":"Halo "},"finish_reason":null}]}\n\n' +
            'data: {"choices":[{"delta":{"content":"bro!"},"finish_reason":"stop"}]}\n\n' +
            'data: {"choices":[],"usage":{"prompt_tokens":120,"completion_tokens":8,"total_tokens":128}}\n\n' +
            'data: [DONE]\n\n'
        )
      );
      // Intentionally do NOT call controller.close() to simulate a slow-closing proxy
    },
    cancel() {
      cancelledStandard = true;
    },
  });

  const t0 = performance.now();
  const res1 = await Promise.race([
    parseSseStream(hangingStandardStream),
    new Promise((_, reject) => setTimeout(() => reject(new Error("Timed out waiting for socket close")), 1500)),
  ]);
  assert.ok(performance.now() - t0 < 500, "Should resolve immediately once [DONE] arrives");
  assert.equal(res1.message.content, "Halo bro!");
  assert.equal(res1.finishReason, "stop");
  assert.deepEqual(res1.usage, { prompt_tokens: 120, completion_tokens: 8, total_tokens: 128 });
  assert.equal(cancelledStandard, true, "Reader should be cancelled cleanly after [DONE]");

  // Also handle trailing [DONE] with single newline (no blank line) while socket stays open
  let cancelledTrailing = false;
  const hangingTrailingStream = new ReadableStream({
    start(controller) {
      controller.enqueue(
        encoder.encode(
          'data: {"choices":[{"delta":{"content":"Cepat"},"finish_reason":"stop"}]}\n' +
            'data: {"choices":[],"usage":{"prompt_tokens":50,"completion_tokens":5,"total_tokens":55}}\n' +
            'data: [DONE]\n'
        )
      );
    },
    cancel() {
      cancelledTrailing = true;
    },
  });

  const res2 = await Promise.race([
    parseSseStream(hangingTrailingStream),
    new Promise((_, reject) => setTimeout(() => reject(new Error("Timed out on trailing [DONE]")), 1500)),
  ]);
  assert.equal(res2.message.content, "Cepat");
  assert.deepEqual(res2.usage, { prompt_tokens: 50, completion_tokens: 5, total_tokens: 55 });
  assert.equal(cancelledTrailing, true);
});

test("Timeline Thinking card displays per-step elapsed seconds while footer keeps total turn elapsed seconds", () => {
  const now = Date.now();
  const base = {
    workspaceName: "agentik-code",
    gitBranch: "main",
    workspaceFiles: [],
    gitChangedFiles: [],
    sidebarOpen: false,
    config: { model: "gemini-4-hydrogen", autoApprove: false, showThinking: true, verbose: false },
    usageTotals: { prompt: 0, completion: 0, total: 0 },
    collapsedBlocks: false,
    trajectoryPeek: false,
    timeline: [
      { kind: "user", text: "Cek kode" },
      {
        kind: "assistant",
        step: 3,
        startedAt: now - 4000,
        reasoning: "Menganalisis langkah ketiga",
        text: "",
        streaming: true,
      },
    ],
    input: "",
    cursor: 0,
    scrollOffset: 0,
    hasUnreadBelow: false,
    busy: true,
    busyStartedAt: now - 30000,
    stepStartedAt: now - 4000,
    currentStep: 3,
    statusText: "gemini-4-hydrogen sedang berpikir...",
    spinnerFrame: 2,
    modal: null,
    modalIdx: 0,
    slashIdx: 0,
    fileIdx: 0,
    pendingConfirm: null,
    toast: "",
  };

  const frame = stripAnsi(renderTuiFrame(base, 110, 24).frame);
  // Timeline card shows ~4s for current step, not 30s
  assert.match(frame, /╭─ .* Thinking(?: ▾)? · Step 3 ─+ [345]s ─╮/);
  // Footer keeps total turn elapsed time (~30s)
  assert.match(frame, /⏱ (29|30|31)s/);
});

test("AgentikTuiView memo keys refresh Header on planMode toggle, welcome banner on latestWorkspaceSession, and Timeline on non-tail tool update", async () => {
  const { AgentikTuiView } = await import("../src/tui/ink/App.js");
  const makeState = (overrides = {}) => ({
    workspaceName: "agentik-code",
    gitBranch: "main",
    workspaceFiles: [],
    gitChangedFiles: [],
    sidebarOpen: false,
    config: { model: "gemini-4-hydrogen", autoApprove: false, planMode: false, showThinking: true, verbose: false },
    usageTotals: { prompt: 0, completion: 0, total: 0 },
    collapsedBlocks: false,
    trajectoryPeek: false,
    timeline: [],
    timelineVersion: 0,
    latestWorkspaceSession: null,
    input: "",
    cursor: 0,
    scrollOffset: 0,
    hasUnreadBelow: false,
    busy: false,
    modal: null,
    modalIdx: 0,
    slashIdx: 0,
    fileIdx: 0,
    pendingConfirm: null,
    toast: "",
    ...overrides,
  });

  const state = makeState();
  const app = renderInk(React.createElement(AgentikTuiView, { state, cols: 110, rows: 24 }));
  try {
    const initialFrame = stripAnsi(app.lastFrame() || "");
    assert.match(initialFrame, /SAFE/);
    assert.doesNotMatch(initialFrame, /\bPLAN\b/);
    assert.doesNotMatch(initialFrame, /sesi-terbaru/);

    // 1. Toggle planMode only -> Header memo must re-render with PLAN badge
    state.config = { ...state.config, planMode: true };
    app.rerender(React.createElement(AgentikTuiView, { state: { ...state }, cols: 110, rows: 24 }));
    const planFrame = stripAnsi(app.lastFrame() || "");
    assert.match(planFrame, /\bPLAN\b/);

    // 2. Update latestWorkspaceSession only -> Welcome Timeline memo must re-render
    state.latestWorkspaceSession = { id: "sesi-terbaru", title: "Audit bug terakhir", updatedAt: Date.now() };
    app.rerender(React.createElement(AgentikTuiView, { state: { ...state }, cols: 110, rows: 24 }));
    const resumeFrame = stripAnsi(app.lastFrame() || "");
    assert.match(resumeFrame, /Audit bug terakhir/);

    // 3. Parallel tools: non-tail tool finishes after tail tool -> timelineVersion bump refreshes Timeline
    const toolA = { kind: "tool", id: "t1", name: "read_file", summary: "read_file(a.js)", status: "running", liveOutput: "", preview: "", fullPreview: "" };
    const toolB = { kind: "tool", id: "t2", name: "read_file", summary: "read_file(b.js)", status: "ok", durationMs: 12, liveOutput: "", preview: "ok b", fullPreview: "ok b" };
    state.timeline = [toolA, toolB];
    state.timelineVersion = 1;
    app.rerender(React.createElement(AgentikTuiView, { state: { ...state }, cols: 110, rows: 24 }));
    const runningFrame = stripAnsi(app.lastFrame() || "");
    assert.match(runningFrame, /read_file\(a\.js\)/);

    toolA.status = "ok";
    toolA.durationMs = 25;
    toolA.preview = "hasil-tool-a";
    toolA.fullPreview = "hasil-tool-a";
    state.timelineVersion = 2;
    app.rerender(React.createElement(AgentikTuiView, { state: { ...state }, cols: 110, rows: 24 }));
    const doneFrame = stripAnsi(app.lastFrame() || "");
    assert.match(doneFrame, /25 ms/);
    assert.match(doneFrame, /hasil-tool-a/);
  } finally {
    app.unmount();
  }
});

test("WelcomeScreen renders 6-line 3D Shadow crest on wide terminals and compact 2-line fallback on narrow terminals", () => {
  const base = {
    workspaceName: "agentik-code",
    gitBranch: "main",
    workspaceFiles: [],
    gitChangedFiles: [],
    sidebarOpen: false,
    config: { model: "gemini-4-hydrogen", autoApprove: false, planMode: false, showThinking: true, verbose: false },
    usageTotals: { prompt: 0, completion: 0, total: 0 },
    collapsedBlocks: false,
    trajectoryPeek: false,
    timeline: [],
    timelineVersion: 0,
    latestWorkspaceSession: null,
    input: "",
    cursor: 0,
    scrollOffset: 0,
    hasUnreadBelow: false,
    busy: false,
    modal: null,
    modalIdx: 0,
    slashIdx: 0,
    fileIdx: 0,
    pendingConfirm: null,
    toast: "",
  };

  const wideFrame = stripAnsi(renderTuiFrame(base, 110, 28).frame);
  assert.match(wideFrame, /█████╗\s+██████╗\s+███████╗/);
  assert.match(wideFrame, /C O D E/);

  // Slash autocomplete popup (e.g. typing /theme) must NOT shrink or clip the 6-line crest
  const slashPopupFrame = stripAnsi(renderTuiFrame({ ...base, input: "/theme", cursor: 6 }, 110, 24).frame);
  assert.match(slashPopupFrame, /█████╗\s+██████╗\s+███████╗/);

  // Sidebar open + latestWorkspaceSession on a 108x25 terminal must keep top crest row unclipped
  const sidebarSessionFrame = stripAnsi(
    renderTuiFrame(
      {
        ...base,
        sidebarOpen: true,
        latestWorkspaceSession: {
          id: "sess-1",
          title: "Refactor TUI layout",
          updatedAt: Date.now() - 60_000,
          messageCount: 6,
        },
      },
      108,
      25
    ).frame
  );
  assert.match(sidebarSessionFrame, /█████╗\s+██████╗\s+███████╗/);
  assert.match(sidebarSessionFrame, /Sesi terakhir:/);

  // Switching theme keeps the 6-line crest intact
  const themedFrame = stripAnsi(
    renderTuiFrame({ ...base, config: { ...base.config, theme: "opencode" } }, 110, 24).frame
  );
  assert.match(themedFrame, /█████╗\s+██████╗\s+███████╗/);

  const narrowFrame = stripAnsi(renderTuiFrame(base, 58, 24).frame);
  assert.match(narrowFrame, /▄▀█ █▀▀ █▀▀/);
  assert.doesNotMatch(narrowFrame, /█████╗/);
});

test("copyToClipboard on Linux falls back to OSC 52 (including tmux passthrough) and supports WSL clip.exe", async () => {
  const { copyToClipboard, buildOsc52Sequence } = await import("../src/tui/console.js");
  const failSpawn = () => ({ error: new Error("ENOENT"), status: null });

  // 1. Linux without wl-copy/xclip/xsel -> OSC 52 fallback on TTY
  let written = "";
  const ttyStdout = { isTTY: true, write: (chunk) => { written += chunk; return true; } };
  const res = copyToClipboard("halo linux", {
    platform: "linux",
    env: {},
    stdout: ttyStdout,
    spawnSyncImpl: failSpawn,
  });
  assert.equal(res.ok, true);
  assert.equal(res.method, "osc52");
  assert.equal(written, buildOsc52Sequence("halo linux", {}));
  assert.ok(written.startsWith("\x1b]52;c;") && written.endsWith("\x07"));

  // 2. Inside tmux -> wraps OSC 52 in DCS passthrough
  let tmuxOut = "";
  const tmuxStdout = { isTTY: true, write: (chunk) => { tmuxOut += chunk; return true; } };
  const resTmux = copyToClipboard("halo tmux", {
    platform: "linux",
    env: { TMUX: "/tmp/tmux-1000/default,123,0" },
    stdout: tmuxStdout,
    spawnSyncImpl: failSpawn,
  });
  assert.equal(resTmux.ok, true);
  assert.equal(resTmux.method, "osc52");
  assert.ok(tmuxOut.startsWith("\x1bPtmux;\x1b\x1b]52;c;") && tmuxOut.endsWith("\x1b\\"));

  // 3. WSL -> uses clip.exe before Linux tools
  let calledCmd = "";
  const resWsl = copyToClipboard("halo wsl", {
    platform: "linux",
    env: { WSL_DISTRO_NAME: "Ubuntu" },
    stdout: { isTTY: false, write: () => {} },
    spawnSyncImpl: (cmd) => { calledCmd = cmd; return { error: null, status: 0 }; },
  });
  assert.equal(resWsl.ok, true);
  assert.equal(resWsl.method, "clip.exe");
  assert.equal(calledCmd, "clip.exe");

  // 4. Non-TTY Linux without utilities -> returns actionable error
  const resFail = copyToClipboard("halo", {
    platform: "linux",
    env: {},
    stdout: { isTTY: false, write: () => {} },
    spawnSyncImpl: failSpawn,
  });
  assert.equal(resFail.ok, false);
  assert.match(resFail.error, /xclip|wl-clipboard/i);
});

test("Workspace modal scrolls past 14 entries and lists Windows drives (e.g. D:\\)", async () => {
  const { listWorkspaceBrowserEntries, listWindowsDrives } = await import("../src/session.js");
  const fakeDrives = listWindowsDrives("win32", (p) => p === "C:\\" || p === "D:\\");
  assert.deepEqual(fakeDrives, ["C:\\", "D:\\"]);

  const browser = listWorkspaceBrowserEntries(process.cwd(), process.cwd(), [], {
    platform: "win32",
    drives: ["C:\\", "D:\\"],
  });
  assert.ok(
    browser.some((e) => e.kind === "drive" && e.path === "D:\\"),
    "listWorkspaceBrowserEntries should include D:\\ drive entry on Windows"
  );

  const manyEntries = Array.from({ length: 25 }, (_, i) => ({
    kind: i === 24 ? "drive" : "dir",
    label: i === 24 ? "D:\\" : `folder-${String(i + 1).padStart(2, "0")}/`,
    path: i === 24 ? "D:\\" : `C:\\work\\folder-${i + 1}`,
  }));
  const state = {
    workspaceRoot: "C:\\work",
    workspaceName: "work",
    browseDir: "C:\\work",
    workspaceBrowser: manyEntries,
    gitBranch: "main",
    workspaceFiles: [],
    gitChangedFiles: [],
    sidebarOpen: false,
    config: { model: "gemini-4-hydrogen", theme: "kanagawa", showThinking: true, verbose: false },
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
    modal: "workspace",
    modalIdx: 24,
    slashIdx: 0,
    pendingConfirm: null,
    toast: "",
  };
  const frame = stripAnsi(renderTuiFrame(state, 100, 26).frame);
  assert.match(frame, /25\/25/);
  assert.match(frame, /▸ \[DRIVE\] D:\\/);
  assert.doesNotMatch(frame, /folder-01\//);
});

test("renderInlineMarkdown avoids doubling links when label and URL point to the same target", async () => {
  const { renderInlineMarkdown } = await import("../src/tui/text.js");
  const plain = (s) => stripAnsi(renderInlineMarkdown(s));

  assert.equal(plain("[agentik.my.id](https://agentik.my.id)"), "https://agentik.my.id");
  assert.equal(plain("[https://agentik.my.id/](https://agentik.my.id)"), "https://agentik.my.id");
  assert.equal(plain("[www.example.com/docs](https://example.com/docs/)"), "https://example.com/docs/");
  assert.equal(plain("[`https://agentik.my.id`](https://agentik.my.id)"), "https://agentik.my.id");
  assert.equal(plain("[**agentik.my.id**](https://agentik.my.id)"), "https://agentik.my.id");
  assert.equal(plain("[hi@agentik.my.id](mailto:hi@agentik.my.id)"), "hi@agentik.my.id");
  assert.equal(plain("[Buka https://agentik.my.id](https://agentik.my.id)"), "Buka https://agentik.my.id");
  assert.equal(plain("[Buka agentik.my.id](https://agentik.my.id)"), "Buka agentik.my.id");
  assert.equal(plain("[Buka **agentik.my.id**](https://agentik.my.id)"), "Buka agentik.my.id");
  assert.equal(plain("[https://github.com/org/my\\_repo](https://github.com/org/my_repo)"), "https://github.com/org/my_repo");
  assert.equal(plain("[https://agentik.my.id](https://agentik.my.id \"Agentik\")"), "https://agentik.my.id");
  assert.equal(plain("[agentik.my.id](https://agentik.my.id) (https://agentik.my.id)"), "https://agentik.my.id");
  assert.equal(plain("Kunjungi https://agentik.my.id (https://agentik.my.id) sekarang"), "Kunjungi https://agentik.my.id sekarang");
  assert.equal(plain("[Buka agentik.my.id](https://agentik.my.id/pricing)"), "Buka agentik.my.id (https://agentik.my.id/pricing)");
  assert.equal(plain("[INFO] cek [agentik.my.id](https://agentik.my.id)"), "[INFO] cek https://agentik.my.id");
  assert.equal(plain("[Docs](https://agentik.my.id)"), "Docs (https://agentik.my.id)");
});

test("Ink TUI handles /remember and /memory commands with toast notifications and isolated persistence", async () => {
  const { loadMemoryEntries } = await import("../src/memory.js");
  const prevNoUpdate = process.env.AGENTIK_NO_UPDATE_NOTIFIER;
  process.env.AGENTIK_NO_UPDATE_NOTIFIER = "1";
  const tempHome = mkdtempSync(join(tmpdir(), "agentik-tui-mem-home-"));
  const tempWs = mkdtempSync(join(tmpdir(), "agentik-tui-mem-ws-"));
  const config = {
    model: "gemini-4-hydrogen",
    autoApprove: false,
    showThinking: true,
    verbose: false,
    autoMemory: true,
    memoryHome: tempHome,
  };
  const usageTotals = { prompt: 0, completion: 0, total: 0 };
  const instance = renderInk(
    React.createElement(AgentikTuiApp, {
      workspaceRoot: tempWs,
      config,
      usageTotals,
    })
  );
  const waitTick = (ms = 50) => new Promise((r) => setTimeout(r, ms));
  const submitCommand = async (cmd) => {
    instance.stdin.write(cmd);
    await waitTick(35);
    instance.stdin.write("\r");
    await waitTick(60);
  };
  try {
    assert.equal(resolveSlashEnter("/mem", 0), "/memory");
    assert.equal(resolveSlashEnter("/rem", 0), "/remember");

    await waitTick(60);
    await submitCommand("/remember Selalu pakai ESM murni");
    let plain = stripAnsi(instance.lastFrame() || "");
    assert.match(plain, /Memori proyek disimpan: Selalu pakai ESM murni/);
    assert.equal(loadMemoryEntries("project", tempWs, tempHome).length, 1);

    await submitCommand("/memory");
    plain = stripAnsi(instance.lastFrame() || "");
    assert.match(plain, /Memori Proyek \(1\/60\):/);
    assert.match(plain, /Selalu pakai ESM murni/);

    await submitCommand("/memory off");
    plain = stripAnsi(instance.lastFrame() || "");
    assert.equal(config.autoMemory, false);
    assert.match(plain, /DIMATIKAN/);

    await submitCommand("/memory on");
    plain = stripAnsi(instance.lastFrame() || "");
    assert.equal(config.autoMemory, true);
    assert.match(plain, /DIAKTIFKAN/);

    await submitCommand("/memory del ESM");
    plain = stripAnsi(instance.lastFrame() || "");
    assert.match(plain, /Memori proyek dihapus: Selalu pakai ESM murni/);
    assert.equal(loadMemoryEntries("project", tempWs, tempHome).length, 0);
  } finally {
    instance.unmount();
    if (prevNoUpdate === undefined) delete process.env.AGENTIK_NO_UPDATE_NOTIFIER;
    else process.env.AGENTIK_NO_UPDATE_NOTIFIER = prevNoUpdate;
    rmSync(tempHome, { recursive: true, force: true });
    rmSync(tempWs, { recursive: true, force: true });
  }
});

test("Sidebar renders compact 1-line memory indicator for empty, populated, and OFF states", async () => {
  const { AgentikTuiView } = await import("../src/tui/ink/App.js");
  const makeState = (autoMemory, memoryCounts) => ({
    workspaceName: "demo-app",
    gitBranch: "main",
    gitChangedFiles: [],
    workspaceFiles: ["AGENTS.md", "src/index.js"],
    hasAgentsMd: true,
    memoryCounts,
    sidebarOpen: true,
    config: { model: "gemini-4-hydrogen", autoMemory },
    usageTotals: { prompt: 100, completion: 50, total: 150 },
    timeline: [],
    input: "",
    cursor: 0,
    scrollOffset: 0,
  });

  const emptyView = renderInk(React.createElement(AgentikTuiView, { state: makeState(true, { project: 0, global: 0 }), cols: 110, rows: 24 }));
  try {
    assert.match(stripAnsi(emptyView.lastFrame() || ""), /Memory: ON \(0\)/);
  } finally {
    emptyView.unmount();
  }

  const popView = renderInk(React.createElement(AgentikTuiView, { state: makeState(true, { project: 3, global: 2 }), cols: 110, rows: 24 }));
  try {
    assert.match(stripAnsi(popView.lastFrame() || ""), /Memory: 3 proj · 2 global/);
  } finally {
    popView.unmount();
  }

  const offView = renderInk(React.createElement(AgentikTuiView, { state: makeState(false, { project: 3, global: 2 }), cols: 110, rows: 24 }));
  try {
    assert.match(stripAnsi(offView.lastFrame() || ""), /Memory: OFF/);
  } finally {
    offView.unmount();
  }
});

test("Timeline keeps viewport anchored when scrolled up during live streaming output", async () => {
  const { AgentikTuiView } = await import("../src/tui/ink/App.js");
  const makeLines = (n) => Array.from({ length: n }, (_, i) => `Baris log ke-${i + 1}`).join("\n");
  const state = {
    workspaceName: "demo-app",
    gitBranch: "main",
    gitChangedFiles: [],
    workspaceFiles: ["src/index.js"],
    sidebarOpen: false,
    config: { model: "gemini-4-hydrogen" },
    usageTotals: { prompt: 10, completion: 10, total: 20 },
    timeline: [
      { kind: "user", text: "cek log" },
      { kind: "assistant", text: makeLines(40), streaming: true },
    ],
    timelineVersion: 1,
    busy: true,
    input: "",
    cursor: 0,
    scrollOffset: 12,
    hasUnreadBelow: false,
  };

  let latestLayout = null;
  const onLayout = (layout) => {
    latestLayout = layout;
    if (state.scrollOffset > 0 && typeof layout.adjustedScrollOffset === "number") {
      state.scrollOffset = layout.adjustedScrollOffset;
    }
  };

  const view = renderInk(React.createElement(AgentikTuiView, { state, cols: 90, rows: 20, onLayout }));
  try {
    const initialStartIdx = latestLayout.startIdx;
    const initialTotal = latestLayout.totalContentLines;
    assert.ok(initialStartIdx > 0, "scrolled-up viewport should have positive startIdx");

    // Simulate agent streaming 10 new lines at the bottom
    state.timeline[1] = { kind: "assistant", text: makeLines(50), streaming: true };
    state.timelineVersion = 2;
    state.hasUnreadBelow = true;
    view.rerender(React.createElement(AgentikTuiView, { state: { ...state }, cols: 90, rows: 20, onLayout }));

    assert.equal(latestLayout.totalContentLines, initialTotal + 10);
    assert.equal(latestLayout.startIdx, initialStartIdx, "startIdx must stay pinned while scrolled up");
    assert.equal(state.scrollOffset, 22, "scrollOffset should compensate by +10 streamed lines");

    // Returning to bottom (scrollOffset = 0) resumes live auto-follow
    state.scrollOffset = 0;
    state.hasUnreadBelow = false;
    state.timeline[1] = { kind: "assistant", text: makeLines(55), streaming: true };
    state.timelineVersion = 3;
    view.rerender(React.createElement(AgentikTuiView, { state: { ...state }, cols: 90, rows: 20, onLayout }));

    assert.equal(latestLayout.adjustedScrollOffset, 0);
    assert.equal(latestLayout.startIdx, latestLayout.totalContentLines - latestLayout.displayHeight);
  } finally {
    view.unmount();
  }
});






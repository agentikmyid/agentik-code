import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { parseCliArgs } from "../src/cli.js";
import { isContextLengthError } from "../src/client.js";
import { resolveRuntimeConfig } from "../src/config.js";
import {
  appendPromptHistory,
  clearAllSessions,
  clearContextTokenAnchor,
  compactConversation,
  compactConversationWithLlm,
  createUndoManager,
  DEFAULT_AUTO_COMPACT_TOKEN_CAP,
  DEFAULT_AUTO_PRUNE_MIN_TOKENS,
  DEFAULT_KEEP_RECENT_TOOL_TURNS,
  DEFAULT_PRUNE_BATCH_MIN_SAVED_CHARS,
  DEFAULT_PRUNE_TOOL_MIN_CHARS,
  deleteSession,
  estimateMessagesTokens,
  expandFileMentions,
  getAutoCompactTriggerTokens,
  getEffectiveAutoCompactCap,
  getEffectiveContextTokens,
  getLatestSession,
  listSessions,
  listWorkspaceBrowserEntries,
  loadImageAttachment,
  loadPromptHistory,
  loadRecentWorkspaces,
  loadSession,
  parseContextSettingArg,
  pruneOldImages,
  pruneOldToolOutputs,
  recordContextTokenAnchor,
  recordRecentWorkspace,
  resolveResumedWorkspaceRoot,
  resolveWorkspaceTarget,
  saveSession,
  shouldAutoCompact,
} from "../src/session.js";
import { getAtMentionContext, renderTuiFrame, resolveSlashEnter } from "../src/tui/app.js";
import { stripAnsi } from "../src/tui/text.js";
import { editFileTool, writeFileTool } from "../src/tools.js";

test("undoManager reverts edited files and deletes newly created files", () => {
  const ws = mkdtempSync(join(tmpdir(), "acode-undo-"));
  try {
    writeFileTool(ws, { path: "app.js", content: "const v = 1;\n" });
    const undo = createUndoManager(ws);

    undo.recordBeforeMutate("app.js", "edit_file");
    editFileTool(ws, { path: "app.js", target: "v = 1", replacement: "v = 2" });
    assert.equal(readFileSync(join(ws, "app.js"), "utf8"), "const v = 2;\n");

    undo.recordBeforeMutate("new.txt", "write_file");
    writeFileTool(ws, { path: "new.txt", content: "halo baru" });
    assert.equal(existsSync(join(ws, "new.txt")), true);

    const r1 = undo.undoLast();
    assert.equal(r1.ok, true);
    assert.equal(existsSync(join(ws, "new.txt")), false);

    const r2 = undo.undoLast();
    assert.equal(r2.ok, true);
    assert.equal(readFileSync(join(ws, "app.js"), "utf8"), "const v = 1;\n");

    const r3 = undo.undoLast();
    assert.equal(r3.ok, false);
  } finally {
    rmSync(ws, { recursive: true, force: true });
  }
});

test("session persistence, prompt history, @file expansion, and /compact work cleanly", () => {
  const fakeHome = mkdtempSync(join(tmpdir(), "acode-sess-home-"));
  const ws = mkdtempSync(join(tmpdir(), "acode-sess-ws-"));
  try {
    // Persistent prompt history
    appendPromptHistory("jelaskan repo ini", fakeHome);
    appendPromptHistory("cari bug", fakeHome);
    appendPromptHistory("cari bug", fakeHome); // duplicate consecutive ignored
    assert.deepEqual(loadPromptHistory(fakeHome), ["jelaskan repo ini", "cari bug"]);

    // Session save / list / resume
    const saved = saveSession(
      {
        workspaceRoot: ws,
        model: "gemini-4-neon",
        title: "Refactor login",
        usageTotals: { prompt: 100, completion: 50, total: 150 },
        messages: [
          { role: "system", content: "sys" },
          { role: "user", content: "Refactor login" },
          { role: "assistant", content: "Siap!" },
        ],
        timeline: [{ kind: "user", text: "Refactor login" }],
      },
      fakeHome
    );
    const sessions = listSessions(fakeHome);
    assert.equal(sessions.length, 1);
    assert.equal(sessions[0].id, saved.id);
    const latest = getLatestSession(ws, fakeHome);
    assert.equal(latest.title, "Refactor login");

    // @file mentions (attaches workspace file, ignores emails)
    writeFileTool(ws, { path: "src/index.js", content: "export const ok = true;\n" });
    const exp = expandFileMentions("Review @src/index.js dan kirim ke dev@agentik.my.id", ws);
    assert.deepEqual(exp.attached, ["src/index.js"]);
    assert.match(exp.content, /export const ok = true;/);

    // @file context & TUI popup
    const ctx = getAtMentionContext("tolong cek @src/in", 18);
    assert.equal(ctx.query, "src/in");
    const popupFrame = renderTuiFrame(
      {
        workspaceName: "demo",
        gitBranch: "main",
        workspaceFiles: ["src/index.js", "README.md"],
        config: { model: "gemini-4-hydrogen", autoApprove: false, showThinking: true },
        usageTotals: { prompt: 0, completion: 0, total: 0 },
        timeline: [],
        input: "cek @src",
        cursor: 8,
        scrollOffset: 0,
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
      96,
      24
    );
    assert.match(stripAnsi(popupFrame.frame), /LAMPIRKAN FILE/);
    assert.match(stripAnsi(popupFrame.frame), /@src\/index\.js/);

    // /compact
    const msgs = [{ role: "system", content: "sys" }];
    for (let i = 1; i <= 6; i++) {
      msgs.push({ role: "user", content: `pertanyaan ${i}` });
      msgs.push({ role: "assistant", content: `jawaban panjang ${i} `.repeat(30) });
    }
    const comp = compactConversation(msgs, 4);
    assert.equal(comp.compacted, true);
    assert.ok(comp.removedCount > 0);
    assert.equal(msgs[0].role, "system");
    assert.match(msgs[1].content, /Ringkasan percakapan sebelumnya/);

    // --resume CLI flag parsing
    const rFlag = parseCliArgs(["--resume", "abc-123", "-m", "neon"]);
    assert.equal(rFlag.flags.resume, "abc-123");
    assert.equal(rFlag.flags.model, "neon");
    const rBool = parseCliArgs(["--resume"]);
    assert.equal(rBool.flags.resume, true);

    // Slash autocomplete Enter resolves /m, /, /model cleanly
    assert.equal(resolveSlashEnter("/", 0), "/model");
    assert.equal(resolveSlashEnter("/", 8), "/help");
    assert.equal(resolveSlashEnter("/", 9), "/local");
    assert.equal(resolveSlashEnter("/m", 0), "/model");
    assert.equal(resolveSlashEnter("/models", 0), "/models");
    assert.equal(resolveSlashEnter("/c", 0), "/compact");
    assert.equal(resolveSlashEnter("/c", 1), "/commit");
    assert.equal(resolveSlashEnter("/model", 0), "/model");
    assert.equal(resolveSlashEnter("/model neon", 0), "/model neon");
    assert.equal(resolveSlashEnter("/v", 0), "/verbose");

    // --verbose flag & TUI verbose expansion
    const vCfg = resolveRuntimeConfig({ verbose: true }, {}, fakeHome);
    assert.equal(vCfg.verbose, true);

    const verboseTimeline = [
      {
        kind: "assistant",
        reasoning: "",
        text: "Selesai.",
        telemetry: { step: 1, model: "gemini-4-hydrogen", durationMs: 412, usage: { prompt_tokens: 120, completion_tokens: 45 } },
      },
      {
        kind: "tool",
        id: "t-v",
        name: "read_file",
        args: { path: "src/index.js", start_line: 1, end_line: 20 },
        summary: "read_file(src/index.js:1-20)",
        status: "ok",
        durationMs: 18,
        preview: "line 1\nline 2",
        fullPreview: "line 1\nline 2\nline 3\nline 4\nline 5\nline 6\nline 7\nline 8",
      },
    ];

    const compactView = stripAnsi(
      renderTuiFrame(
        {
          workspaceName: "demo",
          gitBranch: "main",
          workspaceFiles: [],
          config: { model: "gemini-4-hydrogen", autoApprove: false, showThinking: true, verbose: false },
          usageTotals: { prompt: 120, completion: 45, total: 165 },
          timeline: verboseTimeline,
          input: "",
          cursor: 0,
          scrollOffset: 0,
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
        104,
        28
      ).frame
    );
    assert.doesNotMatch(compactView, /VERBOSE/);
    assert.doesNotMatch(compactView, /args:/);

    const verboseView = stripAnsi(
      renderTuiFrame(
        {
          workspaceName: "demo",
          gitBranch: "main",
          workspaceFiles: [],
          config: { model: "gemini-4-hydrogen", autoApprove: false, showThinking: true, verbose: true },
          usageTotals: { prompt: 120, completion: 45, total: 165 },
          timeline: verboseTimeline,
          input: "",
          cursor: 0,
          scrollOffset: 0,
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
        104,
        28
      ).frame
    );
    assert.match(verboseView, /VERBOSE/);
    assert.match(verboseView, /step 1 · gemini-4-hydrogen · 412 ms/);
    assert.match(verboseView, /\(18 ms\)/);
    assert.doesNotMatch(verboseView, /args:/);
    assert.match(verboseView, /line 5/);
    assert.match(verboseView, /3 baris lainnya — klik untuk lihat semua/);
    assert.doesNotMatch(verboseView, /line 8/);

    // Workspace switching, recent list, browser entries, -C flag, and modal render
    const ws2 = mkdtempSync(join(tmpdir(), "acode-ws2-"));
    try {
      recordRecentWorkspace(ws, fakeHome);
      recordRecentWorkspace(ws2, fakeHome);
      const recent = loadRecentWorkspaces(fakeHome);
      assert.equal(recent[0], ws2);
      assert.equal(recent[1], ws);

      const resolved = resolveWorkspaceTarget(ws, ws2, fakeHome);
      assert.equal(resolved, ws2);
      assert.throws(() => resolveWorkspaceTarget(ws, "non-existent-folder-xyz", fakeHome), /tidak ditemukan/);

      const browserEntries = listWorkspaceBrowserEntries(ws, ws, recent);
      assert.ok(browserEntries.some((e) => e.kind === "parent"));
      assert.ok(browserEntries.some((e) => e.kind === "recent" && e.path === ws2));

      const cwdFlag = parseCliArgs(["-C", ws2, "-m", "fast"]);
      assert.equal(cwdFlag.flags.cwd, ws2);
      assert.equal(resolveSlashEnter("/cd", 0), "/cd");
      assert.equal(resolveSlashEnter("/w", 0), "/workspace");

      // Spaces and quotes in workspace paths (e.g. D:\TEKSINI AGENTIK)
      const wsSpace = mkdtempSync(join(tmpdir(), "acode ws space "));
      try {
        assert.equal(resolveWorkspaceTarget(ws, wsSpace, fakeHome), wsSpace);
        assert.equal(resolveWorkspaceTarget(ws, `"${wsSpace}"`, fakeHome), wsSpace);
        assert.equal(resolveWorkspaceTarget(ws, `'${wsSpace}'`, fakeHome), wsSpace);
        assert.equal(resolveWorkspaceTarget(ws, `${wsSpace}"`, fakeHome), wsSpace);

        const unquotedSpace = parseCliArgs(["-C", "D:\\TEKSINI", "AGENTIK", "-m", "neon"]);
        assert.equal(unquotedSpace.flags.cwd, "D:\\TEKSINI AGENTIK");
        assert.equal(unquotedSpace.flags.model, "neon");
        assert.equal(unquotedSpace.positionals.length, 0);

        const inlineDir = parseCliArgs(["--dir=D:\\TEKSINI AGENTIK"]);
        assert.equal(inlineDir.flags.cwd, "D:\\TEKSINI AGENTIK");
      } finally {
        rmSync(wsSpace, { recursive: true, force: true });
      }

      const wsModal = stripAnsi(
        renderTuiFrame(
          {
            workspaceName: "demo",
            gitBranch: "main",
            workspaceRoot: ws,
            browseDir: ws,
            workspaceBrowser: browserEntries,
            workspaceFiles: [],
            config: { model: "gemini-4-hydrogen", autoApprove: false, showThinking: true, verbose: false },
            usageTotals: { prompt: 0, completion: 0, total: 0 },
            timeline: [],
            input: "",
            cursor: 0,
            scrollOffset: 0,
            busy: false,
            busyStartedAt: 0,
            statusText: "",
            spinnerFrame: 0,
            modal: "workspace",
            modalIdx: 0,
            sessionList: [],
            slashIdx: 0,
            fileIdx: 0,
            pendingConfirm: null,
            toast: "",
          },
          104,
          26
        ).frame
      );
      assert.match(wsModal, /PINDAH WORKSPACE/);
      assert.match(wsModal, /TERAKHIR/);

      // OpenCode-style right sidebar (visible on >=104 cols, toggleable via sidebarOpen)
      assert.equal(resolveSlashEnter("/si", 0), "/sidebar");
      const sidebarState = {
        workspaceName: "agentik-code",
        gitBranch: "main",
        workspaceRoot: ws,
        workspaceFiles: ["src/cli.js", "src/tui/app.js"],
        gitChangedFiles: [{ code: "M", file: "src/tui/app.js" }],
        undoCount: 2,
        sidebarOpen: true,
        config: { model: "gemini-4-hydrogen", autoApprove: false, showThinking: true, verbose: false },
        usageTotals: { prompt: 900, completion: 300, total: 1200 },
        timeline: [
          { kind: "user", text: "cek bug" },
          { kind: "tool", id: "t1", name: "read_file", summary: "read_file(src/cli.js)", status: "ok" },
          { kind: "tool", id: "t2", name: "edit_file", summary: "edit_file(src/tui/app.js)", status: "ok" },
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
        sessionList: [],
        slashIdx: 0,
        fileIdx: 0,
        pendingConfirm: null,
        toast: "",
      };
      const withSidebar = stripAnsi(renderTuiFrame(sidebarState, 120, 26).frame);
      assert.match(withSidebar, /■ SESSION/);
      assert.match(withSidebar, /■ WORKSPACE/);
      assert.match(withSidebar, /■ MODIFIED \(1\)/);
      assert.match(withSidebar, /Turns: 1 · Tools: 2/);
      assert.match(withSidebar, /Files: 2 · AGENTS\.md/);
      assert.doesNotMatch(withSidebar, /Undo siap:/);

      const hiddenSidebar = stripAnsi(renderTuiFrame({ ...sidebarState, sidebarOpen: false }, 120, 26).frame);
      assert.doesNotMatch(hiddenSidebar, /■ MODIFIED \(1\)/);

      const narrowAutoHide = stripAnsi(renderTuiFrame(sidebarState, 90, 26).frame);
      assert.doesNotMatch(narrowAutoHide, /■ MODIFIED \(1\)/);
    } finally {
      rmSync(ws2, { recursive: true, force: true });
    }
  } finally {
    rmSync(fakeHome, { recursive: true, force: true });
    rmSync(ws, { recursive: true, force: true });
  }
});

test("resolveResumedWorkspaceRoot restores saved workspace unless explicitCwd or missing", () => {
  const wsA = mkdtempSync(join(tmpdir(), "acode-res-a-"));
  const wsB = mkdtempSync(join(tmpdir(), "acode-res-b-"));
  try {
    const switched = resolveResumedWorkspaceRoot(wsA, { workspaceRoot: wsB });
    assert.equal(switched.workspaceRoot, wsB);
    assert.equal(switched.switched, true);
    assert.equal(switched.missingOriginal, false);

    const explicit = resolveResumedWorkspaceRoot(wsA, { workspaceRoot: wsB }, { explicitCwd: true });
    assert.equal(explicit.workspaceRoot, wsA);
    assert.equal(explicit.switched, false);

    const missing = resolveResumedWorkspaceRoot(wsA, { workspaceRoot: join(wsB, "does-not-exist") });
    assert.equal(missing.workspaceRoot, wsA);
    assert.equal(missing.switched, false);
    assert.equal(missing.missingOriginal, true);
  } finally {
    rmSync(wsA, { recursive: true, force: true });
    rmSync(wsB, { recursive: true, force: true });
  }
});

test("deleteSession, clearAllSessions, and sessions modal delete UI work safely", () => {
  const fakeHome = mkdtempSync(join(tmpdir(), "acode-delsess-"));
  try {
    saveSession({ id: "sess-1", title: "Sesi Pertama", workspaceRoot: "D:\\github\\agentik-code", model: "gemini-4-hydrogen" }, fakeHome);
    saveSession({ id: "sess-2", title: "Sesi Kedua", workspaceRoot: "/tmp/proyek-lain", model: "gemini-4-neon" }, fakeHome);
    saveSession({ id: "sess-3", title: "Sesi Ketiga", workspaceRoot: "/home/user/demo-app", model: "glm-5.3" }, fakeHome);
    assert.equal(listSessions(fakeHome).length, 3);

    // Delete one specific session
    const delOne = deleteSession("sess-2", fakeHome);
    assert.equal(delOne.deleted, true);
    assert.equal(delOne.id, "sess-2");
    assert.deepEqual(listSessions(fakeHome).map((s) => s.id).sort(), ["sess-1", "sess-3"]);

    // Missing / invalid IDs return deleted: false
    assert.equal(deleteSession("sess-999", fakeHome).deleted, false);
    assert.equal(deleteSession("../../etc/passwd", fakeHome).deleted, false);
    assert.equal(deleteSession("", fakeHome).deleted, false);

    // Sessions modal renders delete hint and confirm-all prompt
    const baseModalState = {
      workspaceName: "demo",
      gitBranch: "main",
      workspaceFiles: [],
      config: { model: "gemini-4-hydrogen", autoApprove: false, showThinking: true, verbose: false },
      usageTotals: { prompt: 0, completion: 0, total: 0 },
      timeline: [],
      input: "",
      cursor: 0,
      scrollOffset: 0,
      busy: false,
      busyStartedAt: 0,
      statusText: "",
      spinnerFrame: 0,
      modal: "sessions",
      modalIdx: 0,
      sessionList: listSessions(fakeHome),
      confirmDeleteAllSessions: false,
      slashIdx: 0,
      fileIdx: 0,
      pendingConfirm: null,
      toast: "",
    };
    const normalModal = stripAnsi(renderTuiFrame(baseModalState, 100, 26).frame);
    assert.match(normalModal, /d\/Del hapus/);
    assert.match(normalModal, /c hapus semua/);
    assert.match(normalModal, /\(agentik-code\)/);
    assert.match(normalModal, /\(demo-app\)/);
    assert.doesNotMatch(normalModal, /\(gemini-4-hydrogen\)/);
    assert.doesNotMatch(normalModal, /\(glm-5\.3\)/);

    const confirmModal = stripAnsi(
      renderTuiFrame({ ...baseModalState, confirmDeleteAllSessions: true }, 100, 26).frame
    );
    assert.match(confirmModal, /Hapus SEMUA sesi tersimpan/);

    // Clear all remaining sessions
    const cleared = clearAllSessions(fakeHome);
    assert.equal(cleared.deletedCount, 2);
    assert.equal(listSessions(fakeHome).length, 0);
    assert.equal(clearAllSessions(fakeHome).deletedCount, 0);
  } finally {
    rmSync(fakeHome, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test("expandFileMentions attaches external images via @path, drag-and-drop, and /attach, and sanitizes saved sessions", () => {
  const ws = mkdtempSync(join(tmpdir(), "acode-img-ws-"));
  const extDir = mkdtempSync(join(tmpdir(), "acode-img-ext-"));
  const fakeHome = mkdtempSync(join(tmpdir(), "acode-img-home-"));
  try {
    // Minimal 1x1 PNG bytes
    const pngBuf = Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2dIAAAAASUVORK5CYII=",
      "base64"
    );
    const extImg1 = join(extDir, "screenshot bug.png");
    const extImg2 = join(extDir, "mockup.jpg");
    writeFileSync(extImg1, pngBuf);
    writeFileSync(extImg2, pngBuf);
    writeFileTool(ws, { path: "notes.txt", content: "catatan lokal\n" });

    // 1. Direct loader accepts external image and rejects non-image
    const loaded = loadImageAttachment(`"${extImg1}"`, ws);
    assert.equal(loaded.ok, true);
    assert.equal(loaded.mime, "image/png");
    assert.ok(loaded.dataUrl.startsWith("data:image/png;base64,"));
    assert.equal(loadImageAttachment(join(ws, "notes.txt"), ws).ok, false);

    // 2. Drag-and-drop quoted external image + workspace @text + queued /attach external image
    const expanded = expandFileMentions(
      `Tolong cek error di "${extImg1}" dan baca @notes.txt`,
      ws,
      [extImg2]
    );
    assert.equal(Array.isArray(expanded.content), true);
    assert.equal(expanded.images.length, 2);
    assert.equal(expanded.content[0].type, "text");
    assert.match(expanded.content[0].text, /catatan lokal/);
    assert.equal(expanded.content[1].type, "image_url");
    assert.equal(expanded.content[2].type, "image_url");
    assert.ok(expanded.attached.includes("notes.txt"));
    assert.ok(expanded.attached.includes("[gambar] screenshot bug.png"));
    assert.ok(expanded.attached.includes("[gambar] mockup.jpg"));

    // 3. Token estimator counts images cleanly (~1000 tokens each) without exploding on base64 length
    const bigFakeDataUrl = "data:image/png;base64," + "A".repeat(200_000);
    const est = estimateMessagesTokens([
      { role: "user", content: [{ type: "text", text: "halo" }, { type: "image_url", image_url: { url: bigFakeDataUrl } }] },
    ]);
    assert.ok(est > 900 && est < 2000);

    // 4. saveSession strips base64 dataUrl before writing JSON to disk
    saveSession(
      {
        id: "img-sess",
        workspaceRoot: ws,
        model: "gemini-4-hydrogen",
        title: "Cek screenshot",
        messages: [{ role: "user", content: expanded.content }],
      },
      fakeHome
    );
    const reloaded = loadSession("img-sess", fakeHome);
    assert.equal(typeof reloaded.messages[0].content, "string");
    assert.doesNotMatch(reloaded.messages[0].content, /data:image\/png;base64/);
    assert.match(reloaded.messages[0].content, /Lampiran 2 gambar/);

    // 5. InputBar renders pendingAttachments pill
    const frame = stripAnsi(
      renderTuiFrame(
        {
          workspaceName: "demo",
          gitBranch: "main",
          workspaceFiles: [],
          config: { model: "gemini-4-hydrogen", autoApprove: false, showThinking: true, verbose: false },
          usageTotals: { prompt: 0, completion: 0, total: 0 },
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
          sessionList: [],
          pendingAttachments: [{ path: extImg1, label: "screenshot bug.png", size: pngBuf.length }],
          slashIdx: 0,
          fileIdx: 0,
          pendingConfirm: null,
          toast: "",
        },
        104,
        26
      ).frame
    );
    assert.match(frame, /Gambar siap kirim \(1\): screenshot bug\.png/);
  } finally {
    rmSync(ws, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    rmSync(extDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    rmSync(fakeHome, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test("pruneOldToolOutputs, pruneOldImages, and capped shouldAutoCompact save tokens safely", () => {
  const longOut1 = "File: a.js\n" + "line content\n".repeat(100);
  const longOut2 = "File: b.js\n" + "more content\n".repeat(100);
  const longOut3 = "File: c.js\n" + "recent content\n".repeat(100);
  const msgs = [
    { role: "system", content: "sys" },
    {
      role: "user",
      content: [
        { type: "text", text: "cek gambar 1" },
        { type: "image_url", image_url: { url: "data:image/png;base64," + "A".repeat(4000) } },
      ],
    },
    { role: "assistant", content: null, tool_calls: [{ id: "t1", function: { name: "read_file", arguments: "{}" } }] },
    { role: "tool", tool_call_id: "t1", content: longOut1 },
    { role: "user", content: "lanjut cek 2" },
    { role: "assistant", content: null, tool_calls: [{ id: "t2", function: { name: "read_file", arguments: "{}" } }] },
    { role: "tool", tool_call_id: "t2", content: longOut2 },
    {
      role: "user",
      content: [
        { type: "text", text: "cek gambar terbaru" },
        { type: "image_url", image_url: { url: "data:image/png;base64," + "B".repeat(4000) } },
      ],
    },
    { role: "assistant", content: null, tool_calls: [{ id: "t3", function: { name: "read_file", arguments: "{}" } }] },
    { role: "tool", tool_call_id: "t3", content: longOut3 },
  ];

  // Keep 2 recent tool turns (t2, t3); only t1 should be pruned
  const prunedTools = pruneOldToolOutputs(msgs, { keepRecentToolTurns: 2, minChars: 200 });
  assert.equal(prunedTools.prunedCount, 1);
  assert.ok(prunedTools.savedChars > 500);
  assert.match(msgs[3].content, /^\[Output tool lama diringkas/);
  assert.equal(msgs[6].content, longOut2);
  assert.equal(msgs[9].content, longOut3);

  // Calling again is idempotent
  const prunedAgain = pruneOldToolOutputs(msgs, { keepRecentToolTurns: 2, minChars: 200 });
  assert.equal(prunedAgain.prunedCount, 0);

  // Keep 2 recent user turns; only oldest user image message (index 1) should be stripped
  const prunedImgs = pruneOldImages(msgs, 2);
  assert.equal(prunedImgs.prunedMessages, 1);
  assert.equal(prunedImgs.prunedImages, 1);
  assert.equal(typeof msgs[1].content, "string");
  assert.match(msgs[1].content, /Lampiran 1 gambar lama dihapus/);
  assert.ok(Array.isArray(msgs[7].content));

  // shouldAutoCompact caps 1M model limit to DEFAULT_AUTO_COMPACT_TOKEN_CAP (200k -> triggers at 160k)
  assert.equal(DEFAULT_AUTO_COMPACT_TOKEN_CAP, 200_000);
  assert.equal(getEffectiveAutoCompactCap("gemini-4-hydrogen"), 200_000);
  assert.equal(getAutoCompactTriggerTokens("gemini-4-hydrogen"), 160_000);
  assert.equal(getEffectiveAutoCompactCap("gemini-4-hydrogen", 300_000), 300_000);
  assert.equal(getAutoCompactTriggerTokens("gemini-4-hydrogen", 0.85, 300_000), 255_000);
  assert.deepEqual(parseContextSettingArg("250k"), { action: "limit", value: 250_000 });
  assert.deepEqual(parseContextSettingArg("1m"), { action: "limit", value: 1_000_000 });
  assert.deepEqual(parseContextSettingArg("85%"), { action: "threshold", value: 0.85 });
  assert.deepEqual(parseContextSettingArg("off"), { action: "toggle", enabled: false });
  assert.deepEqual(parseContextSettingArg("reset"), { action: "reset" });
  assert.equal(parseContextSettingArg("abc").action, "invalid");

  const bigMsgs = [{ role: "system", content: "sys" }];
  for (let i = 0; i < 10; i++) {
    bigMsgs.push({ role: "user", content: "u" + "x".repeat(68_000) });
    bigMsgs.push({ role: "assistant", content: "ok" });
  }
  assert.equal(shouldAutoCompact(bigMsgs, "gemini-4-hydrogen", 0.8), true);
});

test("pruneOldToolOutputs protects active current user turn, uses safer defaults, and omits re-read bait", () => {
  assert.equal(DEFAULT_KEEP_RECENT_TOOL_TURNS, 10);
  assert.equal(DEFAULT_PRUNE_TOOL_MIN_CHARS, 3000);
  assert.equal(DEFAULT_AUTO_PRUNE_MIN_TOKENS, 80_000);
  assert.equal(DEFAULT_PRUNE_BATCH_MIN_SAVED_CHARS, 12_000);

  const bigA = "File: a.js\n" + "const a = 1;\n".repeat(300);
  const bigB = "File: b.js\n" + "const b = 2;\n".repeat(300);
  const bigC = "File: c.js\n" + "const c = 3;\n".repeat(300);
  const bigD = "File: d.js\n" + "const d = 4;\n".repeat(300);

  const msgs = [
    { role: "system", content: "sys" },
    { role: "user", content: "edit 4 files" },
    { role: "assistant", content: null, tool_calls: [{ id: "t1", function: { name: "read_file", arguments: '{"path":"a.js"}' } }] },
    { role: "tool", tool_call_id: "t1", content: bigA },
    { role: "assistant", content: null, tool_calls: [{ id: "t2", function: { name: "read_file", arguments: '{"path":"b.js"}' } }] },
    { role: "tool", tool_call_id: "t2", content: bigB },
    { role: "assistant", content: null, tool_calls: [{ id: "t3", function: { name: "read_file", arguments: '{"path":"c.js"}' } }] },
    { role: "tool", tool_call_id: "t3", content: bigC },
    { role: "assistant", content: null, tool_calls: [{ id: "t4", function: { name: "read_file", arguments: '{"path":"d.js"}' } }] },
    { role: "tool", tool_call_id: "t4", content: bigD },
  ];

  // Active turn: even with keepRecentToolTurns=2, none of the 4 current-turn reads may be pruned
  const duringTurn = pruneOldToolOutputs(msgs, { keepRecentToolTurns: 2, minChars: 200 });
  assert.equal(duringTurn.prunedCount, 0);
  assert.equal(msgs[3].content, bigA);
  assert.equal(msgs[5].content, bigB);

  // Next user turn starts: old turns outside keepRecentToolTurns=2 can now be pruned cleanly without "Baca ulang"
  msgs.push({ role: "assistant", content: "ok" });
  msgs.push({ role: "user", content: "tugas baru" });
  const afterTurn = pruneOldToolOutputs(msgs, { keepRecentToolTurns: 2, minChars: 200 });
  assert.equal(afterTurn.prunedCount, 2);
  assert.match(msgs[3].content, /^\[Output tool lama diringkas/);
  assert.doesNotMatch(msgs[3].content, /Baca ulang/i);
  assert.equal(msgs[7].content, bigC);
  assert.equal(msgs[9].content, bigD);
});

test("compactConversation preserves latest active user prompt even during long multi-tool turns", () => {
  const msgs = [
    { role: "system", content: "sys" },
    { role: "user", content: "topik lama 1" },
    { role: "assistant", content: "jawaban lama 1" },
    { role: "user", content: "perbaiki bug background hitam di TUI" },
    { role: "assistant", content: null, tool_calls: [{ id: "c1", function: { name: "read_file", arguments: '{"path":"a.js"}' } }] },
    { role: "tool", tool_call_id: "c1", content: "A".repeat(4000) },
    { role: "assistant", content: null, tool_calls: [{ id: "c2", function: { name: "read_file", arguments: '{"path":"b.js"}' } }] },
    { role: "tool", tool_call_id: "c2", content: "B".repeat(4000) },
    { role: "assistant", content: null, tool_calls: [{ id: "c3", function: { name: "read_file", arguments: '{"path":"c.js"}' } }] },
    { role: "tool", tool_call_id: "c3", content: "C".repeat(4000) },
    { role: "assistant", content: null, tool_calls: [{ id: "c4", function: { name: "read_file", arguments: '{"path":"d.js"}' } }] },
    { role: "tool", tool_call_id: "c4", content: "D".repeat(4000) },
  ];

  // Mode 1: protectCurrentUserTurn compresses ONLY old completed turns and keeps entire active turn intact
  const copyProtected = msgs.map((m) => ({ ...m }));
  const rProtected = compactConversation(copyProtected, 4, { protectCurrentUserTurn: true });
  assert.equal(rProtected.compacted, true);
  assert.equal(rProtected.removedCount, 2); // only topik lama 1 + jawaban lama 1
  assert.equal(copyProtected[0].role, "system");
  assert.match(copyProtected[1].content, /Ringkasan percakapan sebelumnya/);
  assert.equal(copyProtected[2].role, "user");
  assert.equal(copyProtected[2].content, "perbaiki bug background hitam di TUI");
  assert.equal(copyProtected.filter((m) => m.role === "tool").length, 4);

  // Mode 2: manual / emergency compact still NEVER drops the latest user prompt
  const copyManual = msgs.map((m) => ({ ...m }));
  const rManual = compactConversation(copyManual, 4);
  assert.equal(rManual.compacted, true);
  assert.equal(copyManual[0].role, "system");
  assert.match(copyManual[1].content, /Ringkasan percakapan sebelumnya/);
  assert.equal(copyManual[2].role, "user");
  assert.equal(copyManual[2].content, "perbaiki bug background hitam di TUI");
  assert.equal(copyManual[3].role, "assistant");
  assert.equal(copyManual.filter((m) => m.role === "user").length, 1);
});

test("undoManager returns false for invalid/dir paths and preserves binary files byte-for-byte", () => {
  const ws = mkdtempSync(join(tmpdir(), "acode-undo-bin-"));
  try {
    const undo = createUndoManager(ws);
    mkdirSync(join(ws, "subdir"), { recursive: true });

    // Invalid outside-workspace paths and directories must return false without pushing
    assert.equal(undo.recordBeforeMutate("../escape.txt", "write_file"), false);
    assert.equal(undo.recordBeforeMutate("subdir", "delete_file"), false);
    assert.equal(undo.recordBeforeMove("../escape.txt", "a.bin", "move_file"), false);
    assert.equal(undo.recordBeforeMove("subdir", "subdir2", "move_file"), false);
    assert.equal(undo.count(), 0);

    // Binary file delete + undo must restore exact raw bytes
    const rawBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0xff, 0xfe, 0x80]);
    const binPath = join(ws, "logo.png");
    writeFileSync(binPath, rawBytes);
    assert.equal(undo.recordBeforeMutate("logo.png", "delete_file"), true);
    unlinkSync(binPath);
    assert.equal(existsSync(binPath), false);

    const r1 = undo.undoLast();
    assert.equal(r1.ok, true);
    assert.equal(Buffer.compare(readFileSync(binPath), rawBytes), 0);

    // Binary file move + undo must also restore exact raw bytes
    const movedPath = join(ws, "moved.png");
    assert.equal(undo.recordBeforeMove("logo.png", "moved.png", "move_file"), true);
    writeFileSync(movedPath, rawBytes);
    unlinkSync(binPath);

    const r2 = undo.undoLast();
    assert.equal(r2.ok, true);
    assert.equal(existsSync(movedPath), false);
    assert.equal(Buffer.compare(readFileSync(binPath), rawBytes), 0);
  } finally {
    rmSync(ws, { recursive: true, force: true });
  }
});

test("compactConversationWithLlm summarizes via LLM with focus and falls back to heuristic on failure", async () => {
  const makeMsgs = () => [
    { role: "system", content: "sys" },
    { role: "user", content: "audit bug login di src/auth.js" },
    { role: "assistant", content: null, tool_calls: [{ id: "t1", function: { name: "edit_file", arguments: '{"path":"src/auth.js"}' } }] },
    { role: "tool", tool_call_id: "t1", content: "File berhasil di-edit: src/auth.js" },
    { role: "assistant", content: "Sudah diperbaiki token expiry check." },
    { role: "user", content: "lanjut cek test" },
    { role: "assistant", content: "Semua test hijau." },
    { role: "user", content: "rapikan error message" },
    { role: "assistant", content: "Siap saya rapikan." },
  ];

  // 1. LLM summary succeeds and includes focus
  const msgsOk = makeMsgs();
  let seenFocus = "";
  const resLlm = await compactConversationWithLlm(msgsOk, 4, {
    focus: "bug token expiry",
    summarizer: async ({ transcript, focus }) => {
      seenFocus = focus;
      assert.match(transcript, /src\/auth\.js/);
      return {
        text: "- Tujuan: Perbaiki bug login\n- File Diubah: src/auth.js\n- Temuan: Token expiry check diperbaiki",
        usage: { prompt_tokens: 120, completion_tokens: 40, total_tokens: 160 },
      };
    },
  });
  assert.equal(resLlm.compacted, true);
  assert.equal(resLlm.method, "llm");
  assert.equal(seenFocus, "bug token expiry");
  assert.equal(resLlm.usage.total_tokens, 160);
  assert.match(msgsOk[1].content, /Token expiry check diperbaiki/);

  // 2. LLM summarizer error falls back cleanly to heuristic
  const msgsFallback = makeMsgs();
  const resFallback = await compactConversationWithLlm(msgsFallback, 4, {
    summarizer: async () => {
      throw new Error("network timeout");
    },
  });
  assert.equal(resFallback.compacted, true);
  assert.equal(resFallback.method, "heuristic");
  assert.equal(resFallback.fallbackReason, "network timeout");
  assert.match(msgsFallback[1].content, /File yang pernah diubah: src\/auth\.js/);
});

test("batch hysteresis pruning defers tiny trims and actual token anchor drives getEffectiveContextTokens", () => {
  const out1 = "File: a.js\n" + "const a = 1;\n".repeat(250); // ~3.2 KB
  const out2 = "File: b.js\n" + "const b = 2;\n".repeat(800); // ~10.4 KB
  const out3 = "File: c.js\n" + "const c = 3;\n".repeat(100);
  const msgs = [
    { role: "system", content: "sys" },
    { role: "user", content: "turn 1" },
    { role: "assistant", content: null, tool_calls: [{ id: "t1", function: { name: "read_file", arguments: "{}" } }] },
    { role: "tool", tool_call_id: "t1", content: out1 },
    { role: "assistant", content: "ok 1" },
    { role: "user", content: "turn 2" },
    { role: "assistant", content: null, tool_calls: [{ id: "t2", function: { name: "read_file", arguments: "{}" } }] },
    { role: "tool", tool_call_id: "t2", content: out3 },
    { role: "assistant", content: "ok 2" },
    { role: "user", content: "turn 3" },
  ];

  // Hysteresis: saving ~3 KB < minSavedChars (12 KB) => deferred, prefix untouched!
  const deferred = pruneOldToolOutputs(msgs, { keepRecentToolTurns: 1, minChars: 500, minSavedChars: 12_000 });
  assert.equal(deferred.prunedCount, 0);
  assert.equal(deferred.deferred, true);
  assert.equal(msgs[3].content, out1);

  // Actual API prompt token anchor overrides chars/4 estimate + tracks newly appended delta
  recordContextTokenAnchor(msgs, 95_000);
  assert.equal(getEffectiveContextTokens(msgs), 95_000);
  assert.equal(shouldAutoCompact(msgs, "gemini-4-hydrogen", 0.8, 100_000), true);
  msgs.push({ role: "assistant", content: "z".repeat(400) });
  assert.ok(getEffectiveContextTokens(msgs) >= 95_100);

  // Add another large old tool turn so batch savings >= 12 KB => mutates in one batch & clears anchor
  msgs.splice(5, 0,
    { role: "assistant", content: null, tool_calls: [{ id: "t1b", function: { name: "read_file", arguments: "{}" } }] },
    { role: "tool", tool_call_id: "t1b", content: out2 }
  );
  const batched = pruneOldToolOutputs(msgs, { keepRecentToolTurns: 1, minChars: 500, minSavedChars: 12_000 });
  assert.equal(batched.prunedCount, 2);
  assert.equal(batched.deferred, false);
  assert.ok(batched.savedChars >= 12_000);
  // Token anchor was invalidated after pruning, dropping back to fresh estimate
  assert.ok(getEffectiveContextTokens(msgs) < 50_000);
  clearContextTokenAnchor(msgs);

  // Context-length error detector covers OpenAI, Anthropic, Gemini, HTTP 413
  assert.equal(isContextLengthError(new Error("context_length_exceeded: max 128000")), true);
  assert.equal(isContextLengthError(new Error("prompt is too long: 210000 tokens > 200000 maximum")), true);
  assert.equal(isContextLengthError({ status: 413, message: "Payload Too Large" }), true);
  assert.equal(isContextLengthError(new Error("HTTP 500 internal error")), false);
});






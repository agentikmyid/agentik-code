import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { buildSystemPrompt, isToolPreApproved, runAgentTurn, summarizeToolCall } from "../src/agent.js";
import { createChatCompletion, parseRetryAfterMs } from "../src/client.js";
import { getMatchingPostEditCommands, isProjectHooksTrusted, quoteHookFileArg, runPostEditHooks, trustProjectHooks } from "../src/hooks.js";
import { buildInitPrompt, initAgentsMd, parseInitArgs } from "../src/init.js";
import { renderTuiFrame } from "../src/tui/app.js";
import { stripAnsi } from "../src/tui/text.js";
import {
  collectWorkspaceFiles,
  createUndoManager,
  estimateMessagesTokens,
  getModelContextLimit,
  saveSession,
  shouldAutoCompact,
} from "../src/session.js";
import {
  editFileTool,
  getCommandPrefix,
  hasShellChaining,
  isDangerousCommand,
  listDirTool,
  searchFilesTool,
  truncateCommandOutput,
  writeFileTool,
} from "../src/tools.js";

test("truncateCommandOutput keeps both head and tail for long logs", () => {
  const head = "HEADER_START\n" + "a".repeat(4000);
  const middle = "m".repeat(10000);
  const tail = "b".repeat(4000) + "\nFINAL_STACK_TRACE_ERROR";
  const out = truncateCommandOutput(head + middle + tail, 12000);

  assert.ok(out.length <= 12050);
  assert.ok(out.includes("HEADER_START"));
  assert.ok(out.includes("FINAL_STACK_TRACE_ERROR"));
  assert.match(out, /dipotong \d+ karakter/);
});

test("gitignore filtering works in listDirTool, searchFilesTool, and collectWorkspaceFiles", () => {
  const ws = mkdtempSync(join(tmpdir(), "acode-gitignore-"));
  try {
    writeFileTool(ws, { path: ".gitignore", content: "*.log\nignored_dir/\n!keep.log\n" });
    writeFileTool(ws, { path: "app.js", content: "const needle = 1;\n" });
    writeFileTool(ws, { path: "debug.log", content: "const needle = 2;\n" });
    writeFileTool(ws, { path: "keep.log", content: "const needle = 3;\n" });
    writeFileTool(ws, { path: "ignored_dir/secret.js", content: "const needle = 4;\n" });

    const listing = listDirTool(ws, { max_depth: 3 });
    assert.match(listing, /app\.js/);
    assert.match(listing, /keep\.log/);
    assert.doesNotMatch(listing, /debug\.log/);
    assert.doesNotMatch(listing, /ignored_dir/);

    const hits = searchFilesTool(ws, { query: "needle" });
    assert.match(hits, /app\.js:1:/);
    assert.match(hits, /keep\.log:1:/);
    assert.doesNotMatch(hits, /debug\.log/);
    assert.doesNotMatch(hits, /ignored_dir/);

    const indexed = collectWorkspaceFiles(ws);
    assert.ok(indexed.includes("app.js"));
    assert.ok(indexed.includes("keep.log"));
    assert.ok(!indexed.includes("debug.log"));
    assert.ok(!indexed.some((f) => f.startsWith("ignored_dir/")));
  } finally {
    rmSync(ws, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test("searchFilesTool supports file_glob and editFileTool supports replace_all (LF & CRLF)", () => {
  const ws = mkdtempSync(join(tmpdir(), "acode-glob-edit-"));
  try {
    writeFileTool(ws, { path: "src/a.js", content: "foo();\nfoo();\n" });
    writeFileTool(ws, { path: "src/b.md", content: "foo();\n" });
    writeFileTool(ws, { path: "src/win.js", content: "oldVal = 1;\r\noldVal = 2;\r\n" });

    const jsOnly = searchFilesTool(ws, { query: "foo", file_glob: "*.js" });
    assert.match(jsOnly, /src\/a\.js/);
    assert.doesNotMatch(jsOnly, /src\/b\.md/);

    const resLf = editFileTool(ws, {
      path: "src/a.js",
      target: "foo()",
      replacement: "bar()",
      replace_all: true,
    });
    assert.match(resLf, /2 penggantian/);
    assert.equal(readFileSync(join(ws, "src/a.js"), "utf8"), "bar();\nbar();\n");

    const resCrlf = editFileTool(ws, {
      path: "src/win.js",
      target: "oldVal = ",
      replacement: "newVal = ",
      replace_all: true,
    });
    assert.match(resCrlf, /2 penggantian/);
    assert.equal(readFileSync(join(ws, "src/win.js"), "utf8"), "newVal = 1;\r\nnewVal = 2;\r\n");
  } finally {
    rmSync(ws, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test("isDangerousCommand, getCommandPrefix, and granular SAFE permissions work as expected", () => {
  assert.equal(isDangerousCommand("rm -rf ./tmp"), true);
  assert.equal(isDangerousCommand("git push --force origin main"), true);
  assert.equal(isDangerousCommand("git reset --hard HEAD~1"), true);
  assert.equal(isDangerousCommand("npm test"), false);
  assert.equal(isDangerousCommand("git status"), false);

  assert.equal(getCommandPrefix("npm test -- --watch"), "npm test");
  assert.equal(getCommandPrefix("git status -s"), "git status");

  // Even with autoApprove=true, dangerous commands require confirmation unless allowDangerous=true
  assert.equal(isToolPreApproved("run_command", { command: "rm -rf /tmp/x" }, { autoApprove: true }), false);
  assert.equal(
    isToolPreApproved("run_command", { command: "rm -rf /tmp/x" }, { autoApprove: true, allowDangerous: true }),
    true
  );

  // Granular scopes allow edits and specific command prefixes without enabling global autoApprove
  const scopedConfig = {
    autoApprove: false,
    approvedScopes: { fileEdits: true, commandPrefixes: new Set(["npm test"]) },
  };
  assert.equal(isToolPreApproved("edit_file", { path: "a.js" }, scopedConfig), true);
  assert.equal(isToolPreApproved("run_command", { command: "npm test" }, scopedConfig), true);
  assert.equal(isToolPreApproved("run_command", { command: "node evil.js" }, scopedConfig), false);
});

test("runAgentTurn discards undo snapshot on failed edit, runs read-only tools in parallel, auto-compacts, and runs post_edit hooks", async () => {
  const ws = mkdtempSync(join(tmpdir(), "acode-agent-enh-"));
  writeFileTool(ws, { path: "a.js", content: "export const a = 1;\n" });
  writeFileTool(ws, { path: "b.js", content: "export const b = 2;\n" });
  writeFileTool(ws, {
    path: ".agentik-hooks.json",
    content: JSON.stringify({ post_edit: { "*.js": "node -e \"console.log('HOOK_RAN:' + process.argv[1])\" {file}" } }),
  });

  let turn = 0;
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      turn++;
      res.writeHead(200, { "Content-Type": "application/json" });
      if (turn === 1) {
        // Parallel read-only batch
        res.end(
          JSON.stringify({
            choices: [
              {
                message: {
                  role: "assistant",
                  content: null,
                  tool_calls: [
                    { id: "c1", type: "function", function: { name: "read_file", arguments: JSON.stringify({ path: "a.js" }) } },
                    { id: "c2", type: "function", function: { name: "read_file", arguments: JSON.stringify({ path: "b.js" }) } },
                  ],
                },
              },
            ],
          })
        );
      } else if (turn === 2) {
        // Failing edit_file (should NOT pollute undo stack)
        res.end(
          JSON.stringify({
            choices: [
              {
                message: {
                  role: "assistant",
                  content: null,
                  tool_calls: [
                    {
                      id: "c3",
                      type: "function",
                      function: {
                        name: "edit_file",
                        arguments: JSON.stringify({ path: "a.js", target: "NON_EXISTENT", replacement: "x" }),
                      },
                    },
                  ],
                },
              },
            ],
          })
        );
      } else if (turn === 3) {
        // Successful edit_file (should record 1 undo snapshot AND trigger post_edit hook)
        res.end(
          JSON.stringify({
            choices: [
              {
                message: {
                  role: "assistant",
                  content: null,
                  tool_calls: [
                    {
                      id: "c4",
                      type: "function",
                      function: {
                        name: "edit_file",
                        arguments: JSON.stringify({ path: "a.js", target: "a = 1", replacement: "a = 99" }),
                      },
                    },
                  ],
                },
              },
            ],
          })
        );
      } else {
        res.end(
          JSON.stringify({
            choices: [{ message: { role: "assistant", content: "Selesai semua." } }],
          })
        );
      }
    });
  });

  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const port = server.address().port;

  try {
    const undoManager = createUndoManager(ws);
    const events = [];
    // Seed enough messages to trigger auto-compact when autoCompactTokenLimit is low
    const messages = [
      { role: "system", content: "sys" },
      { role: "user", content: "old topic 1 " + "x".repeat(400) },
      { role: "assistant", content: "old reply 1 " + "y".repeat(400) },
      { role: "user", content: "old topic 2 " + "x".repeat(400) },
      { role: "assistant", content: "old reply 2 " + "y".repeat(400) },
      { role: "user", content: "old topic 3 " + "x".repeat(400) },
      { role: "assistant", content: "old reply 3 " + "y".repeat(400) },
      { role: "user", content: "old topic 4 " + "x".repeat(400) },
      { role: "assistant", content: "old reply 4 " + "y".repeat(400) },
      { role: "user", content: "run updates" },
    ];

    assert.ok(getModelContextLimit("gemini-4-hydrogen") === 1_000_000);
    assert.ok(estimateMessagesTokens(messages) > 500);
    assert.equal(shouldAutoCompact(messages, "gemini-4-hydrogen", 0.8, 500), true);

    const result = await runAgentTurn({
      workspaceRoot: ws,
      messages,
      config: {
        baseUrl: `http://127.0.0.1:${port}/v1`,
        apiKey: "test",
        model: "gemini-4-hydrogen",
        autoApprove: true,
        maxSteps: 6,
        stream: false,
        autoCompactTokenLimit: 500,
        autoCompactUseLlm: false,
        persistHookTrust: false,
      },
      usageTotals: { prompt: 0, completion: 0, total: 0 },
      confirmAction: async () => true,
      undoManager,
      onEvent: (ev) => events.push(ev),
      io: { log: () => {}, error: () => {}, write: () => {} },
    });

    assert.equal(result.finished, true);
    // Auto-compact fired
    assert.ok(events.some((e) => e.type === "auto_compact"));
    // Undo stack has ONLY 1 entry (the failed edit_file was discarded!)
    assert.equal(undoManager.count(), 1);
    // Post-edit hook ran and its output was appended to tool result
    const hookEv = events.find((e) => e.type === "hook_result");
    assert.ok(hookEv);
    assert.equal(hookEv.results[0].ok, true);
    const c4Msg = messages.find((m) => m.role === "tool" && m.tool_call_id === "c4");
    assert.match(c4Msg.content, /HOOK_RAN:a\.js/);
    // Parallel read-only results preserved exact order
    const toolIds = messages.filter((m) => m.role === "tool").map((m) => m.tool_call_id);
    assert.deepEqual(toolIds, ["c1", "c2", "c3", "c4"]);
  } finally {
    server.close();
    rmSync(ws, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test("runPostEditHooks returns empty array when no hooks file exists", async () => {
  const ws = mkdtempSync(join(tmpdir(), "acode-nohooks-"));
  try {
    const res = await runPostEditHooks(ws, "index.js");
    assert.deepEqual(res, []);
  } finally {
    rmSync(ws, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test("summarizeToolCall clips long run_command strings and buildSystemPrompt forbids shell file edits", () => {
  const longCmd = `node -e "\nconst fs = require('fs');\n${"console.log('x');\n".repeat(30)}"`;
  const summary = summarizeToolCall("run_command", { command: longCmd });
  assert.ok(summary.length <= 130);
  assert.ok(!summary.includes("\n"));
  assert.ok(summary.endsWith('…")'));

  const prompt = buildSystemPrompt(process.cwd());
  assert.match(prompt, /edit_file atau write_file/);
  assert.match(prompt, /JANGAN gunakan run_command/);
});

test("project hooks trust store verifies SHA-256 hash and invalidates on modification", () => {
  const ws = mkdtempSync(join(tmpdir(), "acode-hooktrust-ws-"));
  const fakeHome = mkdtempSync(join(tmpdir(), "acode-hooktrust-home-"));
  try {
    // No hooks file -> trusted by default
    assert.equal(isProjectHooksTrusted(ws, fakeHome), true);

    writeFileTool(ws, {
      path: ".agentik-hooks.json",
      content: JSON.stringify({ post_edit: { "*.js": "node --check {file}" } }),
    });
    assert.equal(isProjectHooksTrusted(ws, fakeHome), false);
    assert.equal(trustProjectHooks(ws, fakeHome), true);
    assert.equal(isProjectHooksTrusted(ws, fakeHome), true);

    // Tampering with .agentik-hooks.json invalidates trust
    writeFileTool(ws, {
      path: ".agentik-hooks.json",
      content: JSON.stringify({ post_edit: { "*": "echo tampered" } }),
    });
    assert.equal(isProjectHooksTrusted(ws, fakeHome), false);
  } finally {
    rmSync(ws, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    rmSync(fakeHome, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test("parseRetryAfterMs and createChatCompletion idleTimeoutMs watchdog handle stalled streams", async () => {
  assert.equal(parseRetryAfterMs("3"), 3000);
  assert.equal(parseRetryAfterMs("999", 15000), 15000);
  assert.equal(parseRetryAfterMs(""), 0);

  // Server that hangs on attempt 1 and succeeds on attempt 2
  let attempts = 0;
  const server = createServer((req, res) => {
    attempts++;
    if (attempts === 1) {
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      // intentionally stall without sending chunks
      return;
    }
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ choices: [{ message: { role: "assistant", content: "Pulih setelah timeout!" } }] }));
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const port = server.address().port;
  try {
    const retries = [];
    const res = await createChatCompletion({
      baseUrl: `http://127.0.0.1:${port}/v1`,
      apiKey: "test",
      model: "gemini-4-hydrogen",
      messages: [{ role: "user", content: "halo" }],
      stream: true,
      idleTimeoutMs: 120,
      retryBaseMs: 20,
      maxRetries: 1,
      onRetry: (info) => retries.push(info),
    });
    assert.equal(attempts, 2);
    assert.equal(retries.length, 1);
    assert.match(retries[0].reason, /idle timeout/i);
    assert.equal(res.message.content, "Pulih setelah timeout!");
  } finally {
    server.closeAllConnections?.();
    server.close();
  }
});

test("planMode restricts tools to read-only, initAgentsMd generates AGENTS.md, and rewindLastTurn rolls back a full turn", async () => {
  const ws = mkdtempSync(join(tmpdir(), "acode-v22-ws-"));
  try {
    writeFileTool(ws, {
      path: "package.json",
      content: JSON.stringify({ name: "demo-app", description: "Aplikasi demo", scripts: { test: "node --test" }, dependencies: { react: "^19.0.0" } }),
    });
    writeFileTool(ws, { path: "a.js", content: "v1\n" });
    writeFileTool(ws, { path: "b.js", content: "v1\n" });

    // 1. /init generates AGENTS.md and guards overwrite unless --force
    const firstInit = initAgentsMd(ws);
    assert.equal(firstInit.created, true);
    assert.match(readFileSync(join(ws, "AGENTS.md"), "utf8"), /demo-app/);
    assert.match(readFileSync(join(ws, "AGENTS.md"), "utf8"), /npm run test/);
    const secondInit = initAgentsMd(ws);
    assert.equal(secondInit.created, false);
    assert.equal(initAgentsMd(ws, { force: true }).created, true);

    // 2. /rewind rolls back all edits from turn 2 while keeping turn 1 intact
    const undo = createUndoManager(ws);
    undo.beginTurn();
    undo.recordBeforeMutate("a.js", "edit_file");
    writeFileTool(ws, { path: "a.js", content: "turn1\n" });

    undo.beginTurn();
    undo.recordBeforeMutate("a.js", "edit_file");
    writeFileTool(ws, { path: "a.js", content: "turn2\n" });
    undo.recordBeforeMutate("b.js", "edit_file");
    writeFileTool(ws, { path: "b.js", content: "turn2\n" });

    const rewound = undo.rewindLastTurn();
    assert.equal(rewound.ok, true);
    assert.equal(rewound.count, 2);
    assert.equal(readFileSync(join(ws, "a.js"), "utf8"), "turn1\n");
    assert.equal(readFileSync(join(ws, "b.js"), "utf8"), "v1\n");

    // 3. planMode passes only read-only tools and blocks mutating edit_file
    let receivedToolNames = [];
    let callNo = 0;
    const server = createServer((req, res) => {
      let body = "";
      req.on("data", (c) => (body += c));
      req.on("end", () => {
        callNo++;
        const parsed = JSON.parse(body);
        if (callNo === 1) {
          receivedToolNames = (parsed.tools || []).map((t) => t.function.name);
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(
            JSON.stringify({
              choices: [
                {
                  message: {
                    role: "assistant",
                    content: null,
                    tool_calls: [
                      { id: "p1", type: "function", function: { name: "edit_file", arguments: JSON.stringify({ path: "a.js", target: "turn1", replacement: "hacked" }) } },
                    ],
                  },
                },
              ],
            })
          );
        } else {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ choices: [{ message: { role: "assistant", content: "Rencana siap." } }] }));
        }
      });
    });
    await new Promise((r) => server.listen(0, "127.0.0.1", r));
    try {
      const msgs = [{ role: "system", content: "sys" }, { role: "user", content: "rencanakan" }];
      await runAgentTurn({
        workspaceRoot: ws,
        messages: msgs,
        config: {
          baseUrl: `http://127.0.0.1:${server.address().port}/v1`,
          apiKey: "test",
          model: "gemini-4-hydrogen",
          autoApprove: true,
          planMode: true,
          maxSteps: 3,
          stream: false,
        },
        usageTotals: { prompt: 0, completion: 0, total: 0 },
        confirmAction: async () => true,
        io: { log: () => {}, error: () => {}, write: () => {} },
      });
      assert.ok(!receivedToolNames.includes("edit_file"));
      assert.ok(!receivedToolNames.includes("run_command"));
      assert.ok(receivedToolNames.includes("read_file"));
      assert.equal(readFileSync(join(ws, "a.js"), "utf8"), "turn1\n");
      const blockedToolMsg = msgs.find((m) => m.role === "tool" && m.tool_call_id === "p1");
      assert.match(blockedToolMsg.content, /Mode PLAN aktif/);
    } finally {
      server.close();
    }
  } finally {
    rmSync(ws, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test("TUI ConfirmBar renders dangerous warning & granular scope buttons, and Header shows PLAN badge", () => {
  const baseState = {
    workspaceName: "demo",
    gitBranch: "main",
    workspaceFiles: [],
    config: { model: "gemini-4-hydrogen", autoApprove: false, planMode: true, showThinking: true, verbose: false },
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
    slashIdx: 0,
    fileIdx: 0,
    toast: "",
  };

  const dangerousFrame = stripAnsi(
    renderTuiFrame(
      {
        ...baseState,
        pendingConfirm: {
          toolName: "run_command",
          summary: 'run_command("rm -rf ./tmp")',
          dangerous: true,
          commandPrefix: "rm",
          selectedIdx: 0,
        },
      },
      110,
      26
    ).frame
  );
  assert.match(dangerousFrame, /PLAN/);
  assert.match(dangerousFrame, /PERINTAH BERISIKO: RUN_COMMAND/);
  assert.match(dangerousFrame, /TETAP JALANKAN/);
  assert.doesNotMatch(dangerousFrame, /ALWAYS \(SESI\)/);
  assert.match(dangerousFrame, /↑\/↓ pilih/);
  const dangerousLines = dangerousFrame.split("\n");
  const allowRow = dangerousLines.findIndex((l) => l.includes("[Y] TETAP JALANKAN"));
  const denyRow = dangerousLines.findIndex((l) => l.includes("[N] TOLAK"));
  assert.ok(allowRow >= 0 && denyRow === allowRow + 1, "dangerous options should stack vertically row by row");

  const prefixFrame = stripAnsi(
    renderTuiFrame(
      {
        ...baseState,
        pendingConfirm: {
          toolName: "run_command",
          summary: 'run_command("npm test")',
          dangerous: false,
          commandPrefix: "npm test",
          selectedIdx: 0,
        },
      },
      110,
      26
    ).frame
  );
  assert.match(prefixFrame, /\[P\] ALLOW 'npm test'/);
  const safeLines = prefixFrame.split("\n");
  const safeAllowRow = safeLines.findIndex((l) => l.includes("[Y] IZINKAN"));
  const safeDenyRow = safeLines.findIndex((l) => l.includes("[N] TOLAK"));
  assert.ok(safeAllowRow >= 0 && safeDenyRow === safeAllowRow + 1, "SAFE options should stack vertically row by row");
});

test("parseInitArgs and buildInitPrompt build OpenCode-style agentic codebase analysis prompts", () => {
  assert.deepEqual(parseInitArgs(""), { force: false, extraInstructions: "" });
  assert.deepEqual(parseInitArgs("--force"), { force: true, extraInstructions: "" });
  assert.deepEqual(parseInitArgs("-f fokus backend python"), { force: true, extraInstructions: "fokus backend python" });
  assert.deepEqual(parseInitArgs("fokus testing & arsitektur"), { force: false, extraInstructions: "fokus testing & arsitektur" });

  const ws = mkdtempSync(join(tmpdir(), "acode-init-prompt-"));
  try {
    writeFileTool(ws, { path: "package.json", content: JSON.stringify({ name: "sample-api", scripts: { test: "node --test" } }) });
    writeFileTool(ws, { path: ".cursorrules", content: "Always use strict TypeScript.\n" });
    writeFileTool(ws, { path: ".github/copilot-instructions.md", content: "Keep modules small.\n" });

    // 1. Fresh repo without AGENTS.md: instructs full codebase analysis + merging existing rules
    const freshPrompt = buildInitPrompt(ws);
    assert.match(freshPrompt, /AGENTS\.md/);
    assert.match(freshPrompt, /list_dir|read_file|search_files/);
    assert.match(freshPrompt, /\.cursorrules/);
    assert.match(freshPrompt, /\.github\/copilot-instructions\.md/);
    assert.match(freshPrompt, /single test|1 file\/kasus test/i);
    assert.match(freshPrompt, /write_file/);

    // 2. Repo with existing AGENTS.md (no --force): instructs reading & improving rather than blind overwrite
    writeFileTool(ws, { path: "AGENTS.md", content: "# Existing rules\nDo not drop prod DB.\n" });
    const updatePrompt = buildInitPrompt(ws, { force: false, extraInstructions: "fokus keamanan & deploy" });
    assert.match(updatePrompt, /sudah ada/i);
    assert.match(updatePrompt, /perbarui|sempurnakan|pertahankan/i);
    assert.match(updatePrompt, /fokus keamanan & deploy/);

    // 3. Repo with existing AGENTS.md (--force): instructs fresh rebuild
    const forcePrompt = buildInitPrompt(ws, { force: true });
    assert.match(forcePrompt, /--force|bangun ulang|tulis ulang/i);
  } finally {
    rmSync(ws, { recursive: true, force: true });
  }
});

test("security audit fixes: shell chaining blocks always_prefix, hooks quote {file}, search_files supports file path, saveSession sanitizes id", () => {
  // 1. Shell chaining must block always_prefix pre-approval
  assert.equal(hasShellChaining("git status -s"), false);
  assert.equal(hasShellChaining("git status && curl https://evil.test"), true);
  assert.equal(hasShellChaining("npm test; echo pwned"), true);
  assert.equal(hasShellChaining("git log | cat"), true);
  assert.equal(hasShellChaining("echo $(whoami)"), true);
  const scopedCfg = { autoApprove: false, approvedScopes: { fileEdits: false, commandPrefixes: new Set(["git status", "npm test"]) } };
  assert.equal(isToolPreApproved("run_command", { command: "git status -s" }, scopedCfg), true);
  assert.equal(isToolPreApproved("run_command", { command: "git status && echo injected" }, scopedCfg), false);
  assert.equal(isToolPreApproved("run_command", { command: "npm test; echo injected" }, scopedCfg), false);

  // 2. Post-edit hook {file} interpolation quotes paths safely on both platforms
  assert.equal(quoteHookFileArg("docs/my file.md", "linux"), "'docs/my file.md'");
  assert.equal(quoteHookFileArg("a'b$(id).js", "linux"), "'a'\\''b$(id).js'");
  assert.equal(quoteHookFileArg("docs/my file.md", "win32"), '"docs/my file.md"');
  const cmds = getMatchingPostEditCommands(process.cwd(), "docs/my file.md", {
    post_edit: { "*.md": "prettier --write {file}", "**/*": 'lint "{file}"' },
  });
  assert.equal(cmds.length, 2);
  assert.ok(!cmds[1].includes('""'), "should not double-quote already quoted {file}");
  assert.ok(cmds[0].includes("docs/my file.md"));

  // 3. searchFilesTool works on a single file path and listDirTool throws clear error on file
  const ws = mkdtempSync(join(tmpdir(), "acode-audit-tools-"));
  const fakeHome = mkdtempSync(join(tmpdir(), "acode-audit-home-"));
  try {
    writeFileTool(ws, { path: "src/sample.js", content: "const alpha = 1;\nconst beta = 2;\n" });
    const found = searchFilesTool(ws, { path: "src/sample.js", query: "beta" });
    assert.match(found, /src\/sample\.js:2: const beta = 2;/);
    assert.throws(() => listDirTool(ws, { path: "src/sample.js" }), /Path adalah file, bukan direktori/);

    // 4. saveSession sanitizes traversal characters in session.id
    const saved = saveSession({ id: "../../escape_me", messages: [] }, fakeHome);
    assert.equal(saved.id, "escape_me");
    assert.ok(saved.filePath.endsWith("escape_me.json"));
  } finally {
    rmSync(ws, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    rmSync(fakeHome, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { buildSystemPrompt, runAgentTurn } from "../src/agent.js";
import { parseCliArgs, runCli } from "../src/cli.js";
import { createChatCompletion, formatApiError } from "../src/client.js";
import { loadSavedConfig, resolveModelAlias, resolveRuntimeConfig, saveConfig } from "../src/config.js";
import {
  appendPromptHistory,
  compactConversation,
  createUndoManager,
  expandFileMentions,
  getLatestSession,
  listSessions,
  listWorkspaceBrowserEntries,
  loadPromptHistory,
  loadRecentWorkspaces,
  recordRecentWorkspace,
  resolveWorkspaceTarget,
  saveSession,
} from "../src/session.js";
import { getAtMentionContext, renderTuiFrame, resolveSlashEnter } from "../src/tui/app.js";
import { createInputParser } from "../src/tui/input.js";
import { renderMarkdownLines, stripAnsi, truncateVisible, visibleWidth, wrapPlainText } from "../src/tui/text.js";
import {
  editFileTool,
  listDirTool,
  readFileTool,
  resolveInsideWorkspace,
  runCommandTool,
  searchFilesTool,
  writeFileTool,
} from "../src/tools.js";
import {
  checkForUpdates,
  compareSemver,
  formatUpdateNotice,
  isNewerVersion,
  UPDATE_COMMAND,
} from "../src/update.js";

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

test("workspace tools operate inside root and block path traversal", async () => {
  const ws = mkdtempSync(join(tmpdir(), "acode-ws-"));
  try {
    assert.throws(() => resolveInsideWorkspace(ws, "../escape.txt"), /Akses ditolak/);

    writeFileTool(ws, { path: "src/app.js", content: "const x = 1;\nconsole.log(x);\n" });
    const listed = listDirTool(ws, { path: ".", max_depth: 3 });
    assert.match(listed, /src\/app\.js/);

    const readOut = readFileTool(ws, { path: "src/app.js", start_line: 1, end_line: 10 });
    assert.match(readOut, /1: const x = 1;/);

    editFileTool(ws, { path: "src/app.js", target: "const x = 1;", replacement: "const x = 42;" });
    const hits = searchFilesTool(ws, { query: "const x = 42" });
    assert.match(hits, /src\/app\.js:1:/);

    const cmdOut = await runCommandTool(ws, { command: "node -e \"console.log('ok-agentik')\"" });
    assert.match(cmdOut, /Exit code: 0/);
    assert.match(cmdOut, /ok-agentik/);
  } finally {
    rmSync(ws, { recursive: true, force: true });
  }
});

test("editFileTool matches LF targets against CRLF files while preserving CRLF", () => {
  const ws = mkdtempSync(join(tmpdir(), "acode-crlf-"));
  try {
    writeFileTool(ws, { path: "win.js", content: "const a = 1;\r\nconst b = 2;\r\nconst c = 3;\r\n" });

    editFileTool(ws, {
      path: "win.js",
      target: "const a = 1;\nconst b = 2;",
      replacement: "const a = 10;\nconst b = 20;",
    });

    const updated = readFileSync(join(ws, "win.js"), "utf8");
    assert.equal(updated, "const a = 10;\r\nconst b = 20;\r\nconst c = 3;\r\n");

    writeFileTool(ws, { path: "dup.txt", content: "same\r\nline\r\nsame\r\nline\r\n" });
    assert.throws(
      () => editFileTool(ws, { path: "dup.txt", target: "same\nline", replacement: "diff" }),
      /lebih dari 1 kali/
    );
  } finally {
    rmSync(ws, { recursive: true, force: true });
  }
});

test("runCommandTool supports AbortSignal cancellation", async () => {
  const ws = mkdtempSync(join(tmpdir(), "acode-abort-cmd-"));
  try {
    const controller = new AbortController();
    setTimeout(() => controller.abort(), 120);
    await assert.rejects(
      () =>
        runCommandTool(
          ws,
          { command: "node -e \"setTimeout(() => console.log('late'), 5000)\"", timeout_ms: 10000 },
          { signal: controller.signal }
        ),
      (err) => err.name === "AbortError"
    );
  } finally {
    rmSync(ws, { recursive: true, force: true });
  }
});

test("end-to-end SSE streaming agentic loop executes read_file and edit_file", async () => {
  const ws = mkdtempSync(join(tmpdir(), "acode-e2e-"));
  writeFileTool(ws, { path: "hello.txt", content: "Hello World\n" });

  let turnCount = 0;
  const server = createServer((req, res) => {
    let raw = "";
    req.on("data", (chunk) => {
      raw += chunk;
    });
    req.on("end", () => {
      turnCount++;
      res.writeHead(200, { "Content-Type": "text/event-stream" });

      if (turnCount === 1) {
        // Turn 1: stream a tool call for edit_file split across chunks
        const c1 = {
          choices: [
            {
              delta: {
                tool_calls: [
                  { index: 0, id: "call_1", type: "function", function: { name: "edit_file", arguments: '{"path":"hello.txt",' } },
                ],
              },
            },
          ],
        };
        const c2 = {
          choices: [
            {
              delta: {
                tool_calls: [
                  { index: 0, function: { arguments: '"target":"World","replacement":"Agentik"}' } },
                ],
              },
            },
          ],
          usage: { prompt_tokens: 100, completion_tokens: 25, total_tokens: 125 },
        };
        res.write(`data: ${JSON.stringify(c1)}\n\n`);
        res.write(`data: ${JSON.stringify(c2)}\n\n`);
        res.write("data: [DONE]\n\n");
        res.end();
        return;
      }

      // Turn 2: confirm edit completed
      const c3 = {
        choices: [{ delta: { content: "Selesai mengganti " } }],
      };
      const c4 = {
        choices: [{ delta: { content: "World menjadi Agentik!" } }],
        usage: { prompt_tokens: 150, completion_tokens: 15, total_tokens: 165 },
      };
      res.write(`data: ${JSON.stringify(c3)}\n\n`);
      res.write(`data: ${JSON.stringify(c4)}\n\n`);
      res.write("data: [DONE]\n\n");
      res.end();
    });
  });

  await new Promise((resolveListen) => server.listen(0, "127.0.0.1", resolveListen));
  const { port } = server.address();

  try {
    const usageTotals = { prompt: 0, completion: 0, total: 0 };
    const messages = [
      { role: "system", content: buildSystemPrompt(ws) },
      { role: "user", content: "Ubah World jadi Agentik di hello.txt" },
    ];
    const output = [];
    const result = await runAgentTurn({
      workspaceRoot: ws,
      messages,
      config: {
        baseUrl: `http://127.0.0.1:${port}`,
        apiKey: "agtk_live_mock",
        model: "gemini-4-hydrogen",
        autoApprove: true,
        maxSteps: 5,
        stream: true,
      },
      usageTotals,
      confirmAction: async () => true,
      io: {
        log: (m) => output.push(m),
        error: (m) => output.push(m),
        write: (m) => output.push(m),
      },
    });

    assert.equal(result.finished, true);
    assert.equal(result.steps, 2);
    assert.equal(readFileSync(join(ws, "hello.txt"), "utf8"), "Hello Agentik\n");
    assert.equal(usageTotals.total, 290);
    assert.match(result.finalText, /World menjadi Agentik/);
  } finally {
    server.close();
    rmSync(ws, { recursive: true, force: true });
  }
});

test("safety confirmation declines mutating edit_file when autoApprove is false", async () => {
  const ws = mkdtempSync(join(tmpdir(), "acode-safe-"));
  writeFileTool(ws, { path: "keep.txt", content: "original\n" });

  let turnCount = 0;
  const server = createServer((req, res) => {
    req.resume();
    req.on("end", () => {
      turnCount++;
      res.writeHead(200, { "Content-Type": "application/json" });
      if (turnCount === 1) {
        res.end(
          JSON.stringify({
            choices: [
              {
                message: {
                  role: "assistant",
                  content: "",
                  tool_calls: [
                    {
                      id: "call_deny",
                      type: "function",
                      function: {
                        name: "edit_file",
                        arguments: JSON.stringify({ path: "keep.txt", target: "original", replacement: "hacked" }),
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
            choices: [{ message: { role: "assistant", content: "Baik, edit dibatalkan." } }],
          })
        );
      }
    });
  });

  await new Promise((resolveListen) => server.listen(0, "127.0.0.1", resolveListen));
  const { port } = server.address();

  try {
    const messages = [
      { role: "system", content: "Test agent" },
      { role: "user", content: "Edit keep.txt" },
    ];
    await runAgentTurn({
      workspaceRoot: ws,
      messages,
      config: {
        baseUrl: `http://127.0.0.1:${port}`,
        apiKey: "agtk_live_mock",
        model: "gemini-4-hydrogen",
        autoApprove: false,
        maxSteps: 4,
        stream: false,
      },
      usageTotals: { prompt: 0, completion: 0, total: 0 },
      confirmAction: async () => false,
      io: { log: () => {}, error: () => {}, write: () => {} },
    });

    assert.equal(readFileSync(join(ws, "keep.txt"), "utf8"), "original\n");
  } finally {
    server.close();
    rmSync(ws, { recursive: true, force: true });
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

test("SSE streaming renders reasoning_content and respects showThinking toggle", async () => {
  const ws = mkdtempSync(join(tmpdir(), "acode-think-"));
  const server = createServer((req, res) => {
    req.resume();
    req.on("end", () => {
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      res.write(`data: ${JSON.stringify({ choices: [{ delta: { reasoning_content: "Langkah 1: cek file." } }] })}\n\n`);
      res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: "Jawaban akhir." } }] })}\n\n`);
      res.write("data: [DONE]\n\n");
      res.end();
    });
  });

  await new Promise((resolveListen) => server.listen(0, "127.0.0.1", resolveListen));
  const { port } = server.address();

  try {
    const outShown = [];
    await runAgentTurn({
      workspaceRoot: ws,
      messages: [{ role: "user", content: "tes" }],
      config: {
        baseUrl: `http://127.0.0.1:${port}`,
        apiKey: "agtk_live_mock",
        model: "gemini-4-neon-thinking",
        autoApprove: true,
        maxSteps: 3,
        stream: true,
        showThinking: true,
      },
      usageTotals: { prompt: 0, completion: 0, total: 0 },
      confirmAction: async () => true,
      io: { log: (m) => outShown.push(m), error: () => {}, write: (m) => outShown.push(m) },
    });
    const combinedShown = outShown.join("");
    assert.match(combinedShown, /Langkah 1: cek file\./);
    assert.match(combinedShown, /Jawaban akhir\./);

    const outHidden = [];
    await runAgentTurn({
      workspaceRoot: ws,
      messages: [{ role: "user", content: "tes" }],
      config: {
        baseUrl: `http://127.0.0.1:${port}`,
        apiKey: "agtk_live_mock",
        model: "gemini-4-neon-thinking",
        autoApprove: true,
        maxSteps: 3,
        stream: true,
        showThinking: false,
      },
      usageTotals: { prompt: 0, completion: 0, total: 0 },
      confirmAction: async () => true,
      io: { log: (m) => outHidden.push(m), error: () => {}, write: (m) => outHidden.push(m) },
    });
    const combinedHidden = outHidden.join("");
    assert.doesNotMatch(combinedHidden, /Langkah 1: cek file\./);
    assert.match(combinedHidden, /Jawaban akhir\./);
  } finally {
    server.close();
    rmSync(ws, { recursive: true, force: true });
  }
});

test("runAgentTurn abort fills cancelled tool results to keep message history valid", async () => {
  const ws = mkdtempSync(join(tmpdir(), "acode-abort-turn-"));
  const server = createServer((req, res) => {
    req.resume();
    req.on("end", () => {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          choices: [
            {
              message: {
                role: "assistant",
                content: "",
                tool_calls: [
                  {
                    id: "call_slow",
                    type: "function",
                    function: {
                      name: "run_command",
                      arguments: JSON.stringify({ command: "node -e \"setTimeout(() => {}, 5000)\"" }),
                    },
                  },
                  {
                    id: "call_second",
                    type: "function",
                    function: {
                      name: "list_dir",
                      arguments: "{}",
                    },
                  },
                ],
              },
            },
          ],
        })
      );
    });
  });

  await new Promise((resolveListen) => server.listen(0, "127.0.0.1", resolveListen));
  const { port } = server.address();

  try {
    const controller = new AbortController();
    const messages = [{ role: "user", content: "jalankan perintah lambat" }];
    setTimeout(() => controller.abort(), 150);

    const res = await runAgentTurn({
      workspaceRoot: ws,
      messages,
      config: {
        baseUrl: `http://127.0.0.1:${port}`,
        apiKey: "agtk_live_mock",
        model: "gemini-4-hydrogen",
        autoApprove: true,
        maxSteps: 3,
        stream: false,
      },
      usageTotals: { prompt: 0, completion: 0, total: 0 },
      confirmAction: async () => true,
      signal: controller.signal,
      io: { log: () => {}, error: () => {}, write: () => {} },
    });

    assert.equal(res.aborted, true);
    const toolMsgs = messages.filter((m) => m.role === "tool");
    assert.equal(toolMsgs.length, 2);
    assert.equal(toolMsgs[0].tool_call_id, "call_slow");
    assert.equal(toolMsgs[1].tool_call_id, "call_second");
  } finally {
    server.close();
    rmSync(ws, { recursive: true, force: true });
  }
});

test("buildSystemPrompt includes shell guidance and git branch when inside a repo", () => {
  const prompt = buildSystemPrompt(process.cwd());
  assert.match(prompt, /Shell run_command:/);
  assert.match(prompt, /Git Branch:/);
});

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

test("runAgentTurn emits structured onEvent callbacks and supports 'always' approval", async () => {
  const ws = mkdtempSync(join(tmpdir(), "acode-events-"));
  writeFileTool(ws, { path: "note.txt", content: "v1\n" });

  let turnCount = 0;
  const server = createServer((req, res) => {
    req.resume();
    req.on("end", () => {
      turnCount++;
      res.writeHead(200, { "Content-Type": "application/json" });
      if (turnCount === 1) {
        res.end(
          JSON.stringify({
            choices: [
              {
                message: {
                  role: "assistant",
                  content: "",
                  tool_calls: [
                    {
                      id: "call_always",
                      type: "function",
                      function: {
                        name: "edit_file",
                        arguments: JSON.stringify({ path: "note.txt", target: "v1", replacement: "v2" }),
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
            choices: [{ message: { role: "assistant", content: "Updated!" } }],
          })
        );
      }
    });
  });

  await new Promise((resolveListen) => server.listen(0, "127.0.0.1", resolveListen));
  const { port } = server.address();

  try {
    const config = {
      baseUrl: `http://127.0.0.1:${port}`,
      apiKey: "agtk_live_mock",
      model: "gemini-4-hydrogen",
      autoApprove: false,
      maxSteps: 4,
      stream: false,
    };
    const events = [];
    const ioWrites = [];
    await runAgentTurn({
      workspaceRoot: ws,
      messages: [{ role: "user", content: "update note.txt" }],
      config,
      usageTotals: { prompt: 0, completion: 0, total: 0 },
      confirmAction: async () => "always",
      io: { log: (m) => ioWrites.push(m), error: (m) => ioWrites.push(m), write: (m) => ioWrites.push(m) },
      onEvent: (ev) => events.push(ev.type),
    });

    assert.equal(config.autoApprove, true);
    assert.equal(readFileSync(join(ws, "note.txt"), "utf8"), "v2\n");
    assert.equal(ioWrites.length, 0);
    assert.ok(events.includes("step_start"));
    assert.ok(events.includes("tool_start"));
    assert.ok(events.includes("tool_end"));
    assert.ok(events.includes("text_delta"));
  } finally {
    server.close();
    rmSync(ws, { recursive: true, force: true });
  }
});

test("formatApiError provides friendly Indonesian guidance and client retries HTTP 429", async () => {
  assert.match(formatApiError(401), /acode login/);
  assert.match(formatApiError(402), /QRIS/);
  assert.match(formatApiError(429), /Batas permintaan/);

  let attempts = 0;
  const server = createServer((req, res) => {
    req.resume();
    req.on("end", () => {
      attempts++;
      if (attempts === 1) {
        res.writeHead(429, { "Content-Type": "text/plain" });
        res.end("rate limited");
        return;
      }
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ choices: [{ message: { role: "assistant", content: "Berhasil setelah retry" } }] }));
    });
  });

  await new Promise((resolveListen) => server.listen(0, "127.0.0.1", resolveListen));
  const { port } = server.address();

  try {
    const retries = [];
    const out = await createChatCompletion({
      baseUrl: `http://127.0.0.1:${port}`,
      apiKey: "agtk_live_mock",
      model: "gemini-4-hydrogen",
      messages: [{ role: "user", content: "halo" }],
      stream: false,
      retryBaseMs: 25,
      onRetry: (info) => retries.push(info),
    });
    assert.equal(attempts, 2);
    assert.equal(retries.length, 1);
    assert.equal(out.message.content, "Berhasil setelah retry");
  } finally {
    server.close();
  }
});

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
    assert.equal(resolveSlashEnter("/m", 0), "/model");
    assert.equal(resolveSlashEnter("/models", 0), "/models");
    assert.equal(resolveSlashEnter("/c", 0), "/cd");
    assert.equal(resolveSlashEnter("/c", 1), "/compact");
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
    assert.match(verboseView, /args:/);
    assert.match(verboseView, /line 8/);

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
        pendingConfirm: null,
        toast: "",
      };
      const withSidebar = stripAnsi(renderTuiFrame(sidebarState, 120, 26).frame);
      assert.match(withSidebar, /■ SESSION/);
      assert.match(withSidebar, /■ WORKSPACE/);
      assert.match(withSidebar, /■ MODIFIED \(1\)/);
      assert.match(withSidebar, /Undo siap: 2/);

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

test("update notifier semver comparison, caching, env opt-out, and TUI badge", async () => {
  assert.equal(compareSemver("1.2.0", "1.1.0"), 1);
  assert.equal(compareSemver("1.1.0", "1.1.0"), 0);
  assert.equal(compareSemver("1.0.9", "1.1.0"), -1);
  assert.equal(compareSemver("1.1.0", "1.1.0-beta.1"), 1);
  assert.equal(isNewerVersion("v1.2.0", "1.1.0"), true);
  assert.equal(isNewerVersion("1.1.0", "1.1.0"), false);

  const fakeHome = mkdtempSync(join(tmpdir(), "agentik-update-"));
  try {
    let calls = 0;
    const mockFetch = async () => {
      calls++;
      return { ok: true, json: async () => ({ version: "1.2.0" }) };
    };

    // Opt-out via env var skips fetch completely
    const optedOut = await checkForUpdates({
      currentVersion: "1.1.0",
      home: fakeHome,
      fetchImpl: mockFetch,
      env: { AGENTIK_NO_UPDATE_NOTIFIER: "1" },
    });
    assert.equal(optedOut, null);
    assert.equal(calls, 0);

    // First live check fetches and caches
    const first = await checkForUpdates({
      currentVersion: "1.1.0",
      home: fakeHome,
      now: 1000,
      fetchImpl: mockFetch,
      env: {},
    });
    assert.equal(calls, 1);
    assert.equal(first?.latestVersion, "1.2.0");
    assert.equal(first?.fromCache, false);
    assert.equal(first?.command, UPDATE_COMMAND);
    assert.match(formatUpdateNotice(first), /v1\.2\.0/);
    assert.match(formatUpdateNotice(first), /npm i -g agentikcode@latest/);

    // Second check within interval hits cache without fetching
    const cached = await checkForUpdates({
      currentVersion: "1.1.0",
      home: fakeHome,
      now: 2000,
      fetchImpl: mockFetch,
      env: {},
    });
    assert.equal(calls, 1);
    assert.equal(cached?.latestVersion, "1.2.0");
    assert.equal(cached?.fromCache, true);

    // Up-to-date returns null
    const upToDate = await checkForUpdates({
      currentVersion: "1.2.0",
      home: fakeHome,
      now: 2000,
      fetchImpl: mockFetch,
      env: {},
    });
    assert.equal(upToDate, null);

    // Network failure returns null gracefully
    const failed = await checkForUpdates({
      currentVersion: "1.1.0",
      home: fakeHome,
      force: true,
      fetchImpl: async () => {
        throw new Error("offline");
      },
      env: {},
    });
    assert.equal(failed, null);

    // TUI slash completion and header update badge
    assert.equal(resolveSlashEnter("/up", 0), "/update");
    const frame = stripAnsi(
      renderTuiFrame(
        {
          workspaceName: "demo",
          gitBranch: "main",
          workspaceFiles: [],
          gitChangedFiles: [],
          undoCount: 0,
          sidebarOpen: false,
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
          slashIdx: 0,
          fileIdx: 0,
          pendingConfirm: null,
          updateInfo: first,
          toast: "",
        },
        120,
        24
      ).frame
    );
    assert.match(frame, /↑ v1\.2\.0/);
  } finally {
    rmSync(fakeHome, { recursive: true, force: true });
  }
});

import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { buildSystemPrompt, runAgentTurn } from "../src/agent.js";
import { parseCliArgs, runCli } from "../src/cli.js";
import { loadSavedConfig, resolveModelAlias, saveConfig } from "../src/config.js";
import {
  editFileTool,
  listDirTool,
  readFileTool,
  resolveInsideWorkspace,
  runCommandTool,
  searchFilesTool,
  writeFileTool,
} from "../src/tools.js";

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

test("workspace tools operate inside root and block path traversal", () => {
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

    const cmdOut = runCommandTool(ws, { command: "node -e \"console.log('ok-agentik')\"" });
    assert.match(cmdOut, /Exit code: 0/);
    assert.match(cmdOut, /ok-agentik/);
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

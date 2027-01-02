import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { buildSystemPrompt, detectPrematureStop, hasProjectInstructions, runAgentTurn, runWithConcurrency, summarizeToolCall } from "../src/agent.js";
import { createChatCompletion, formatApiError } from "../src/client.js";
import { createUndoManager } from "../src/session.js";
import { writeFileTool } from "../src/tools.js";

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
    try {
      rmSync(ws, { recursive: true, force: true, maxRetries: 10, retryDelay: 150 });
    } catch {
      // Windows may briefly hold cwd handle after taskkill
    }
  }
});

test("buildSystemPrompt includes shell guidance and git branch when inside a repo", () => {
  const prompt = buildSystemPrompt(process.cwd());
  assert.match(prompt, /Shell run_command:/);
  assert.match(prompt, /Git Branch:/);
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
  assert.match(formatApiError(402), /Saldo token Agentik/);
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
    server.closeAllConnections?.();
    server.close();
  }
});

test("createChatCompletion auto-retries premature SSE disconnect and formats mid-stream termination", async () => {
  let reqCount = 0;
  const server = createServer((req, res) => {
    req.resume();
    req.on("end", () => {
      reqCount++;
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      res.flushHeaders();
      if (reqCount === 1) {
        setTimeout(() => res.socket.destroy(), 10);
      } else if (reqCount === 2) {
        res.write("data: " + JSON.stringify({ choices: [{ delta: { content: "Recovered!" } }] }) + "\n\n");
        res.end("data: [DONE]\n\n");
      } else {
        res.write("data: " + JSON.stringify({ choices: [{ delta: { content: "Sebagian " } }] }) + "\n\n");
        setTimeout(() => res.socket.destroy(), 10);
      }
    });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const { port } = server.address();
  try {
    const retries = [];
    const res = await createChatCompletion({
      baseUrl: "http://127.0.0.1:" + port,
      apiKey: "agtk_live_mock",
      model: "gemini-4-hydrogen",
      messages: [{ role: "user", content: "hi" }],
      stream: true,
      maxRetries: 2,
      retryBaseMs: 10,
      onRetry: (info) => retries.push(info),
    });
    assert.equal(res.message.content, "Recovered!");
    assert.equal(retries.length, 1);
    assert.match(retries[0].reason, /Koneksi stream terputus/i);

    await assert.rejects(
      () => createChatCompletion({
        baseUrl: "http://127.0.0.1:" + port,
        apiKey: "agtk_live_mock",
        model: "gemini-4-hydrogen",
        messages: [{ role: "user", content: "hi" }],
        stream: true,
        maxRetries: 2,
        retryBaseMs: 10,
      }),
      /Koneksi stream ke gateway Agentik terputus/
    );
    assert.equal(reqCount, 3);
  } finally {
    server.close();
  }
});

test("runAgentTurn keeps active turn append-only (no mid-turn pruning) so multi-file reads stay intact", async () => {
  const ws = mkdtempSync(join(tmpdir(), "acode-append-only-"));
  for (const name of ["a.js", "b.js", "c.js", "d.js"]) {
    writeFileTool(ws, { path: name, content: `// ${name}\n` + `const line = "${name}";\n`.repeat(200) });
  }

  const capturedBodies = [];
  let step = 0;
  const files = ["a.js", "b.js", "c.js", "d.js"];
  const server = createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => { raw += c; });
    req.on("end", () => {
      capturedBodies.push(JSON.parse(raw));
      step++;
      res.writeHead(200, { "Content-Type": "application/json" });
      if (step <= 4) {
        res.end(
          JSON.stringify({
            choices: [
              {
                message: {
                  role: "assistant",
                  content: null,
                  tool_calls: [
                    {
                      id: `read_${step}`,
                      type: "function",
                      function: { name: "read_file", arguments: JSON.stringify({ path: files[step - 1] }) },
                    },
                  ],
                },
              },
            ],
          })
        );
      } else {
        res.end(JSON.stringify({ choices: [{ message: { role: "assistant", content: "Semua 4 file terbaca utuh." } }] }));
      }
    });
  });

  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const { port } = server.address();
  try {
    const messages = [
      { role: "system", content: "sys" },
      { role: "user", content: "baca 4 file lalu rangkum" },
    ];
    const result = await runAgentTurn({
      workspaceRoot: ws,
      messages,
      config: {
        baseUrl: `http://127.0.0.1:${port}`,
        apiKey: "agtk_live_mock",
        model: "gemini-4-neon-thinking",
        autoApprove: true,
        maxSteps: 10,
        stream: false,
      },
      usageTotals: { prompt: 0, completion: 0, total: 0 },
      confirmAction: async () => true,
      io: { log: () => {}, error: () => {}, write: () => {} },
    });

    assert.equal(result.finished, true);
    assert.equal(capturedBodies.length, 5);
    const finalToolMsgs = capturedBodies[4].messages.filter((m) => m.role === "tool");
    assert.equal(finalToolMsgs.length, 4);
    for (const tm of finalToolMsgs) {
      assert.doesNotMatch(tm.content, /^\[Output tool lama diringkas/);
    }
    // Prefix stability: step 2's first 4 messages must be byte-identical in step 5
    assert.deepEqual(capturedBodies[4].messages.slice(0, 4), capturedBodies[1].messages.slice(0, 4));
  } finally {
    server.close();
    rmSync(ws, { recursive: true, force: true });
  }
});

test("runAgentTurn loop guard warns on 2nd duplicate read, breaks on 3rd, and resets after edit_file", async () => {
  const ws = mkdtempSync(join(tmpdir(), "acode-loop-guard-"));
  writeFileTool(ws, { path: "app.js", content: "const x = 1;\nconst y = 2;\n" });

  let mode = "repeat";
  let turn = 0;
  const server = createServer((req, res) => {
    req.resume();
    req.on("end", () => {
      turn++;
      res.writeHead(200, { "Content-Type": "application/json" });
      if (mode === "repeat") {
        res.end(
          JSON.stringify({
            choices: [
              {
                message: {
                  role: "assistant",
                  content: null,
                  tool_calls: [
                    {
                      id: `dup_${turn}`,
                      type: "function",
                      function: { name: "read_file", arguments: JSON.stringify({ path: "app.js", start_line: 1, end_line: 2 }) },
                    },
                  ],
                },
              },
            ],
          })
        );
        return;
      }
      // mode === "edit_then_reread": read -> edit -> read -> finish
      if (turn === 1 || turn === 3) {
        res.end(
          JSON.stringify({
            choices: [
              {
                message: {
                  role: "assistant",
                  content: null,
                  tool_calls: [
                    {
                      id: `rw_${turn}`,
                      type: "function",
                      function: { name: "read_file", arguments: JSON.stringify({ path: "app.js", start_line: 1, end_line: 2 }) },
                    },
                  ],
                },
              },
            ],
          })
        );
      } else if (turn === 2) {
        res.end(
          JSON.stringify({
            choices: [
              {
                message: {
                  role: "assistant",
                  content: null,
                  tool_calls: [
                    {
                      id: "ed_2",
                      type: "function",
                      function: { name: "edit_file", arguments: JSON.stringify({ path: "app.js", target: "x = 1", replacement: "x = 9" }) },
                    },
                  ],
                },
              },
            ],
          })
        );
      } else {
        res.end(JSON.stringify({ choices: [{ message: { role: "assistant", content: "Edit dan verifikasi selesai." } }] }));
      }
    });
  });

  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const { port } = server.address();
  try {
    // Part A: identical repeated read_file breaks at step 3
    const events = [];
    const messagesA = [{ role: "user", content: "cek app.js" }];
    const resA = await runAgentTurn({
      workspaceRoot: ws,
      messages: messagesA,
      config: {
        baseUrl: `http://127.0.0.1:${port}`,
        apiKey: "agtk_live_mock",
        model: "gemini-4-neon-thinking",
        autoApprove: true,
        maxSteps: 15,
        stream: false,
      },
      usageTotals: { prompt: 0, completion: 0, total: 0 },
      confirmAction: async () => true,
      onEvent: (ev) => events.push(ev),
    });

    assert.equal(resA.finished, false);
    assert.equal(resA.loopDetected, true);
    assert.equal(resA.steps, 3);
    assert.ok(events.some((e) => e.type === "loop_detected"));
    const toolMsgsA = messagesA.filter((m) => m.role === "tool");
    assert.equal(toolMsgsA.length, 3);
    assert.match(toolMsgsA[1].content, /LOOP GUARD/i);

    // Part B: read -> edit -> read succeeds cleanly with no false positive
    mode = "edit_then_reread";
    turn = 0;
    const eventsB = [];
    const resB = await runAgentTurn({
      workspaceRoot: ws,
      messages: [{ role: "user", content: "ubah x jadi 9 lalu cek" }],
      config: {
        baseUrl: `http://127.0.0.1:${port}`,
        apiKey: "agtk_live_mock",
        model: "gemini-4-neon-thinking",
        autoApprove: true,
        maxSteps: 10,
        stream: false,
      },
      usageTotals: { prompt: 0, completion: 0, total: 0 },
      confirmAction: async () => true,
      onEvent: (ev) => eventsB.push(ev),
    });

    assert.equal(resB.finished, true);
    assert.ok(!resB.loopDetected);
    assert.ok(!eventsB.some((e) => e.type === "loop_detected"));
  } finally {
    server.close();
    rmSync(ws, { recursive: true, force: true });
  }
});

test("runAgentTurn does not mid-turn auto-compact normal reads and preserves active user prompt", async () => {
  const ws = mkdtempSync(join(tmpdir(), "acode-nocompact-mid-"));
  for (let i = 1; i <= 4; i++) {
    writeFileTool(ws, { path: `mod${i}.js`, content: `// mod ${i}\n` + `export const v${i} = ${i};\n`.repeat(120) });
  }

  let step = 0;
  const server = createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      step++;
      const body = JSON.parse(raw);
      // Every single step MUST still contain the active user prompt
      assert.ok(
        body.messages.some((m) => m.role === "user" && String(m.content).includes("audit 4 modul")),
        `step ${step} lost active user message`
      );
      res.writeHead(200, { "Content-Type": "application/json" });
      if (step <= 4) {
        res.end(
          JSON.stringify({
            choices: [
              {
                message: {
                  role: "assistant",
                  content: "",
                  tool_calls: [
                    {
                      id: `m_${step}`,
                      type: "function",
                      function: { name: "read_file", arguments: JSON.stringify({ path: `mod${step}.js` }) },
                    },
                  ],
                },
              },
            ],
          })
        );
        return;
      }
      res.end(JSON.stringify({ choices: [{ message: { role: "assistant", content: "Semua 4 modul selesai dibaca." } }] }));
    });
  });

  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const { port } = server.address();
  try {
    const events = [];
    const messages = [
      { role: "system", content: "sys" },
      { role: "user", content: "audit 4 modul sekaligus" },
    ];
    const result = await runAgentTurn({
      workspaceRoot: ws,
      messages,
      config: {
        baseUrl: `http://127.0.0.1:${port}`,
        apiKey: "agtk_live_mock",
        model: "gemini-4-neon-thinking",
        autoApprove: true,
        maxSteps: 8,
        stream: false,
        autoCompactTokenLimit: 1000, // low normal cap must NOT wipe active turn mid-loop
      },
      usageTotals: { prompt: 0, completion: 0, total: 0 },
      confirmAction: async () => true,
      onEvent: (ev) => events.push(ev),
    });
    assert.equal(result.finished, true);
    assert.equal(events.some((e) => e.type === "auto_compact"), false);
    assert.equal(messages.filter((m) => m.role === "tool").length, 4);
  } finally {
    server.close();
    rmSync(ws, { recursive: true, force: true });
  }
});

test("runAgentTurn loop guard allows non-overlapping chunks of large file and distinct search_files queries", async () => {
  const ws = mkdtempSync(join(tmpdir(), "acode-loop-fp-"));
  const bigLines = Array.from({ length: 600 }, (_, i) => `export const line_${i + 1} = ${i + 1};`).join("\n") + "\n";
  writeFileTool(ws, { path: "big.js", content: bigLines });

  const calls = [
    { name: "read_file", args: { path: "big.js", start_line: 1, end_line: 100 } },
    { name: "read_file", args: { path: "big.js", start_line: 101, end_line: 200 } },
    { name: "read_file", args: { path: "big.js", start_line: 201, end_line: 300 } },
    { name: "read_file", args: { path: "big.js", start_line: 301, end_line: 400 } },
    { name: "read_file", args: { path: "big.js", start_line: 401, end_line: 500 } },
    { name: "read_file", args: { path: "big.js", start_line: 501, end_line: 600 } },
    { name: "search_files", args: { path: ".", query: "line_10" } },
    { name: "search_files", args: { path: ".", query: "line_500" } },
    { name: "search_files", args: { path: ".", query: "line_599" } },
  ];

  let idx = 0;
  const server = createServer((req, res) => {
    req.resume();
    req.on("end", () => {
      res.writeHead(200, { "Content-Type": "application/json" });
      if (idx < calls.length) {
        const c = calls[idx++];
        res.end(
          JSON.stringify({
            choices: [
              {
                message: {
                  role: "assistant",
                  content: "",
                  tool_calls: [{ id: `c_${idx}`, type: "function", function: { name: c.name, arguments: JSON.stringify(c.args) } }],
                },
              },
            ],
          })
        );
        return;
      }
      res.end(JSON.stringify({ choices: [{ message: { role: "assistant", content: "Selesai membaca semua 6 chunk & 3 query." } }] }));
    });
  });

  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const { port } = server.address();
  try {
    const events = [];
    const messages = [{ role: "user", content: "audit seluruh big.js" }];
    const res = await runAgentTurn({
      workspaceRoot: ws,
      messages,
      config: {
        baseUrl: `http://127.0.0.1:${port}`,
        apiKey: "agtk_live_mock",
        model: "gemini-4-neon-thinking",
        autoApprove: true,
        maxSteps: 15,
        stream: false,
      },
      usageTotals: { prompt: 0, completion: 0, total: 0 },
      confirmAction: async () => true,
      onEvent: (ev) => events.push(ev),
    });

    assert.equal(res.finished, true);
    assert.ok(!res.loopDetected);
    assert.equal(events.some((e) => e.type === "loop_detected"), false);
    const toolMsgs = messages.filter((m) => m.role === "tool");
    assert.equal(toolMsgs.length, calls.length);
    assert.equal(toolMsgs.some((m) => String(m.content).includes("[LOOP GUARD]")), false);
  } finally {
    server.close();
    rmSync(ws, { recursive: true, force: true });
  }
});

test("runWithConcurrency caps parallel workers and preserves exact item order", async () => {
  let active = 0;
  let maxActive = 0;
  const items = [40, 10, 30, 5, 25, 15];
  const results = await runWithConcurrency(items, 2, async (delayMs, idx) => {
    active++;
    if (active > maxActive) maxActive = active;
    await new Promise((r) => setTimeout(r, delayMs));
    active--;
    return `${idx}:${delayMs}`;
  });
  assert.equal(maxActive, 2);
  assert.deepEqual(results, ["0:40", "1:10", "2:30", "3:5", "4:25", "5:15"]);
});

test("buildSystemPrompt encourages parallel read batching & multi-edit edits[] and summarizeToolCall labels multi-edits", () => {
  const ws = mkdtempSync(join(tmpdir(), "acode-prompt-batch-"));
  try {
    const prompt = buildSystemPrompt(ws);
    assert.match(prompt, /paralel/i);
    assert.match(prompt, /edits:\s*\[\{\s*target,\s*replacement\s*\}/);
    assert.equal(
      summarizeToolCall("edit_file", {
        path: "src/app.js",
        edits: [
          { target: "a", replacement: "b" },
          { target: "c", replacement: "d" },
        ],
      }),
      "edit_file(src/app.js, 2 edits)"
    );
    assert.equal(
      summarizeToolCall("edit_file", { path: "src/app.js", target: "a", replacement: "b" }),
      "edit_file(src/app.js)"
    );
  } finally {
    rmSync(ws, { recursive: true, force: true });
  }
});

test("runAgentTurn preserves prior undo snapshot when a failed tool call does not record a snapshot", async () => {
  const ws = mkdtempSync(join(tmpdir(), "acode-undo-safe-"));
  writeFileTool(ws, { path: "good.txt", content: "v1\n" });
  const undo = createUndoManager(ws);

  let step = 0;
  const server = createServer((req, res) => {
    req.resume();
    req.on("end", () => {
      step++;
      res.writeHead(200, { "Content-Type": "application/json" });
      if (step === 1) {
        res.end(
          JSON.stringify({
            choices: [
              {
                message: {
                  role: "assistant",
                  content: null,
                  tool_calls: [
                    {
                      id: "ok_edit",
                      type: "function",
                      function: {
                        name: "edit_file",
                        arguments: JSON.stringify({ path: "good.txt", target: "v1", replacement: "v2" }),
                      },
                    },
                    {
                      id: "bad_outside",
                      type: "function",
                      function: {
                        name: "write_file",
                        arguments: JSON.stringify({ path: "../outside.txt", content: "nope" }),
                      },
                    },
                  ],
                },
              },
            ],
          })
        );
      } else {
        res.end(JSON.stringify({ choices: [{ message: { role: "assistant", content: "Selesai." } }] }));
      }
    });
  });

  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const { port } = server.address();
  try {
    const messages = [
      { role: "system", content: "sys" },
      { role: "user", content: "edit lalu coba tulis di luar" },
    ];
    const res = await runAgentTurn({
      workspaceRoot: ws,
      messages,
      config: {
        baseUrl: `http://127.0.0.1:${port}`,
        apiKey: "agtk_live_mock",
        model: "gemini-4-hydrogen",
        autoApprove: true,
        maxSteps: 4,
        stream: false,
      },
      usageTotals: { prompt: 0, completion: 0, total: 0 },
      undoManager: undo,
      confirmAction: async () => true,
      io: { log: () => {}, error: () => {}, write: () => {} },
    });
    assert.equal(res.finished, true);
    assert.equal(readFileSync(join(ws, "good.txt"), "utf8"), "v2\n");
    // Snapshot for good.txt MUST still exist even though ../outside.txt failed
    assert.equal(undo.count(), 1);
    const u = undo.undoLast();
    assert.equal(u.ok, true);
    assert.equal(readFileSync(join(ws, "good.txt"), "utf8"), "v1\n");
  } finally {
    server.close();
    rmSync(ws, { recursive: true, force: true });
  }
});

test("runAgentTurn keeps undo snapshot when post-edit hook confirmation aborts after file mutation", async () => {
  const ws = mkdtempSync(join(tmpdir(), "acode-undo-hook-"));
  writeFileTool(ws, { path: "app.js", content: "export const x = 1;\n" });
  writeFileTool(ws, {
    path: ".agentik-hooks.json",
    content: JSON.stringify({ post_edit: [{ match: "*.js", command: "echo ok" }] }),
  });
  const undo = createUndoManager(ws);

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
                content: null,
                tool_calls: [
                  {
                    id: "edit_1",
                    type: "function",
                    function: {
                      name: "edit_file",
                      arguments: JSON.stringify({ path: "app.js", target: "x = 1", replacement: "x = 2" }),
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

  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const { port } = server.address();
  try {
    const messages = [
      { role: "system", content: "sys" },
      { role: "user", content: "ubah app.js" },
    ];
    const res = await runAgentTurn({
      workspaceRoot: ws,
      messages,
      config: {
        baseUrl: `http://127.0.0.1:${port}`,
        apiKey: "agtk_live_mock",
        model: "gemini-4-hydrogen",
        autoApprove: true,
        maxSteps: 4,
        stream: false,
        hooksTrustHome: ws,
        persistHookTrust: false,
      },
      usageTotals: { prompt: 0, completion: 0, total: 0 },
      undoManager: undo,
      confirmAction: async (toolName) => {
        if (toolName === "run_hooks") {
          const err = new Error("Aborted");
          err.name = "AbortError";
          throw err;
        }
        return true;
      },
      io: { log: () => {}, error: () => {}, write: () => {} },
    });
    assert.equal(res.aborted, true);
    assert.equal(readFileSync(join(ws, "app.js"), "utf8"), "export const x = 2;\n");
    // Snapshot must NOT be discarded because edit_file already mutated app.js
    assert.equal(undo.count(), 1);
    assert.equal(undo.undoLast().ok, true);
    assert.equal(readFileSync(join(ws, "app.js"), "utf8"), "export const x = 1;\n");
  } finally {
    server.close();
    rmSync(ws, { recursive: true, force: true });
  }
});

test("createChatCompletion flushes final SSE event without trailing blank line at EOF", async () => {
  const server = createServer((req, res) => {
    req.resume();
    req.on("end", () => {
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      res.write("data: " + JSON.stringify({ choices: [{ delta: { content: "Halo " } }] }) + "\n\n");
      // Final chunk ends at EOF with no trailing \n\n
      res.end(
        "data: " +
          JSON.stringify({
            choices: [{ delta: { content: "dunia!" } }],
            usage: { prompt_tokens: 12, completion_tokens: 4, total_tokens: 16 },
          })
      );
    });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const { port } = server.address();
  try {
    const res = await createChatCompletion({
      baseUrl: `http://127.0.0.1:${port}`,
      apiKey: "agtk_live_mock",
      model: "gemini-4-hydrogen",
      messages: [{ role: "user", content: "hi" }],
      stream: true,
    });
    assert.equal(res.message.content, "Halo dunia!");
    assert.deepEqual(res.usage, { prompt_tokens: 12, completion_tokens: 4, total_tokens: 16 });
  } finally {
    server.close();
  }
});

test("hasProjectInstructions detects AGENTS.md and CLAUDE.md directly even when gitignored", () => {
  const ws = mkdtempSync(join(tmpdir(), "acode-agentsmd-"));
  try {
    assert.equal(hasProjectInstructions(ws), false);
    writeFileTool(ws, { path: ".gitignore", content: "AGENTS.md\n" });
    writeFileTool(ws, { path: "AGENTS.md", content: "# Rules\n" });
    assert.equal(hasProjectInstructions(ws), true);
    rmSync(join(ws, "AGENTS.md"), { force: true });
    assert.equal(hasProjectInstructions(ws), false);
    writeFileTool(ws, { path: "CLAUDE.md", content: "# Claude Rules\n" });
    assert.equal(hasProjectInstructions(ws), true);
  } finally {
    rmSync(ws, { recursive: true, force: true });
  }
});

test("createChatCompletion auto-retries empty HTTP 200 SSE stream up to maxRetries without looping", async () => {
  let mode = "recover_on_second";
  let attempts = 0;
  const server = createServer((req, res) => {
    req.resume();
    req.on("end", () => {
      attempts++;
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      if (mode === "recover_on_second" && attempts === 1) {
        res.end("data: [DONE]\n\n");
        return;
      }
      if (mode === "always_empty") {
        res.end(": keepalive\n\ndata: [DONE]\n\n");
        return;
      }
      res.end("data: " + JSON.stringify({ choices: [{ delta: { content: "Berhasil pulih!" } }] }) + "\n\ndata: [DONE]\n\n");
    });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const { port } = server.address();
  try {
    // 1. Recovers automatically when attempt 1 returns empty HTTP 200 SSE
    const retries1 = [];
    const res1 = await createChatCompletion({
      baseUrl: `http://127.0.0.1:${port}`,
      apiKey: "agtk_live_mock",
      model: "gemini-4-neon-thinking",
      messages: [{ role: "user", content: "lanjut" }],
      stream: true,
      maxRetries: 2,
      retryBaseMs: 10,
      onRetry: (ev) => retries1.push(ev),
    });
    assert.equal(attempts, 2);
    assert.equal(retries1.length, 1);
    assert.equal(retries1[0].reason, "Respons stream kosong");
    assert.equal(res1.message.content, "Berhasil pulih!");

    // 2. Strictly bounded: stops after maxRetries (1 + 2 = 3 attempts), never loops
    mode = "always_empty";
    attempts = 0;
    const retries2 = [];
    const res2 = await createChatCompletion({
      baseUrl: `http://127.0.0.1:${port}`,
      apiKey: "agtk_live_mock",
      model: "gemini-4-neon-thinking",
      messages: [{ role: "user", content: "lanjut" }],
      stream: true,
      maxRetries: 2,
      retryBaseMs: 10,
      onRetry: (ev) => retries2.push(ev),
    });
    assert.equal(attempts, 3);
    assert.equal(retries2.length, 2);
    assert.equal(res2.message.content, "");
    assert.deepEqual(res2.message.tool_calls, []);
  } finally {
    server.close();
  }
});

test("detectPrematureStop flags foreign token slips, empty replies, and length truncation without false positives", () => {
  // Exact real-world incident: mid-turn Korean token slip "방금" after reasoning
  const slip = detectPrematureStop({
    content: "방금",
    reasoning: "Writing bandwidth tables into billing core",
    toolCalls: [],
    finishReason: "stop",
    step: 13,
    userPrompt: "ok gass",
  });
  assert.equal(slip.premature, true);
  assert.equal(slip.reason, "foreign_token_slip");

  // Empty response after reasoning (missed by client.js because reasoning streamed)
  const empty = detectPrematureStop({
    content: "   ",
    reasoning: "Preparing edit_file call",
    toolCalls: [],
    finishReason: "stop",
    step: 2,
    userPrompt: "ubah file",
  });
  assert.equal(empty.premature, true);
  assert.equal(empty.reason, "empty_response");

  // Truncated by finish_reason=length
  const truncated = detectPrematureStop({
    content: "Sebagian jawaban yang belum selesai",
    reasoning: "",
    toolCalls: [],
    finishReason: "length",
    step: 1,
    userPrompt: "jelaskan panjang",
  });
  assert.equal(truncated.premature, true);
  assert.equal(truncated.reason, "truncated_length");

  // No false positive: legitimate short Latin reply
  assert.equal(
    detectPrematureStop({
      content: "Oke, selesai.",
      reasoning: "Done",
      toolCalls: [],
      finishReason: "stop",
      step: 5,
      userPrompt: "ok gass",
    }).premature,
    false
  );

  // No false positive: user explicitly requested Korean translation
  assert.equal(
    detectPrematureStop({
      content: "방금",
      reasoning: "Translating to Korean",
      toolCalls: [],
      finishReason: "stop",
      step: 1,
      userPrompt: "terjemahkan kata barusan ke bahasa Korea",
    }).premature,
    false
  );

  // No false positive: user wrote in Korean
  assert.equal(
    detectPrematureStop({
      content: "방금",
      reasoning: "",
      toolCalls: [],
      finishReason: "stop",
      step: 2,
      userPrompt: "방금 뭐했어?",
    }).premature,
    false
  );

  // No false positive: tool_calls present
  assert.equal(
    detectPrematureStop({
      content: "",
      reasoning: "Calling tool",
      toolCalls: [{ id: "call_1", function: { name: "read_file", arguments: "{}" } }],
      finishReason: "tool_calls",
      step: 2,
      userPrompt: "cek file",
    }).premature,
    false
  );
});

test("runAgentTurn auto-recovers from mid-turn foreign token slip without polluting messages", async () => {
  const ws = mkdtempSync(join(tmpdir(), "acode-slip-recover-"));
  writeFileTool(ws, { path: "note.txt", content: "alpha\n" });

  let reqCount = 0;
  const server = createServer((req, res) => {
    req.resume();
    req.on("end", () => {
      reqCount++;
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      if (reqCount === 1) {
        // Step 1: read_file
        res.write(
          `data: ${JSON.stringify({
            choices: [
              {
                delta: {
                  tool_calls: [{ index: 0, id: "call_read", type: "function", function: { name: "read_file", arguments: '{"path":"note.txt"}' } }],
                },
              },
            ],
          })}\n\n`
        );
        res.end("data: [DONE]\n\n");
        return;
      }
      if (reqCount === 2) {
        // Step 2: simulates Gemini thinking + Korean token-slip "방금" early stop
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { reasoning_content: "Editing note.txt next" } }] })}\n\n`);
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: "방금" }, finish_reason: "stop" }] })}\n\n`);
        res.end("data: [DONE]\n\n");
        return;
      }
      if (reqCount === 3) {
        // Auto-recovered step: executes edit_file
        res.write(
          `data: ${JSON.stringify({
            choices: [
              {
                delta: {
                  tool_calls: [
                    {
                      index: 0,
                      id: "call_edit",
                      type: "function",
                      function: { name: "edit_file", arguments: '{"path":"note.txt","target":"alpha","replacement":"beta"}' },
                    },
                  ],
                },
              },
            ],
          })}\n\n`
        );
        res.end("data: [DONE]\n\n");
        return;
      }
      // Final summary
      res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: "Selesai ubah alpha menjadi beta." }, finish_reason: "stop" }] })}\n\n`);
      res.end("data: [DONE]\n\n");
    });
  });

  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const { port } = server.address();
  try {
    const events = [];
    const messages = [{ role: "user", content: "gass ubah alpha jadi beta di note.txt" }];
    const res = await runAgentTurn({
      workspaceRoot: ws,
      messages,
      config: {
        baseUrl: `http://127.0.0.1:${port}`,
        apiKey: "agtk_live_mock",
        model: "gemini-4-neon-thinking",
        autoApprove: true,
        maxSteps: 8,
        stream: true,
        prematureRetryDelayMs: 5,
      },
      usageTotals: { prompt: 0, completion: 0, total: 0 },
      confirmAction: async () => true,
      io: { log: () => {}, error: () => {}, write: () => {} },
      onEvent: (ev) => events.push(ev),
    });

    assert.equal(res.finished, true);
    assert.equal(reqCount, 4);
    assert.equal(readFileSync(join(ws, "note.txt"), "utf8"), "beta\n");
    assert.match(res.finalText, /beta/);
    const recoveryEvents = events.filter((e) => e.type === "premature_retry");
    assert.equal(recoveryEvents.length, 1);
    assert.equal(recoveryEvents[0].reason, "foreign_token_slip");
    // Ensure garbled "방금" was NOT saved into conversation history
    assert.equal(messages.some((m) => m.content === "방금"), false);
  } finally {
    server.close();
    rmSync(ws, { recursive: true, force: true });
  }
});

test("runAgentTurn bounds premature-stop retries strictly and never loops infinitely", async () => {
  const ws = mkdtempSync(join(tmpdir(), "acode-slip-bound-"));
  let reqCount = 0;
  const server = createServer((req, res) => {
    req.resume();
    req.on("end", () => {
      reqCount++;
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      res.write(`data: ${JSON.stringify({ choices: [{ delta: { reasoning_content: "Thinking..." } }] })}\n\n`);
      res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: "방금" }, finish_reason: "stop" }] })}\n\n`);
      res.end("data: [DONE]\n\n");
    });
  });

  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const { port } = server.address();
  try {
    const events = [];
    const res = await runAgentTurn({
      workspaceRoot: ws,
      messages: [{ role: "user", content: "ok gass" }],
      config: {
        baseUrl: `http://127.0.0.1:${port}`,
        apiKey: "agtk_live_mock",
        model: "gemini-4-neon-thinking",
        autoApprove: true,
        maxSteps: 10,
        maxPrematureRetries: 2,
        prematureRetryDelayMs: 5,
        stream: true,
      },
      usageTotals: { prompt: 0, completion: 0, total: 0 },
      confirmAction: async () => true,
      io: { log: () => {}, error: () => {}, write: () => {} },
      onEvent: (ev) => events.push(ev),
    });

    assert.equal(res.finished, true);
    assert.equal(reqCount, 3); // initial + 2 retries max
    assert.equal(events.filter((e) => e.type === "premature_retry").length, 2);
  } finally {
    server.close();
    rmSync(ws, { recursive: true, force: true });
  }
});

test("runAgentTurn supports LLM auto-compact and reactive auto-compact retry on context_length_exceeded", async () => {
  const ws = mkdtempSync(join(tmpdir(), "acode-reactive-compact-"));
  let agentAttempts = 0;
  let compactCalls = 0;

  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      const parsed = JSON.parse(body || "{}");
      // Requests without tools are LLM compaction requests
      if (!parsed.tools) {
        compactCalls++;
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            choices: [
              {
                message: {
                  role: "assistant",
                  content: "- Tujuan: Refactor modul auth\n- File Diubah: src/auth.js\n- Status: Siap lanjut",
                },
              },
            ],
            usage: { prompt_tokens: 80, completion_tokens: 30, total_tokens: 110 },
          })
        );
        return;
      }

      agentAttempts++;
      if (agentAttempts === 1) {
        // Simulate provider context_length_exceeded on first attempt
        res.writeHead(400, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            error: {
              message: "This model's maximum context length is 128000 tokens (context_length_exceeded).",
              code: "context_length_exceeded",
            },
          })
        );
        return;
      }

      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          choices: [{ message: { role: "assistant", content: "Berhasil setelah auto-compact reaktif." } }],
          usage: { prompt_tokens: 92000, completion_tokens: 20, total_tokens: 92020 },
        })
      );
    });
  });

  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const { port } = server.address();
  try {
    const events = [];
    const messages = [
      { role: "system", content: "sys" },
      { role: "user", content: "topik 1 " + "a".repeat(400) },
      { role: "assistant", content: "balasan 1 " + "b".repeat(400) },
      { role: "user", content: "topik 2 " + "c".repeat(400) },
      { role: "assistant", content: "balasan 2 " + "d".repeat(400) },
      { role: "user", content: "topik 3 " + "e".repeat(400) },
      { role: "assistant", content: "balasan 3 " + "f".repeat(400) },
      { role: "user", content: "topik 4 " + "g".repeat(400) },
      { role: "assistant", content: "balasan 4 " + "h".repeat(400) },
      { role: "user", content: "lanjutkan refactor" },
    ];
    const usageTotals = { prompt: 0, completion: 0, total: 0 };

    const res = await runAgentTurn({
      workspaceRoot: ws,
      messages,
      config: {
        baseUrl: `http://127.0.0.1:${port}`,
        apiKey: "agtk_live_mock",
        model: "gemini-4-hydrogen",
        autoApprove: true,
        maxSteps: 4,
        stream: false,
      },
      usageTotals,
      confirmAction: async () => true,
      io: { log: () => {}, error: () => {}, write: () => {} },
      onEvent: (ev) => events.push(ev),
    });

    assert.equal(res.finished, true);
    assert.equal(res.finalText, "Berhasil setelah auto-compact reaktif.");
    assert.equal(agentAttempts, 2);
    assert.equal(compactCalls, 1);
    const startIdx = events.findIndex((e) => e.type === "auto_compact_start" && e.mode === "reactive");
    const doneIdx = events.findIndex((e) => e.type === "auto_compact" && e.reactive === true);
    assert.ok(startIdx >= 0 && doneIdx > startIdx);
    const reactiveEv = events[doneIdx];
    assert.ok(reactiveEv);
    assert.equal(reactiveEv.method, "llm");
    assert.match(messages[1].content, /Refactor modul auth/);
    // Compaction token usage was accumulated
    assert.equal(usageTotals.prompt, 92080);
  } finally {
    server.close();
    rmSync(ws, { recursive: true, force: true });
  }
});

test("runAgentTurn treats maxSteps: 0 as unlimited until the model finishes", async () => {
  const { writeFileSync } = await import("node:fs");
  const ws = mkdtempSync(join(tmpdir(), "agentik-unlimited-steps-"));
  writeFileSync(join(ws, "a.txt"), "alpha\n", "utf8");
  writeFileSync(join(ws, "b.txt"), "beta\n", "utf8");

  let turn = 0;
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      turn++;
      res.writeHead(200, { "Content-Type": "application/json" });
      if (turn === 1) {
        res.end(JSON.stringify({
          choices: [{ message: { role: "assistant", content: null, tool_calls: [{ id: "c1", type: "function", function: { name: "read_file", arguments: JSON.stringify({ path: "a.txt" }) } }] }, finish_reason: "tool_calls" }],
          usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
        }));
        return;
      }
      if (turn === 2) {
        res.end(JSON.stringify({
          choices: [{ message: { role: "assistant", content: null, tool_calls: [{ id: "c2", type: "function", function: { name: "read_file", arguments: JSON.stringify({ path: "b.txt" }) } }] }, finish_reason: "tool_calls" }],
          usage: { prompt_tokens: 20, completion_tokens: 5, total_tokens: 25 },
        }));
        return;
      }
      res.end(JSON.stringify({
        choices: [{ message: { role: "assistant", content: "Selesai tanpa batas langkah." }, finish_reason: "stop" }],
        usage: { prompt_tokens: 30, completion_tokens: 10, total_tokens: 40 },
      }));
    });
  });

  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const { port } = server.address();
  try {
    const events = [];
    const res = await runAgentTurn({
      workspaceRoot: ws,
      messages: [
        { role: "system", content: "test" },
        { role: "user", content: "baca a.txt dan b.txt" },
      ],
      config: {
        baseUrl: `http://127.0.0.1:${port}`,
        apiKey: "agtk_live_mock",
        model: "gemini-4-hydrogen",
        autoApprove: true,
        maxSteps: 0,
        stream: false,
      },
      usageTotals: { prompt: 0, completion: 0, total: 0 },
      confirmAction: async () => true,
      io: { log: () => {}, error: () => {}, write: () => {} },
      onEvent: (ev) => events.push(ev),
    });

    assert.equal(res.finished, true);
    assert.equal(res.steps, 3);
    assert.equal(res.finalText, "Selesai tanpa batas langkah.");
    assert.equal(events.some((e) => e.type === "max_steps"), false);
  } finally {
    server.close();
    rmSync(ws, { recursive: true, force: true });
  }
});

test("runAgentTurn emergency mid-turn compaction respects custom autoCompactTokenLimit", async () => {
  const { writeFileSync } = await import("node:fs");
  const ws = mkdtempSync(join(tmpdir(), "agentik-emergency-cap-"));
  writeFileSync(join(ws, "note.txt"), "hello\n", "utf8");

  const runCase = async (autoCompactTokenLimit, step1PromptTokens) => {
    let turn = 0;
    const server = createServer((req, res) => {
      let body = "";
      req.on("data", (c) => (body += c));
      req.on("end", () => {
        turn++;
        res.writeHead(200, { "Content-Type": "application/json" });
        if (turn === 1) {
          res.end(JSON.stringify({
            choices: [{ message: { role: "assistant", content: null, tool_calls: [{ id: "c1", type: "function", function: { name: "read_file", arguments: JSON.stringify({ path: "note.txt" }) } }] }, finish_reason: "tool_calls" }],
            usage: { prompt_tokens: step1PromptTokens, completion_tokens: 10, total_tokens: step1PromptTokens + 10 },
          }));
          return;
        }
        res.end(JSON.stringify({
          choices: [{ message: { role: "assistant", content: "Selesai." }, finish_reason: "stop" }],
          usage: { prompt_tokens: 500, completion_tokens: 10, total_tokens: 510 },
        }));
      });
    });

    await new Promise((r) => server.listen(0, "127.0.0.1", r));
    const { port } = server.address();
    try {
      const events = [];
      const messages = [{ role: "system", content: "test" }];
      for (let i = 1; i <= 7; i++) {
        messages.push({ role: "user", content: `turn ${i}` });
        messages.push({ role: "assistant", content: `reply ${i}` });
      }
      messages.push({ role: "user", content: "baca note.txt" });

      await runAgentTurn({
        workspaceRoot: ws,
        messages,
        config: {
          baseUrl: `http://127.0.0.1:${port}`,
          apiKey: "agtk_live_mock",
          model: "gemini-4-hydrogen",
          autoApprove: true,
          autoCompactUseLlm: false,
          autoCompactTokenLimit,
          maxSteps: 4,
          stream: false,
        },
        usageTotals: { prompt: 0, completion: 0, total: 0 },
        confirmAction: async () => true,
        io: { log: () => {}, error: () => {}, write: () => {} },
        onEvent: (ev) => events.push(ev),
      });
      return events;
    } finally {
      server.close();
    }
  };

  try {
    const raisedCapEvents = await runCase(500_000, 210_000);
    assert.equal(raisedCapEvents.some((e) => e.type === "auto_compact" && e.emergency === true), false);

    const lowerCapEvents = await runCase(100_000, 110_000);
    assert.equal(lowerCapEvents.some((e) => e.type === "auto_compact" && e.emergency === true), true);
  } finally {
    rmSync(ws, { recursive: true, force: true });
  }
});

test("readGitBranchAsync and readGitChangedFilesAsync match sync git helpers and handle non-git dirs", async () => {
  const { readGitBranch, readGitBranchAsync, readGitChangedFiles, readGitChangedFilesAsync } = await import("../src/agent.js");
  const [branchAsync, changedAsync] = await Promise.all([
    readGitBranchAsync(process.cwd()),
    readGitChangedFilesAsync(process.cwd()),
  ]);
  assert.equal(branchAsync, readGitBranch(process.cwd()));
  assert.deepEqual(changedAsync, readGitChangedFiles(process.cwd()));

  const nonGitDir = mkdtempSync(join(tmpdir(), "acode-nongit-"));
  try {
    assert.equal(await readGitBranchAsync(nonGitDir), "");
    assert.deepEqual(await readGitChangedFilesAsync(nonGitDir), []);
  } finally {
    rmSync(nonGitDir, { recursive: true, force: true });
  }
});

test("runAgentTurn injects consumeSteerPrompts mid-turn after tool execution and emits user_steer", async () => {
  const ws = mkdtempSync(join(tmpdir(), "acode-steer-"));
  writeFileTool(ws, { path: "note.txt", content: "hello steer\n" });

  const seenRequests = [];
  let reqCount = 0;
  const server = createServer((req, res) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      seenRequests.push(body.messages);
      reqCount++;
      res.writeHead(200, { "Content-Type": "application/json" });
      if (reqCount === 1) {
        res.end(
          JSON.stringify({
            choices: [
              {
                message: {
                  role: "assistant",
                  content: "",
                  tool_calls: [
                    {
                      id: "tc_steer_1",
                      type: "function",
                      function: { name: "read_file", arguments: JSON.stringify({ path: "note.txt" }) },
                    },
                  ],
                },
              },
            ],
          })
        );
        return;
      }
      res.end(
        JSON.stringify({
          choices: [
            {
              message: { role: "assistant", content: "Siap, fokus ke revisi baru." },
            },
          ],
        })
      );
    });
  });

  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  try {
    const queued = ["Fokus ke file B saja"];
    const events = [];
    const messages = [
      { role: "system", content: "sys" },
      { role: "user", content: "cek note.txt" },
    ];
    const res = await runAgentTurn({
      workspaceRoot: ws,
      messages,
      config: {
        baseUrl: `http://127.0.0.1:${port}`,
        apiKey: "agtk_live_mock",
        model: "gemini-4-hydrogen",
        autoApprove: true,
        maxSteps: 4,
        stream: false,
      },
      usageTotals: { prompt: 0, completion: 0, total: 0 },
      confirmAction: async () => true,
      io: { log: () => {}, error: () => {}, write: () => {} },
      consumeSteerPrompts: () => queued.splice(0, queued.length),
      onEvent: (ev) => events.push(ev),
    });

    assert.equal(res.finished, true);
    assert.equal(queued.length, 0);
    assert.equal(seenRequests.length, 2);
    const secondReqMsgs = seenRequests[1];
    assert.equal(secondReqMsgs[secondReqMsgs.length - 1].role, "user");
    assert.equal(secondReqMsgs[secondReqMsgs.length - 1].content, "Fokus ke file B saja");
    assert.equal(secondReqMsgs[secondReqMsgs.length - 2].role, "tool");
    const steerEv = events.find((e) => e.type === "user_steer");
    assert.ok(steerEv);
    assert.equal(steerEv.text, "Fokus ke file B saja");
  } finally {
    server.close();
    rmSync(ws, { recursive: true, force: true });
  }
});




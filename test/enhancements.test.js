import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { buildSystemPrompt, isToolPreApproved, runAgentTurn, summarizeToolCall } from "../src/agent.js";
import { runPostEditHooks } from "../src/hooks.js";
import {
  collectWorkspaceFiles,
  createUndoManager,
  estimateMessagesTokens,
  getModelContextLimit,
  shouldAutoCompact,
} from "../src/session.js";
import {
  editFileTool,
  getCommandPrefix,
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
    content: JSON.stringify({ post_edit: { "*.js": "node -e \"console.log('HOOK_RAN:{file}')\"" } }),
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

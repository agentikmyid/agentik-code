import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  editFileTool,
  listDirTool,
  readFileTool,
  resolveInsideWorkspace,
  runCommandTool,
  searchFilesTool,
  writeFileTool,
} from "../src/tools.js";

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

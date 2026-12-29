import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { computeDiffStats, hasTruncatedDiff } from "../src/tui/ink/Timeline.js";
import { createUndoManager } from "../src/session.js";
import {
  deleteFileTool,
  editFileTool,
  listDirTool,
  moveFileTool,
  MUTATING_TOOLS,
  readFileTool,
  resolveInsideWorkspace,
  runCommandTool,
  sanitizeCommandOutput,
  searchFilesTool,
  stripHtmlToText,
  webFetchTool,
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
    try {
      rmSync(ws, { recursive: true, force: true, maxRetries: 10, retryDelay: 150 });
    } catch {
      // Windows may briefly hold cwd handle after taskkill
    }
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
    try {
      rmSync(ws, { recursive: true, force: true, maxRetries: 10, retryDelay: 150 });
    } catch {
      // Windows may briefly hold cwd handle after taskkill
    }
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
    try {
      rmSync(ws, { recursive: true, force: true, maxRetries: 10, retryDelay: 150 });
    } catch {
      // Windows may briefly hold cwd handle after taskkill
    }
  }
});

test("deleteFileTool and moveFileTool enforce SAFE mutating set, overwrite guard, and /undo rollback", () => {
  assert.equal(MUTATING_TOOLS.has("delete_file"), true);
  assert.equal(MUTATING_TOOLS.has("move_file"), true);
  assert.equal(MUTATING_TOOLS.has("web_fetch"), false);

  const ws = mkdtempSync(join(tmpdir(), "acode-del-move-"));
  try {
    const undo = createUndoManager(ws);
    writeFileTool(ws, { path: "a.txt", content: "isi-a" });
    writeFileTool(ws, { path: "b.txt", content: "isi-b" });

    // Overwrite guard on move_file
    assert.throws(() => moveFileTool(ws, { from: "a.txt", to: "b.txt" }), /sudah ada/);

    // Move with undo rollback
    undo.recordBeforeMove("a.txt", "nested/a-renamed.txt", "move_file");
    const movedMsg = moveFileTool(ws, { from: "a.txt", to: "nested/a-renamed.txt" });
    assert.match(movedMsg, /a\.txt -> nested\/a-renamed\.txt/);
    assert.equal(existsSync(join(ws, "a.txt")), false);
    assert.equal(readFileSync(join(ws, "nested/a-renamed.txt"), "utf8"), "isi-a");

    const undoMove = undo.undoLast();
    assert.equal(undoMove.ok, true);
    assert.equal(readFileSync(join(ws, "a.txt"), "utf8"), "isi-a");
    assert.equal(existsSync(join(ws, "nested/a-renamed.txt")), false);

    // Delete with undo rollback
    undo.recordBeforeMutate("b.txt", "delete_file");
    const delMsg = deleteFileTool(ws, { path: "b.txt" });
    assert.match(delMsg, /berhasil dihapus/);
    assert.equal(existsSync(join(ws, "b.txt")), false);

    const undoDel = undo.undoLast();
    assert.equal(undoDel.ok, true);
    assert.equal(readFileSync(join(ws, "b.txt"), "utf8"), "isi-b");
  } finally {
    try {
      rmSync(ws, { recursive: true, force: true, maxRetries: 10, retryDelay: 150 });
    } catch {
      // Windows may briefly hold cwd handle after taskkill
    }
  }
});

test("webFetchTool fetches HTML/JSON cleanly and rejects non-HTTP protocols", async () => {
  assert.equal(
    stripHtmlToText("<html><head><style>body{}</style></head><body><h1>Halo</h1><script>x()</script><p>A &amp; B</p></body></html>"),
    "Halo\n\nA & B"
  );
  await assert.rejects(() => webFetchTool({ url: "file:///etc/passwd" }), /Protokol tidak didukung/);

  const server = createServer((req, res) => {
    if (req.url === "/doc") {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end("<html><body><h1>Agentik Docs</h1><p>Zero dependencies!</p></body></html>");
      return;
    }
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ ok: true, name: "agentik" }));
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const { port } = server.address();
  try {
    const htmlOut = await webFetchTool({ url: `http://127.0.0.1:${port}/doc`, max_chars: 1000 });
    assert.match(htmlOut, /Status: 200/);
    assert.match(htmlOut, /Agentik Docs/);
    assert.match(htmlOut, /Zero dependencies!/);
    assert.doesNotMatch(htmlOut, /<h1>/);

    const jsonOut = await webFetchTool({ url: `http://127.0.0.1:${port}/api` });
    assert.match(jsonOut, /"name": "agentik"/);
  } finally {
    server.close();
  }
});

test("sanitizeCommandOutput strips ANSI escapes and collapses carriage-return progress frames", () => {
  const raw = "\x1b[32mDownloading\x1b[0m\r\n  0 0 0\r  50 240M\r  100 480M\r\nDone!\x07";
  assert.equal(sanitizeCommandOutput(raw), "Downloading\n  100 480M\nDone!");
});

test("stripHtmlToText strips unclosed script/style, svg, comments, and decodes entities", () => {
  const html = "<!-- secret --><svg><path d='M0 0'/></svg><p>Hello &mdash; &#x27;world&#39;&nbsp;!</p><script>self.__next_f.push([1, 'truncated";
  assert.equal(stripHtmlToText(html), "Hello — 'world' !");
});

test("editFileTool supports atomic multi-edit edits[] with CRLF preservation and rollback on failure", () => {
  const ws = mkdtempSync(join(tmpdir(), "acode-multiedit-"));
  try {
    const initial = "const a = 1;\r\nconst b = 2;\r\nconst tag = 'old';\r\nconst tag2 = 'old';\r\n";
    writeFileTool(ws, { path: "app.js", content: initial });

    // Multi-edit with CRLF + replace_all inside edits[]
    const msg = editFileTool(ws, {
      path: "app.js",
      edits: [
        { target: "const a = 1;", replacement: "const a = 10;" },
        { target: "const b = 2;\nconst tag = 'old';", replacement: "const b = 20;\nconst tag = 'old';" },
        { target: "'old'", replacement: "'new'", replace_all: true },
      ],
    });
    assert.match(msg, /3 edit, 4 penggantian/);
    const after = readFileSync(join(ws, "app.js"), "utf8");
    assert.equal(after, "const a = 10;\r\nconst b = 20;\r\nconst tag = 'new';\r\nconst tag2 = 'new';\r\n");

    // Atomic rollback: if edit #2 fails, edit #1 must NOT be written to disk
    assert.throws(
      () =>
        editFileTool(ws, {
          path: "app.js",
          edits: [
            { target: "const a = 10;", replacement: "const a = 999;" },
            { target: "DOES_NOT_EXIST", replacement: "x" },
          ],
        }),
      /Edit #2: Target teks tidak ditemukan/
    );
    assert.equal(readFileSync(join(ws, "app.js"), "utf8"), after);

    // Timeline diff helpers handle multi-edit args cleanly
    const entry = {
      name: "edit_file",
      args: {
        path: "app.js",
        edits: [
          { target: "a\nb\nc", replacement: "a1\nb1\nc1\nd1" },
          { target: "x\ny", replacement: "x1\ny1" },
        ],
      },
    };
    const stats = computeDiffStats(entry);
    assert.equal(stats.removed, 5);
    assert.equal(stats.added, 6);
    assert.equal(stats.badge, "[+6 -5]");
    assert.equal(hasTruncatedDiff(entry, false), true);
  } finally {
    try {
      rmSync(ws, { recursive: true, force: true, maxRetries: 10, retryDelay: 150 });
    } catch {
      // Windows may briefly hold cwd handle after taskkill
    }
  }
});

test("resolveInsideWorkspace allows filenames starting with '..' while still blocking traversal", () => {
  const ws = mkdtempSync(join(tmpdir(), "acode-dotdot-"));
  try {
    writeFileTool(ws, { path: "..env", content: "SECRET=1\n" });
    writeFileTool(ws, { path: "..config.json", content: "{}\n" });
    assert.equal(readFileSync(resolveInsideWorkspace(ws, "..env"), "utf8"), "SECRET=1\n");
    assert.equal(readFileSync(resolveInsideWorkspace(ws, "..config.json"), "utf8"), "{}\n");
    assert.throws(() => resolveInsideWorkspace(ws, ".."), /di luar workspace/i);
    assert.throws(() => resolveInsideWorkspace(ws, "../escape.txt"), /di luar workspace/i);
  } finally {
    try {
      rmSync(ws, { recursive: true, force: true, maxRetries: 10, retryDelay: 150 });
    } catch {
      // Windows may briefly hold cwd handle after taskkill
    }
  }
});

test("moveFileTool handles case-only rename safely without overwrite error or file loss", () => {
  const ws = mkdtempSync(join(tmpdir(), "acode-case-move-"));
  try {
    writeFileTool(ws, { path: "Foo.js", content: "export const n = 42;\n" });
    const msg = moveFileTool(ws, { from: "Foo.js", to: "foo.js" });
    assert.match(msg, /berhasil dipindahkan/i);
    assert.equal(readFileSync(join(ws, "foo.js"), "utf8"), "export const n = 42;\n");
    const entries = readdirSync(ws);
    assert.ok(entries.includes("foo.js"), `Expected foo.js in ${JSON.stringify(entries)}`);
  } finally {
    try {
      rmSync(ws, { recursive: true, force: true, maxRetries: 10, retryDelay: 150 });
    } catch {
      // Windows may briefly hold cwd handle after taskkill
    }
  }
});

test("readFileTool handles directory target and out-of-range/inverted line bounds cleanly", () => {
  const ws = mkdtempSync(join(tmpdir(), "acode-read-edge-"));
  try {
    mkdirSync(join(ws, "folder"), { recursive: true });
    writeFileTool(ws, { path: "short.txt", content: "line1\nline2\nline3" });

    assert.throws(() => readFileTool(ws, { path: "folder" }), /direktori, bukan file/i);

    const pastEof = readFileTool(ws, { path: "short.txt", start_line: 99, end_line: 120 });
    assert.match(pastEof, /melebihi total 3 baris/i);

    const inverted = readFileTool(ws, { path: "short.txt", start_line: 3, end_line: 1 });
    assert.match(inverted, /baris 3-3 dari 3/);
    assert.match(inverted, /3: line3/);
  } finally {
    try {
      rmSync(ws, { recursive: true, force: true, maxRetries: 10, retryDelay: 150 });
    } catch {
      // Windows may briefly hold cwd handle after taskkill
    }
  }
});

test("webFetchTool caps streamed response bytes without buffering huge bodies into RAM", async () => {
  const chunk = "X".repeat(32 * 1024);
  let chunksSent = 0;
  let timer = null;
  const server = createServer((req, res) => {
    res.writeHead(200, { "Content-Type": "text/plain; charset=utf-8" });
    let closed = false;
    res.on("close", () => {
      closed = true;
      if (timer) clearTimeout(timer);
    });
    const pump = () => {
      if (closed || chunksSent >= 50) {
        if (!res.writableEnded) res.end();
        return;
      }
      chunksSent++;
      res.write(chunk);
      timer = setTimeout(pump, 10);
    };
    pump();
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const { port } = server.address();
  try {
    const out = await webFetchTool({ url: `http://127.0.0.1:${port}/huge`, max_chars: 1000 });
    assert.match(out, /Status: 200/);
    assert.match(out, /batas stream 64 KB/i);
    assert.ok(out.length < 2500, `Output too large: ${out.length}`);
    // Must stop well before all 50 chunks (~1.6 MB) are sent
    assert.ok(chunksSent < 20, `Expected early stream cancel, got ${chunksSent} chunks`);
  } finally {
    if (timer) clearTimeout(timer);
    server.closeAllConnections?.();
    server.close();
  }
});

test("editFileTool preserves CRLF when single-line target is replaced with multi-line LF text", () => {
  const ws = mkdtempSync(join(tmpdir(), "acode-crlf-"));
  try {
    writeFileTool(ws, { path: "win.js", content: "const a = 1;\r\nconst b = 2;\r\n" });
    editFileTool(ws, {
      path: "win.js",
      target: "const a = 1;",
      replacement: "const a = 10;\nconst a2 = 11;",
    });
    const afterSingle = readFileSync(join(ws, "win.js"), "utf8");
    assert.equal(afterSingle, "const a = 10;\r\nconst a2 = 11;\r\nconst b = 2;\r\n");

    writeFileTool(ws, { path: "win-all.js", content: "TAG\r\nTAG\r\n" });
    editFileTool(ws, {
      path: "win-all.js",
      target: "TAG",
      replacement: "X\nY",
      replace_all: true,
    });
    const afterAll = readFileSync(join(ws, "win-all.js"), "utf8");
    assert.equal(afterAll, "X\r\nY\r\nX\r\nY\r\n");
  } finally {
    rmSync(ws, { recursive: true, force: true });
  }
});




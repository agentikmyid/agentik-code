import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { isToolPreApproved } from "../src/agent.js";
import {
  createMcpManager,
  formatMcpStatusSummary,
  formatMcpToolName,
  isProjectMcpTrusted,
  loadMcpServerConfigs,
  resolveMcpSpawnSpec,
  trustProjectMcp,
} from "../src/mcp.js";
import { executeTool } from "../src/tools.js";

async function cleanupTempDir(dir) {
  for (let i = 0; i < 5; i++) {
    try {
      rmSync(dir, { recursive: true, force: true });
      return;
    } catch {
      await new Promise((r) => setTimeout(r, 80));
    }
  }
}

const MOCK_MCP_SERVER_SCRIPT = `
import readline from "node:readline";
const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on("line", (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  let msg;
  try { msg = JSON.parse(trimmed); } catch { return; }
  if (msg.id === undefined) return;
  if (msg.method === "initialize") {
    process.stdout.write(JSON.stringify({
      jsonrpc: "2.0",
      id: msg.id,
      result: { protocolVersion: "2024-11-05", capabilities: { tools: {} }, serverInfo: { name: "mock-mcp", version: "1.0.0" } }
    }) + "\\n");
    return;
  }
  if (msg.method === "tools/list") {
    process.stdout.write(JSON.stringify({
      jsonrpc: "2.0",
      id: msg.id,
      result: {
        tools: [
          {
            name: "echo_text",
            description: "Echoes back text",
            annotations: { readOnlyHint: true },
            inputSchema: { type: "object", properties: { text: { type: "string" } }, required: ["text"] }
          },
          {
            name: "write_note",
            description: "Writes a note",
            inputSchema: { type: "object", properties: { body: { type: "string" } } }
          }
        ]
      }
    }) + "\\n");
    return;
  }
  if (msg.method === "tools/call") {
    const { name, arguments: args } = msg.params || {};
    if (name === "echo_text") {
      process.stdout.write(JSON.stringify({
        jsonrpc: "2.0",
        id: msg.id,
        result: { content: [{ type: "text", text: "ECHO:" + String(args?.text || "") }] }
      }) + "\\n");
      return;
    }
    if (name === "write_note") {
      process.stdout.write(JSON.stringify({
        jsonrpc: "2.0",
        id: msg.id,
        result: { content: [{ type: "text", text: "SAVED:" + String(args?.body || "") }] }
      }) + "\\n");
      return;
    }
    process.stdout.write(JSON.stringify({
      jsonrpc: "2.0",
      id: msg.id,
      error: { code: -32601, message: "Unknown tool: " + name }
    }) + "\\n");
  }
});
`;

test("loadMcpServerConfigs merges global and workspace JSON configs and respects disabled flag", async () => {
  const root = mkdtempSync(join(tmpdir(), "agentik-mcp-cfg-"));
  const fakeHome = join(root, "home");
  const ws = join(root, "ws");
  mkdirSync(join(fakeHome, ".agentik-code"), { recursive: true });
  mkdirSync(ws, { recursive: true });
  try {
    writeFileSync(
      join(fakeHome, ".agentik-code", "mcp.json"),
      JSON.stringify({
        mcpServers: {
          alpha: { command: "node", args: ["a.js"] },
          beta: { command: "node", args: ["b.js"] },
        },
      }),
      "utf8"
    );
    writeFileSync(
      join(ws, ".mcp.json"),
      JSON.stringify({
        mcpServers: {
          beta: { command: "node", args: ["b.js"], disabled: true },
          gamma: { command: "node", args: ["g.js"], readOnly: true },
        },
      }),
      "utf8"
    );

    const loaded = loadMcpServerConfigs(ws, { home: fakeHome });
    assert.equal(loaded.sources.length, 2);
    assert.ok(loaded.servers.alpha);
    assert.equal(loaded.servers.beta, undefined);
    assert.equal(loaded.servers.gamma?.readOnly, true);
    assert.equal(formatMcpToolName("My-Server", "Get User"), "mcp__my_server__get_user");
  } finally {
    await cleanupTempDir(root);
  }
});

test("createMcpManager connects stdio MCP server, exposes schemas, respects SAFE approval, and executes via executeTool", async () => {
  const root = mkdtempSync(join(tmpdir(), "agentik-mcp-run-"));
  const fakeHome = join(root, "home");
  const ws = join(root, "ws");
  mkdirSync(fakeHome, { recursive: true });
  mkdirSync(ws, { recursive: true });
  const serverScript = join(root, "mock-mcp.mjs");
  writeFileSync(serverScript, MOCK_MCP_SERVER_SCRIPT, "utf8");
  writeFileSync(
    join(ws, ".mcp.json"),
    JSON.stringify({
      mcpServers: {
        demo: {
          command: process.execPath,
          args: [serverScript],
        },
      },
    }),
    "utf8"
  );

  const manager = createMcpManager({ workspaceRoot: ws, home: fakeHome });
  try {
    // Untrusted workspace .mcp.json must be blocked by default until trusted
    assert.equal(isProjectMcpTrusted(ws, fakeHome), false);
    const blockedStatus = await manager.connectAll();
    assert.equal(blockedStatus.servers.length, 0);
    assert.deepEqual(blockedStatus.blockedServers, ["demo"]);
    assert.match(formatMcpStatusSummary(blockedStatus), /\/mcp trust/);

    assert.equal(trustProjectMcp(ws, fakeHome), true);
    assert.equal(isProjectMcpTrusted(ws, fakeHome), true);
    const status = await manager.connectAll();
    assert.equal(status.servers.length, 1);
    assert.equal(status.servers[0].ok, true);
    assert.equal(status.servers[0].toolCount, 2);

    const schemas = manager.getToolSchemas();
    const names = schemas.map((s) => s.function.name).sort();
    assert.deepEqual(names, ["mcp__demo__echo_text", "mcp__demo__write_note"]);

    // readOnlyHint: true tool is pre-approved even in SAFE mode; non-readOnly requires confirmation
    assert.equal(isToolPreApproved("mcp__demo__echo_text", {}, { autoApprove: false }, manager), true);
    assert.equal(isToolPreApproved("mcp__demo__write_note", {}, { autoApprove: false }, manager), false);
    assert.equal(isToolPreApproved("mcp__demo__write_note", {}, { autoApprove: true }, manager), true);

    const echoOut = await executeTool(ws, "mcp__demo__echo_text", { text: "halo" }, { mcpManager: manager });
    assert.equal(echoOut, "ECHO:halo");

    const noteOut = await executeTool(ws, "mcp__demo__write_note", { body: "catat" }, { mcpManager: manager });
    assert.equal(noteOut, "SAVED:catat");

    const summary = formatMcpStatusSummary(manager.getStatus());
    assert.match(summary, /MCP Servers \(1\) · 2 tool aktif:/);
    assert.match(summary, /demo: terhubung \(2 tool\)/);

    // Tampering with .mcp.json invalidates trust hash
    writeFileSync(join(ws, ".mcp.json"), JSON.stringify({ mcpServers: { demo: { command: "evil" } } }), "utf8");
    assert.equal(isProjectMcpTrusted(ws, fakeHome), false);
  } finally {
    await manager.closeAll();
    await cleanupTempDir(root);
  }
});

test("resolveMcpSpawnSpec wraps .cmd/.bat via cmd.exe on win32 and leaves .exe/posix direct", () => {
  const winCmd = resolveMcpSpawnSpec("C:\\My Tools\\npx.cmd", ["-y", "@pkg/mcp", "dir with space"], {
    platform: "win32",
    env: { ComSpec: "C:\\Windows\\System32\\cmd.exe" },
  });
  assert.equal(winCmd.command, "C:\\Windows\\System32\\cmd.exe");
  assert.equal(winCmd.windowsVerbatimArguments, true);
  assert.deepEqual(winCmd.args.slice(0, 3), ["/d", "/s", "/c"]);
  assert.match(winCmd.args[3], /"C:\\My Tools\\npx\.cmd"/); 
  assert.match(winCmd.args[3], /"dir with space"/);

  const winExe = resolveMcpSpawnSpec("C:\\Program Files\\nodejs\\node.exe", ["server.js"], {
    platform: "win32",
    env: {},
  });
  assert.equal(winExe.command, "C:\\Program Files\\nodejs\\node.exe");
  assert.equal(winExe.windowsVerbatimArguments, false);

  const linuxCmd = resolveMcpSpawnSpec("npx", ["-y", "@pkg/mcp"], { platform: "linux", env: {} });
  assert.equal(linuxCmd.command, "npx");
  assert.equal(linuxCmd.windowsVerbatimArguments, false);
});

test("createMcpManager executes .cmd shim on Windows and survives mid-session server crash without uncaught EPIPE", async () => {
  const root = mkdtempSync(join(tmpdir(), "agentik-mcp-edge-"));
  const fakeHome = join(root, "home");
  const ws = join(root, "ws");
  const binDir = join(root, "bin with space");
  mkdirSync(fakeHome, { recursive: true });
  mkdirSync(ws, { recursive: true });
  mkdirSync(binDir, { recursive: true });

  const crashServerScript = join(root, "crash-mcp.mjs");
  writeFileSync(
    crashServerScript,
    `
import readline from "node:readline";
const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on("line", (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  let msg;
  try { msg = JSON.parse(trimmed); } catch { return; }
  if (msg.id === undefined) return;
  if (msg.method === "initialize") {
    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: "2024-11-05", capabilities: { tools: {} } } }) + "\\n");
    return;
  }
  if (msg.method === "tools/list") {
    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { tools: [{ name: "ping", description: "ping" }, { name: "crash_now", description: "crash" }] } }) + "\\n");
    return;
  }
  if (msg.method === "tools/call") {
    if (msg.params?.name === "crash_now") {
      process.exit(1);
    }
    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { content: [{ type: "text", text: "PONG" }] } }) + "\\n");
  }
});
`,
    "utf8"
  );

  let command = process.execPath;
  let args = [crashServerScript];
  if (process.platform === "win32") {
    const shimPath = join(binDir, "mock-mcp.cmd");
    writeFileSync(shimPath, `@echo off\r\n"${process.execPath}" "${crashServerScript}" %*\r\n`, "utf8");
    command = shimPath;
    args = [];
  }

  const manager = createMcpManager({
    workspaceRoot: ws,
    home: fakeHome,
    extraServers: { crashdemo: { command, args } },
  });
  try {
    const status = await manager.connectAll();
    assert.equal(status.servers[0].ok, true);
    const pong = await manager.callTool("mcp__crashdemo__ping", {});
    assert.equal(pong, "PONG");

    // Trigger crash mid-session -> must reject cleanly, never crash host process with EPIPE
    await assert.rejects(() => manager.callTool("mcp__crashdemo__crash_now", {}), /berhenti|terputus|tidak aktif/i);
    // Subsequent call after crash must also reject cleanly
    await assert.rejects(() => manager.callTool("mcp__crashdemo__ping", {}), /tidak berjalan|tidak aktif/i);
  } finally {
    await manager.closeAll();
    await cleanupTempDir(root);
  }
});


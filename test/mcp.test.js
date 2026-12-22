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
  loadMcpServerConfigs,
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
  } finally {
    await manager.closeAll();
    await cleanupTempDir(root);
  }
});

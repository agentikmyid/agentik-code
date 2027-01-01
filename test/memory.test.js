import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { buildSystemPrompt } from "../src/agent.js";
import { resolveRuntimeConfig, saveConfig } from "../src/config.js";
import {
  addMemoryEntry,
  clearMemoryScope,
  detectSensitiveMemoryContent,
  formatMemoryForSystemPrompt,
  formatMemorySummary,
  loadMemoryEntries,
  MAX_MEMORY_ENTRIES_PER_SCOPE,
  removeMemoryEntry,
} from "../src/memory.js";
import { executeTool } from "../src/tools.js";

test("memory CRUD supports project/global scopes, deduplication, removal, and workspace isolation", () => {
  const home = mkdtempSync(join(tmpdir(), "agentik-mem-home-"));
  const wsA = mkdtempSync(join(tmpdir(), "agentik-mem-wsa-"));
  const wsB = mkdtempSync(join(tmpdir(), "agentik-mem-wsb-"));
  try {
    const r1 = addMemoryEntry({
      text: "Selalu jalankan npm test sebelum commit",
      scope: "project",
      category: "workflow",
      workspaceRoot: wsA,
      home,
    });
    assert.equal(r1.ok, true);
    assert.equal(r1.added, true);
    assert.equal(r1.totalCount, 1);

    // Duplicate entry updates in place rather than duplicating
    const r1Dup = addMemoryEntry({
      text: "  selalu jalankan npm test sebelum commit  ",
      scope: "project",
      category: "decision",
      workspaceRoot: wsA,
      home,
    });
    assert.equal(r1Dup.ok, true);
    assert.equal(r1Dup.updated, true);
    assert.equal(r1Dup.totalCount, 1);
    assert.equal(loadMemoryEntries("project", wsA, home)[0].category, "decision");

    // Global preference is shared across workspaces, while project memory stays isolated
    const g1 = addMemoryEntry({
      text: "Jangan rilis atau tag sebelum diminta user",
      scope: "global",
      category: "preference",
      workspaceRoot: wsA,
      home,
    });
    assert.equal(g1.ok, true);

    assert.equal(loadMemoryEntries("project", wsB, home).length, 0);
    assert.equal(loadMemoryEntries("global", wsB, home).length, 1);

    // Remove by query and by index
    addMemoryEntry({ text: "Gunakan pure Node ESM tanpa bundler", scope: "project", workspaceRoot: wsA, home });
    const delQ = removeMemoryEntry({ scope: "project", query: "bundler", workspaceRoot: wsA, home });
    assert.equal(delQ.ok, true);
    assert.match(delQ.removed.text, /bundler/);
    assert.equal(delQ.remainingCount, 1);

    const delIdx = removeMemoryEntry({ scope: "project", index: 1, workspaceRoot: wsA, home });
    assert.equal(delIdx.ok, true);
    assert.equal(delIdx.remainingCount, 0);

    const cleared = clearMemoryScope({ scope: "all", workspaceRoot: wsA, home });
    assert.equal(cleared.ok, true);
    assert.equal(cleared.clearedCount, 1);
    assert.equal(loadMemoryEntries("global", wsA, home).length, 0);
  } finally {
    rmSync(home, { recursive: true, force: true });
    rmSync(wsA, { recursive: true, force: true });
    rmSync(wsB, { recursive: true, force: true });
  }
});

test("memory secret guard blocks API keys, tokens, passwords, and private keys", () => {
  const home = mkdtempSync(join(tmpdir(), "agentik-mem-sec-"));
  const ws = mkdtempSync(join(tmpdir(), "agentik-mem-secws-"));
  try {
    const samples = [
      "Pakai API key agtk_live_1234567890abcdef untuk staging",
      "OpenAI key sk-proj-1234567890abcdefghij",
      "Header Authorization: Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9",
      "DB_PASSWORD=supersecretpassword123",
      "-----BEGIN RSA PRIVATE KEY-----",
      "Database postgres://admin:secret123@db.internal:5432/app",
    ];
    for (const text of samples) {
      assert.equal(detectSensitiveMemoryContent(text).sensitive, true, `Should detect secret in: ${text}`);
      const res = addMemoryEntry({ text, scope: "project", workspaceRoot: ws, home });
      assert.equal(res.ok, false);
      assert.equal(res.blockedSecret, true);
    }
    assert.equal(loadMemoryEntries("project", ws, home).length, 0);
  } finally {
    rmSync(home, { recursive: true, force: true });
    rmSync(ws, { recursive: true, force: true });
  }
});

test("memory enforces entry cap, injects into buildSystemPrompt, and triggers onMemoryUpdated via tools", async () => {
  const home = mkdtempSync(join(tmpdir(), "agentik-mem-tool-"));
  const ws = mkdtempSync(join(tmpdir(), "agentik-mem-toolws-"));
  try {
    for (let i = 1; i <= MAX_MEMORY_ENTRIES_PER_SCOPE + 5; i++) {
      addMemoryEntry({ text: `Catatan arsitektur nomor ${i}`, scope: "project", workspaceRoot: ws, home });
    }
    const entries = loadMemoryEntries("project", ws, home);
    assert.equal(entries.length, MAX_MEMORY_ENTRIES_PER_SCOPE);
    assert.match(entries[entries.length - 1].text, new RegExp(`nomor ${MAX_MEMORY_ENTRIES_PER_SCOPE + 5}$`));

    const events = [];
    const saveOut = await executeTool(
      ws,
      "save_memory",
      { content: "Preferensi toast notif saat memori tersimpan", scope: "global", category: "preference" },
      { memoryHome: home, onMemoryUpdated: (ev) => events.push(ev) }
    );
    assert.match(saveOut, /Memori global disimpan/);
    assert.equal(events.length, 1);
    assert.equal(events[0].action, "save");
    assert.equal(events[0].scope, "global");

    const sysOn = buildSystemPrompt(ws, { autoMemory: true, memoryHome: home });
    assert.match(sysOn, /PERSISTENT MEMORY/);
    assert.match(sysOn, /Preferensi toast notif saat memori tersimpan/);
    assert.match(sysOn, /save_memory/);

    const sysOff = buildSystemPrompt(ws, { autoMemory: false, memoryHome: home });
    assert.doesNotMatch(sysOff, /PERSISTENT MEMORY/);
    assert.doesNotMatch(sysOff, /Preferensi toast notif saat memori tersimpan/);
    assert.equal(formatMemoryForSystemPrompt(ws, { home, enabled: false }), "");

    const delOut = await executeTool(
      ws,
      "delete_memory",
      { query: "toast notif", scope: "global" },
      { memoryHome: home, onMemoryUpdated: (ev) => events.push(ev) }
    );
    assert.match(delOut, /Memori global dihapus/);
    assert.equal(events.length, 2);
    assert.equal(events[1].action, "delete");

    const summary = formatMemorySummary(ws, { home, enabled: true });
    assert.match(summary, /Memori Persisten: ON \(otomatis \+ notif\)/);
  } finally {
    rmSync(home, { recursive: true, force: true });
    rmSync(ws, { recursive: true, force: true });
  }
});

test("resolveRuntimeConfig defaults autoMemory to true and respects saved/env/flag overrides", () => {
  const home = mkdtempSync(join(tmpdir(), "agentik-mem-cfg-"));
  try {
    assert.equal(resolveRuntimeConfig({}, {}, home).autoMemory, true);
    assert.equal(resolveRuntimeConfig({ "no-memory": true }, {}, home).autoMemory, false);
    assert.equal(resolveRuntimeConfig({}, { AGENTIK_AUTO_MEMORY: "0" }, home).autoMemory, false);
    saveConfig({ autoMemory: false }, home);
    assert.equal(resolveRuntimeConfig({}, {}, home).autoMemory, false);
    assert.equal(resolveRuntimeConfig({}, { AGENTIK_AUTO_MEMORY: "1" }, home).autoMemory, true);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

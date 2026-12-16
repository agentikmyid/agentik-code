import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { renderTuiFrame, resolveSlashEnter } from "../src/tui/app.js";
import { stripAnsi } from "../src/tui/text.js";
import {
  checkForUpdates,
  compareSemver,
  formatUpdateNotice,
  isNewerVersion,
  UPDATE_COMMAND,
} from "../src/update.js";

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

import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { parseCliArgs, relaunchProcess, releaseStdinForChild } from "../src/cli.js";
import { resolveRuntimeConfig, saveConfig } from "../src/config.js";
import { renderTuiFrame } from "../src/tui/app.js";
import { getSlashSuggestions, SLASH_COMMANDS } from "../src/tui/constants.js";
import { stripAnsi } from "../src/tui/text.js";
import {
  buildNpmInstallSpawnSpec,
  buildUpdateProgressBar,
  checkForUpdates,
  compareSemver,
  formatBytes,
  formatUpdateDetails,
  formatUpdateNotice,
  installLatestUpdate,
  installLatestUpdateAsync,
  installLatestUpdateWithProgress,
  isNewerVersion,
  maybeAutoUpdateOnStartup,
  parseUpdateDownloadItem,
  parseUpdateLogLine,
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

    // /update is removed from TUI slash commands, while header badge & toast remain active
    assert.equal(SLASH_COMMANDS.some((c) => c.cmd === "/update"), false);
    assert.equal(getSlashSuggestions("/up").length, 0);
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

test("startup auto-update respects config/flags, skips dev checkouts & loops, and relaunches on success", async () => {
  const fakeHome = mkdtempSync(join(tmpdir(), "agentik-autoupdate-"));
  try {
    // Default is enabled
    assert.equal(resolveRuntimeConfig({}, {}, fakeHome).autoUpdate, true);
    // Env opt-out
    assert.equal(resolveRuntimeConfig({}, { AGENTIK_AUTO_UPDATE: "0" }, fakeHome).autoUpdate, false);
    // Saved config opt-out + CLI flag override
    saveConfig({ autoUpdate: false }, fakeHome);
    assert.equal(resolveRuntimeConfig({}, {}, fakeHome).autoUpdate, false);
    const parsedOn = parseCliArgs(["--auto-update", "update"]);
    assert.equal(parsedOn.flags["auto-update"], true);
    assert.equal(parsedOn.command, "update");
    assert.equal(resolveRuntimeConfig(parsedOn.flags, {}, fakeHome).autoUpdate, true);
    const parsedOff = parseCliArgs(["--no-auto-update"]);
    assert.equal(resolveRuntimeConfig(parsedOff.flags, {}, fakeHome).autoUpdate, false);

    const mockInfo = { currentVersion: "2.0.0", latestVersion: "2.1.0", command: UPDATE_COMMAND };
    const logs = [];
    const errors = [];
    const io = { log: (m) => logs.push(m), error: (m) => errors.push(m) };

    // Skips when disabled, non-TTY, already-updated, or local dev checkout
    const rDisabled = await maybeAutoUpdateOnStartup({ autoUpdate: false, isTTY: true, isDevCheckout: false, io });
    assert.equal(rDisabled.reason, "disabled");
    const rNonTty = await maybeAutoUpdateOnStartup({ autoUpdate: true, isTTY: false, isDevCheckout: false, io });
    assert.equal(rNonTty.reason, "non-tty");
    const rLoop = await maybeAutoUpdateOnStartup({
      autoUpdate: true,
      isTTY: true,
      isDevCheckout: false,
      env: { AGENTIK_SKIP_STARTUP_UPDATE: "1" },
      io,
    });
    assert.equal(rLoop.reason, "already-updated");
    const rDev = await maybeAutoUpdateOnStartup({ autoUpdate: true, isTTY: true, isDevCheckout: true, io });
    assert.equal(rDev.reason, "local-dev-checkout");

    // Auto-installs and relaunches when newer version exists
    let installed = 0;
    let relaunched = 0;
    const rOk = await maybeAutoUpdateOnStartup({
      autoUpdate: true,
      isTTY: true,
      isDevCheckout: false,
      env: {},
      io,
      checkForUpdatesImpl: async () => mockInfo,
      installLatestUpdateImpl: () => {
        installed++;
        return { ok: true, status: 0, command: UPDATE_COMMAND, error: "" };
      },
      relaunchImpl: () => {
        relaunched++;
        return 0;
      },
    });
    assert.equal(rOk.status, "updated-relaunch");
    assert.equal(installed, 1);
    assert.equal(relaunched, 1);

    // Continues gracefully when install fails
    const rFail = await maybeAutoUpdateOnStartup({
      autoUpdate: true,
      isTTY: true,
      isDevCheckout: false,
      env: {},
      io,
      checkForUpdatesImpl: async () => mockInfo,
      installLatestUpdateImpl: () => ({ ok: false, status: 1, command: UPDATE_COMMAND, error: "EACCES" }),
    });
    assert.equal(rFail.status, "failed");
    assert.match(errors.join("\n"), /Auto-update gagal/);
  } finally {
    rmSync(fakeHome, { recursive: true, force: true });
  }
});

test("transparent download details, metadata caching, and verbose HTTP npm logging", async () => {
  assert.equal(formatBytes(0), "");
  assert.equal(formatBytes(512), "512 B");
  assert.equal(formatBytes(2048), "2.0 KB");
  assert.equal(formatBytes(1572864), "1.50 MB");

  const fakeHome = mkdtempSync(join(tmpdir(), "agentik-update-details-"));
  try {
    const mockFetch = async () => ({
      ok: true,
      json: async () => ({
        version: "2.0.2",
        dist: {
          tarball: "https://registry.npmjs.org/agentikcode/-/agentikcode-2.0.2.tgz",
          unpackedSize: 184320,
          fileCount: 24,
          shasum: "abc123def456",
        },
        dependencies: {
          ink: "^8.0.0",
          react: "^19.0.0",
        },
      }),
    });

    const info = await checkForUpdates({
      currentVersion: "2.0.1",
      home: fakeHome,
      now: 1000,
      fetchImpl: mockFetch,
      env: {},
    });
    assert.equal(info?.tarball, "https://registry.npmjs.org/agentikcode/-/agentikcode-2.0.2.tgz");
    assert.equal(info?.unpackedSize, 184320);
    assert.equal(info?.fileCount, 24);
    assert.equal(info?.shasum, "abc123def456");
    assert.deepEqual(info?.dependencies, ["ink", "react"]);

    const details = formatUpdateDetails(info);
    assert.match(details, /v2\.0\.1 → v2\.0\.2/);
    assert.match(details, /agentikcode-2\.0\.2\.tgz/);
    assert.match(details, /180\.0 KB \(unpacked\) · 24 file/);
    assert.match(details, /ink, react/);
    assert.match(details, /abc123def456/);

    // Cached read preserves metadata
    const cached = await checkForUpdates({
      currentVersion: "2.0.1",
      home: fakeHome,
      now: 2000,
      fetchImpl: mockFetch,
      env: {},
    });
    assert.equal(cached?.fromCache, true);
    assert.equal(cached?.tarball, info?.tarball);
    assert.equal(cached?.unpackedSize, 184320);
    assert.equal(cached?.fileCount, 24);

    // installLatestUpdate passes --loglevel=http by default and omits when verbose: false
    let capturedArgs = [];
    const resVerbose = installLatestUpdate({
      platform: "linux",
      spawnImpl: (_cmd, args) => {
        capturedArgs = args;
        return { status: 0 };
      },
    });
    assert.equal(resVerbose.ok, true);
    assert.ok(capturedArgs.includes("--loglevel=http"));
    assert.ok(capturedArgs.includes("--no-audit"));
    assert.ok(capturedArgs.includes("--no-fund"));

    installLatestUpdate({
      platform: "linux",
      verbose: false,
      spawnImpl: (_cmd, args) => {
        capturedArgs = args;
        return { status: 0 };
      },
    });
    assert.ok(!capturedArgs.includes("--loglevel=http"));
  } finally {
    rmSync(fakeHome, { recursive: true, force: true });
  }
});

test("maybeAutoUpdateOnStartup supports confirmUpdateImpl prompt and installLatestUpdateAsync", async () => {
  const logs = [];
  const io = { log: (m) => logs.push(m), error: (m) => logs.push(m) };
  const mockUpdateInfo = {
    currentVersion: "2.2.3",
    latestVersion: "2.2.4",
    command: UPDATE_COMMAND,
  };

  // Declined prompt skips installation
  let installCalls = 0;
  const declined = await maybeAutoUpdateOnStartup({
    autoUpdate: true,
    isTTY: true,
    isDevCheckout: false,
    env: {},
    io,
    checkForUpdatesImpl: async () => mockUpdateInfo,
    confirmUpdateImpl: async () => false,
    installLatestUpdateImpl: () => {
      installCalls++;
      return { ok: true, status: 0 };
    },
  });
  assert.equal(declined.status, "declined");
  assert.equal(installCalls, 0);

  // Approved prompt runs installation and relaunch
  let relaunched = false;
  const approved = await maybeAutoUpdateOnStartup({
    autoUpdate: true,
    isTTY: true,
    isDevCheckout: false,
    env: {},
    io,
    checkForUpdatesImpl: async () => mockUpdateInfo,
    confirmUpdateImpl: async () => true,
    installLatestUpdateImpl: () => {
      installCalls++;
      return { ok: true, status: 0 };
    },
    relaunchImpl: () => {
      relaunched = true;
      return 0;
    },
  });
  assert.equal(approved.status, "updated-relaunch");
  assert.equal(installCalls, 1);
  assert.equal(relaunched, true);

  // Async installer resolves cleanly on close(0) and captures error on failure
  const okRes = await installLatestUpdateAsync({
    platform: "linux",
    spawnImpl: () => {
      const child = new EventEmitter();
      child.stdout = new EventEmitter();
      child.stderr = new EventEmitter();
      queueMicrotask(() => {
        child.stdout.emit("data", "added 1 package\n");
        child.emit("close", 0);
      });
      return child;
    },
  });
  assert.equal(okRes.ok, true);
  assert.equal(okRes.status, 0);
  assert.match(okRes.stdout, /added 1 package/);

  const failRes = await installLatestUpdateAsync({
    platform: "linux",
    spawnImpl: () => {
      const child = new EventEmitter();
      child.stdout = new EventEmitter();
      child.stderr = new EventEmitter();
      queueMicrotask(() => {
        child.stderr.emit("data", "EACCES permission denied\n");
        child.emit("close", 1);
      });
      return child;
    },
  });
  assert.equal(failRes.ok, false);
  assert.equal(failRes.status, 1);
  assert.match(failRes.error, /EACCES/);
});

test("installLatestUpdateAsync streams onLog lines cleanly", async () => {
  const streamed = [];
  const res = await installLatestUpdateAsync({
    platform: "linux",
    verbose: true,
    onLog: (line) => streamed.push(line),
    spawnImpl: () => {
      const child = new EventEmitter();
      child.stdout = new EventEmitter();
      child.stderr = new EventEmitter();
      queueMicrotask(() => {
        child.stderr.emit("data", "npm http fetch GET 200 https://registry.npmjs.org/agentikcode\n");
        child.stdout.emit("data", "added 1 package in 2s");
        child.emit("close", 0);
      });
      return child;
    },
  });
  assert.equal(res.ok, true);
  assert.equal(streamed.length, 2);
  assert.match(streamed[0], /npm http fetch GET 200/);
  assert.match(streamed[1], /added 1 package/);
});

test("update relaunch releases stdin before setRawMode(false), ignores npm stdin, and awaits async spawn", async () => {
  // installLatestUpdate should not inherit stdin and must avoid shell: true with args (prevents Node DEP0190)
  const winSpec = buildNpmInstallSpawnSpec("win32", true);
  assert.equal(winSpec.shell, false);
  assert.ok(winSpec.args.includes("/c"));
  assert.ok(winSpec.args.some((a) => a.includes("npm.cmd install -g agentikcode@latest")));
  const linuxSpec = buildNpmInstallSpawnSpec("linux", false);
  assert.equal(linuxSpec.cmd, "npm");
  assert.equal(linuxSpec.shell, false);

  let capturedStdio = null;
  let capturedShell = null;
  installLatestUpdate({
    platform: "win32",
    spawnImpl: (_cmd, _args, opts) => {
      capturedStdio = opts.stdio;
      capturedShell = opts.shell;
      return { status: 0 };
    },
  });
  assert.deepEqual(capturedStdio, ["ignore", "inherit", "inherit"]);
  assert.equal(capturedShell, false);

  // releaseStdinForChild must pause BEFORE setRawMode(false) to avoid Windows ReadConsoleW hang
  const order = [];
  const fakeStdin = new EventEmitter();
  fakeStdin.isTTY = true;
  fakeStdin.pause = () => order.push("pause");
  fakeStdin.setRawMode = (mode) => order.push(`setRawMode:${mode}`);
  fakeStdin.unref = () => order.push("unref");
  fakeStdin.on("data", () => {});
  fakeStdin.on("keypress", () => {});
  fakeStdin.on("readable", () => {});

  releaseStdinForChild(fakeStdin);
  assert.equal(order[0], "pause");
  assert.equal(order[1], "setRawMode:false");
  assert.ok(order.includes("unref"));
  assert.equal(fakeStdin.listenerCount("data"), 0);
  assert.equal(fakeStdin.listenerCount("keypress"), 0);
  assert.equal(fakeStdin.listenerCount("readable"), 0);

  // relaunchProcess spawns asynchronously with AGENTIK_SKIP_STARTUP_UPDATE=1
  let spawnArgs = null;
  let spawnEnv = null;
  const code = await relaunchProcess("/fake/bin/agentik-code.js", ["--resume", "s1"], {
    execPath: "node",
    env: { FOO: "bar" },
    stdin: fakeStdin,
    settleDelayMs: 0,
    spawnImpl: (_cmd, args, opts) => {
      spawnArgs = args;
      spawnEnv = opts.env;
      const child = new EventEmitter();
      queueMicrotask(() => child.emit("exit", 0, null));
      return child;
    },
  });
  assert.equal(code, 0);
  assert.deepEqual(spawnArgs, ["/fake/bin/agentik-code.js", "--resume", "s1"]);
  assert.equal(spawnEnv.AGENTIK_SKIP_STARTUP_UPDATE, "1");
  assert.equal(spawnEnv.FOO, "bar");

  // maybeAutoUpdateOnStartup awaits async relaunchImpl
  const asyncRelaunchRes = await maybeAutoUpdateOnStartup({
    autoUpdate: true,
    isTTY: true,
    isDevCheckout: false,
    env: {},
    io: { log: () => {}, error: () => {} },
    checkForUpdatesImpl: async () => ({ currentVersion: "2.2.10", latestVersion: "2.2.11", command: UPDATE_COMMAND }),
    installLatestUpdateImpl: () => ({ ok: true, status: 0, command: UPDATE_COMMAND, error: "" }),
    relaunchImpl: async () => 42,
  });
  assert.equal(asyncRelaunchRes.status, "updated-relaunch");
  assert.equal(asyncRelaunchRes.exitCode, 42);

  // Without relaunchImpl (Windows path), maybeAutoUpdateOnStartup returns status "updated" cleanly
  const noRelaunchRes = await maybeAutoUpdateOnStartup({
    autoUpdate: true,
    isTTY: true,
    isDevCheckout: false,
    env: {},
    io: { log: () => {}, error: () => {} },
    checkForUpdatesImpl: async () => ({ currentVersion: "2.2.15", latestVersion: "2.2.16", command: UPDATE_COMMAND }),
    installLatestUpdateImpl: () => ({ ok: true, status: 0, command: UPDATE_COMMAND, error: "" }),
    relaunchImpl: null,
  });
  assert.equal(noRelaunchRes.status, "updated");
});

test("TUI shows header update badge and toast notification cleanly on compact 24-row terminal", () => {
  const frame = stripAnsi(
    renderTuiFrame(
      {
        workspaceName: "agentik-code",
        gitBranch: "main",
        workspaceFiles: ["src/cli.js", "AGENTS.md"],
        gitChangedFiles: ["M src/cli.js", "M src/update.js", "M src/tui/app.js", "M src/tui/ink/Sidebar.js"],
        undoCount: 1,
        sidebarOpen: true,
        config: { model: "gemini-4-hydrogen", autoApprove: false, showThinking: true, verbose: false },
        usageTotals: { prompt: 12000, completion: 3000, total: 15000, cached: 6000 },
        lastPromptTokens: 12000,
        timeline: [{ kind: "user", text: "halo" }],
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
        updateInfo: { currentVersion: "2.2.14", latestVersion: "2.2.15", command: UPDATE_COMMAND },
        toast: 'Update tersedia: v2.2.15 — jalankan "acode update" di terminal',
      },
      120,
      24
    ).frame
  );
  const lines = frame.split("\n");
  assert.equal(lines.length, 24);
  assert.match(frame, /↑ v2\.2\.15/);
  assert.match(frame, /↑ Update v2\.2\.15 tersedia · Keluar \(\/exit\) lalu jalankan: acode update/);
  assert.match(frame, /Update tersedia: v2\.2\.15 — jalankan "acode update" di terminal/);
  assert.match(frame, /❯/);

  // Even after toast expires, the persistent update guidance strip below chat stays visible
  const afterToastFrame = stripAnsi(
    renderTuiFrame(
      {
        workspaceName: "agentik-code",
        gitBranch: "main",
        workspaceFiles: ["src/cli.js"],
        gitChangedFiles: [],
        undoCount: 0,
        sidebarOpen: false,
        config: { model: "gemini-4-hydrogen", autoApprove: false, showThinking: true, verbose: false },
        usageTotals: { prompt: 0, completion: 0, total: 0, cached: 0 },
        lastPromptTokens: 0,
        timeline: [{ kind: "user", text: "halo" }],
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
        updateInfo: { currentVersion: "2.2.14", latestVersion: "2.2.15", command: UPDATE_COMMAND },
        toast: "",
      },
      120,
      24
    ).frame
  );
  assert.equal(afterToastFrame.split("\n").length, 24);
  assert.match(afterToastFrame, /↑ Update v2\.2\.15 tersedia · Keluar \(\/exit\) lalu jalankan: acode update \(atau npm i -g agentikcode@latest\)/);
});

test("parseUpdateLogLine and installLatestUpdateWithProgress render 3-line progress bar and 4-stage stepper", async () => {
  assert.equal(buildUpdateProgressBar(0, 10), "░░░░░░░░░░");
  assert.equal(buildUpdateProgressBar(50, 10), "█████░░░░░");
  assert.equal(buildUpdateProgressBar(100, 10), "██████████");

  assert.equal(
    parseUpdateLogLine("npm http fetch GET 200 https://registry.npmjs.org/agentikcode 95ms (cache revalidated)"),
    "Memeriksa agentikcode"
  );
  assert.equal(
    parseUpdateLogLine("npm http fetch GET 200 https://registry.npmjs.org/agentikcode/-/agentikcode-2.2.20.tgz 140ms"),
    "Mengunduh agentikcode"
  );
  assert.equal(
    parseUpdateLogLine("npm http fetch GET 200 https://registry.npmjs.org/@scope%2fpkg/-/pkg-1.0.0.tgz 80ms"),
    "Mengunduh @scope/pkg"
  );
  assert.equal(parseUpdateLogLine("added 1 package, changed 2 packages in 3s"), "Menyelesaikan instalasi");
  assert.equal(parseUpdateLogLine("npm warn deprecated inflight@1.0.6"), null);
  assert.equal(parseUpdateLogLine("npm notice New minor version of npm available"), null);
  assert.equal(parseUpdateLogLine("npm error EACCES permission denied"), "Error: EACCES permission denied");

  const writes = [];
  const statuses = [];
  const fakeStream = {
    isTTY: true,
    columns: 90,
    write: (chunk) => writes.push(String(chunk)),
  };

  const res = await installLatestUpdateWithProgress({
    currentVersion: "2.2.22",
    targetVersion: "2.2.23",
    stream: fakeStream,
    useColor: false,
    intervalMs: 0,
    platform: "linux",
    onStatus: (s) => statuses.push(s),
    spawnImpl: () => {
      const child = new EventEmitter();
      child.stdout = new EventEmitter();
      child.stderr = new EventEmitter();
      queueMicrotask(() => {
        child.stderr.emit(
          "data",
          "npm http fetch GET 200 https://registry.npmjs.org/agentikcode 40ms\n" +
            "npm http fetch GET 200 https://registry.npmjs.org/agentikcode/-/agentikcode-2.2.23.tgz 110ms\n" +
            "npm warn deprecated foo@1.0.0\n"
        );
        child.stdout.emit("data", "added 1 package in 2s\n");
        child.emit("close", 0);
      });
      return child;
    },
  });

  assert.equal(res.ok, true);
  assert.equal(res.summary, "added 1 package in 2s");
  assert.deepEqual(statuses, ["Memeriksa agentikcode", "Mengunduh agentikcode", "Menyelesaikan instalasi"]);
  assert.ok(writes.some((w) => w.includes("↑ Update agentikcode v2.2.22 → v2.2.23")));
  assert.ok(writes.some((w) => /\[█+░*\].*2\/4 Mengunduh paket/.test(w)));
  assert.ok(writes.some((w) => w.includes("Mengunduh agentikcode (2 paket diproses)")));
  assert.ok(writes.some((w) => w.includes("100% · 4/4 Selesai")));
  assert.ok(!writes.some((w) => w.includes("https://registry.npmjs.org")));
  assert.equal(writes[writes.length - 1], "\x1b[2A\r\x1b[2K\n\x1b[2K\n\x1b[2K\x1b[2A\r");
});

test("installLatestUpdateWithProgress shows bounded 3-line rolling download list and auto-collapses after download phase", async () => {
  assert.equal(
    parseUpdateDownloadItem("npm http fetch GET 200 https://registry.npmjs.org/agentikcode/-/agentikcode-2.2.24.tgz 142ms"),
    "agentikcode-2.2.24.tgz (142ms)"
  );
  assert.equal(
    parseUpdateDownloadItem("npm http fetch GET 200 https://registry.npmjs.org/@scope%2fpkg/-/pkg-1.0.0.tgz 80ms"),
    "@scope/pkg-1.0.0.tgz (80ms)"
  );
  assert.equal(
    parseUpdateDownloadItem("npm http fetch GET 200 https://registry.npmjs.org/agentikcode 95ms"),
    null
  );

  const writes = [];
  const fakeStream = {
    isTTY: true,
    columns: 90,
    write: (chunk) => writes.push(String(chunk)),
  };

  const res = await installLatestUpdateWithProgress({
    currentVersion: "2.2.23",
    targetVersion: "2.2.24",
    stream: fakeStream,
    useColor: false,
    intervalMs: 0,
    platform: "linux",
    spawnImpl: () => {
      const child = new EventEmitter();
      child.stdout = new EventEmitter();
      child.stderr = new EventEmitter();
      queueMicrotask(() => {
        child.stderr.emit(
          "data",
          "npm http fetch GET 200 https://registry.npmjs.org/agentikcode/-/agentikcode-2.2.24.tgz 142ms\n" +
            "npm http fetch GET 200 https://registry.npmjs.org/ink/-/ink-8.0.0.tgz 95ms\n" +
            "npm http fetch GET 200 https://registry.npmjs.org/react/-/react-19.1.0.tgz 81ms\n" +
            "npm http fetch GET 200 https://registry.npmjs.org/@scope%2fui/-/ui-2.0.0.tgz 64ms\n"
        );
        child.stdout.emit("data", "added 4 packages in 2s\n");
        child.emit("close", 0);
      });
      return child;
    },
  });

  assert.equal(res.ok, true);
  // After 4th download, rolling window keeps only the latest 3 items (drops agentikcode-2.2.24.tgz)
  const fourthDownloadFrame = writes.find((w) => w.includes("↓ @scope/ui-2.0.0.tgz (64ms)"));
  assert.ok(fourthDownloadFrame, "expected 4th download frame with rolling 3 items");
  assert.ok(fourthDownloadFrame.includes("↓ ink-8.0.0.tgz (95ms)"));
  assert.ok(fourthDownloadFrame.includes("↓ react-19.1.0.tgz (81ms)"));
  assert.ok(!fourthDownloadFrame.includes("↓ agentikcode-2.2.24.tgz"));

  // When entering stage 3 (Menyelesaikan instalasi), download lines auto-collapse and clear trailing 3 lines
  const installFrame = writes.find((w) => w.includes("3/4 Memasang paket"));
  assert.ok(installFrame, "expected stage 3 install frame");
  assert.ok(!installFrame.includes("↓ "));
  assert.ok(installFrame.includes("\n\x1b[2K\n\x1b[2K\n\x1b[2K\x1b[3A"));

  // Final teardown cleanly clears the collapsed 3-line block
  assert.equal(writes[writes.length - 1], "\x1b[2A\r\x1b[2K\n\x1b[2K\n\x1b[2K\x1b[2A\r");
});


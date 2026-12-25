import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { VERSION } from "./config.js";

export const PACKAGE_NAME = "agentikcode";
export const NPM_LATEST_URL = `https://registry.npmjs.org/${PACKAGE_NAME}/latest`;
export const UPDATE_COMMAND = `npm i -g ${PACKAGE_NAME}@latest`;
export const DEFAULT_CHECK_INTERVAL_MS = 15 * 60 * 1000;
export const DEFAULT_TIMEOUT_MS = 2500;

function parseSemver(raw) {
  const cleaned = String(raw || "").trim().replace(/^v/i, "");
  const match = cleaned.match(/^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?/);
  if (!match) return null;
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    prerelease: match[4] || "",
  };
}

export function compareSemver(a, b) {
  const pa = parseSemver(a);
  const pb = parseSemver(b);
  if (!pa || !pb) return 0;
  if (pa.major !== pb.major) return pa.major > pb.major ? 1 : -1;
  if (pa.minor !== pb.minor) return pa.minor > pb.minor ? 1 : -1;
  if (pa.patch !== pb.patch) return pa.patch > pb.patch ? 1 : -1;
  if (pa.prerelease === pb.prerelease) return 0;
  if (!pa.prerelease && pb.prerelease) return 1;
  if (pa.prerelease && !pb.prerelease) return -1;
  return pa.prerelease > pb.prerelease ? 1 : -1;
}

export function isNewerVersion(latest, current = VERSION) {
  return compareSemver(latest, current) > 0;
}

export function getUpdateCachePath(home = homedir()) {
  return join(home, ".agentik-code", "update-check.json");
}

export function readUpdateCache(home = homedir()) {
  const filePath = getUpdateCachePath(home);
  if (!existsSync(filePath)) return null;
  try {
    const parsed = JSON.parse(readFileSync(filePath, "utf8"));
    if (!parsed || typeof parsed !== "object") return null;
    const checkedAt = Number(parsed.checkedAt);
    const latestVersion = typeof parsed.latestVersion === "string" ? parsed.latestVersion.trim() : "";
    if (!Number.isFinite(checkedAt) || !latestVersion) return null;
    return {
      checkedAt,
      latestVersion,
      tarball: typeof parsed.tarball === "string" ? parsed.tarball : "",
      unpackedSize: Number.isFinite(Number(parsed.unpackedSize)) ? Number(parsed.unpackedSize) : 0,
      fileCount: Number.isFinite(Number(parsed.fileCount)) ? Number(parsed.fileCount) : 0,
      shasum: typeof parsed.shasum === "string" ? parsed.shasum : "",
      dependencies: Array.isArray(parsed.dependencies) ? parsed.dependencies.filter((d) => typeof d === "string") : [],
    };
  } catch {
    return null;
  }
}

export function writeUpdateCache(data, home = homedir()) {
  try {
    const dir = join(home, ".agentik-code");
    mkdirSync(dir, { recursive: true });
    writeFileSync(getUpdateCachePath(home), JSON.stringify(data, null, 2) + "\n", "utf8");
  } catch {
    // ignore cache write errors
  }
}

export function formatBytes(bytes) {
  const n = Number(bytes);
  if (!Number.isFinite(n) || n <= 0) return "";
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(2)} MB`;
}

export function formatUpdateNotice(info) {
  if (!info || !info.latestVersion) return "";
  return `Update tersedia: v${info.latestVersion} (saat ini v${info.currentVersion}) · Jalankan: ${info.command || UPDATE_COMMAND}`;
}

export function formatUpdateDetails(info) {
  if (!info || !info.latestVersion) return "";
  const lines = [
    `Detail paket yang akan diunduh:`,
    `  • Versi      : v${info.currentVersion || VERSION} → v${info.latestVersion}`,
  ];
  if (info.tarball) {
    lines.push(`  • Sumber     : ${info.tarball}`);
  }
  const sizeStr = formatBytes(info.unpackedSize);
  if (sizeStr || info.fileCount > 0) {
    const parts = [];
    if (sizeStr) parts.push(`${sizeStr} (unpacked)`);
    if (info.fileCount > 0) parts.push(`${info.fileCount} file`);
    lines.push(`  • Ukuran     : ${parts.join(" · ")}`);
  }
  if (Array.isArray(info.dependencies) && info.dependencies.length > 0) {
    lines.push(`  • Dependensi : ${info.dependencies.join(", ")}`);
  }
  if (info.shasum) {
    lines.push(`  • Shasum     : ${info.shasum}`);
  }
  return lines.join("\n");
}

/**
 * Runs global npm update for agentikcode@latest with live HTTP download logs.
 * Returns { ok, status, command, error }.
 */
export function installLatestUpdate(options = {}) {
  const {
    spawnImpl = spawnSync,
    stdio = ["ignore", "inherit", "inherit"],
    platform = process.platform,
    verbose = true,
  } = options;
  const npmCmd = platform === "win32" ? "npm.cmd" : "npm";
  const args = ["install", "-g", `${PACKAGE_NAME}@latest`, "--no-audit", "--no-fund"];
  if (verbose) {
    args.push("--loglevel=http");
  }
  const result = spawnImpl(npmCmd, args, {
    stdio,
    shell: platform === "win32",
  });
  const status = typeof result?.status === "number" ? result.status : 1;
  return {
    ok: status === 0 && !result?.error,
    status,
    command: UPDATE_COMMAND,
    error: result?.error ? result.error.message : "",
  };
}

/**
 * Async variant of installLatestUpdate for non-blocking execution inside the TUI.
 * Returns Promise<{ ok, status, command, stdout, stderr, error }>.
 */
export function installLatestUpdateAsync(options = {}) {
  const {
    spawnImpl = spawn,
    platform = process.platform,
    verbose = false,
    onLog = null,
  } = options;
  const npmCmd = platform === "win32" ? "npm.cmd" : "npm";
  const args = ["install", "-g", `${PACKAGE_NAME}@latest`, "--no-audit", "--no-fund"];
  if (verbose) {
    args.push("--loglevel=http");
  }
  return new Promise((resolve) => {
    let stdout = "";
    let stderr = "";
    let settled = false;
    let pendingLine = "";
    const emitChunk = (chunk) => {
      const str = String(chunk);
      if (typeof onLog !== "function") return;
      pendingLine += str;
      const parts = pendingLine.split(/\r?\n/);
      pendingLine = parts.pop() || "";
      for (const line of parts) {
        const clean = line.trim();
        if (clean) onLog(clean);
      }
    };
    const finish = (payload) => {
      if (settled) return;
      settled = true;
      if (typeof onLog === "function" && pendingLine.trim()) {
        onLog(pendingLine.trim());
        pendingLine = "";
      }
      resolve(payload);
    };
    let child;
    try {
      child = spawnImpl(npmCmd, args, {
        stdio: ["ignore", "pipe", "pipe"],
        shell: platform === "win32",
        windowsHide: true,
      });
    } catch (err) {
      finish({
        ok: false,
        status: 1,
        command: UPDATE_COMMAND,
        stdout: "",
        stderr: "",
        error: err?.message || String(err),
      });
      return;
    }
    child.stdout?.on("data", (chunk) => {
      stdout += String(chunk);
      emitChunk(chunk);
    });
    child.stderr?.on("data", (chunk) => {
      stderr += String(chunk);
      emitChunk(chunk);
    });
    child.on("error", (err) => {
      finish({
        ok: false,
        status: 1,
        command: UPDATE_COMMAND,
        stdout: stdout.trim(),
        stderr: stderr.trim(),
        error: err?.message || String(err),
      });
    });
    child.on("close", (code) => {
      const status = typeof code === "number" ? code : 1;
      finish({
        ok: status === 0,
        status,
        command: UPDATE_COMMAND,
        stdout: stdout.trim(),
        stderr: stderr.trim(),
        error: status === 0 ? "" : stderr.trim().split(/\r?\n/).slice(-3).join(" ").trim(),
      });
    });
  });
}

export function parseUpdateLogLine(rawLine) {
  const line = String(rawLine || "").trim();
  if (!line) return null;

  const httpMatch = line.match(/^npm\s+http\s+fetch\s+\w+\s+\d+\s+https?:\/\/[^/\s]+\/([^\s]+)/i);
  if (httpMatch) {
    const rawPath = httpMatch[1].replace(/[?#].*$/, "");
    const isTarball = rawPath.includes("/-/") || rawPath.endsWith(".tgz");
    const pkgRaw = (isTarball ? rawPath.split("/-/")[0] : rawPath).replace(/^\/+|\/+$/g, "");
    let pkgName = pkgRaw;
    try {
      pkgName = decodeURIComponent(pkgRaw);
    } catch {
      // keep raw
    }
    if (!pkgName) return isTarball ? "Mengunduh paket" : "Memeriksa registry";
    const shortPkg = pkgName.length > 36 ? `${pkgName.slice(0, 35)}…` : pkgName;
    return isTarball ? `Mengunduh ${shortPkg}` : `Memeriksa ${shortPkg}`;
  }

  if (/^(?:added|changed|removed|up to date)\b/i.test(line)) {
    return "Menyelesaikan instalasi";
  }

  if (/^npm\s+(?:warn|notice|info|http|timing|sill|verb)\b/i.test(line)) {
    return null;
  }

  const errMatch = line.match(/^npm\s+(?:error|ERR!)\s*(.+)$/i);
  if (errMatch) {
    const msg = errMatch[1].trim();
    if (!msg) return null;
    return `Error: ${msg.length > 52 ? `${msg.slice(0, 51)}…` : msg}`;
  }

  return null;
}

/**
 * Runs global npm update asynchronously with a clean, single-line live progress spinner
 * instead of dumping raw npm HTTP logs to the terminal.
 */
export async function installLatestUpdateWithProgress(options = {}) {
  const {
    targetVersion = "",
    stream = process.stdout,
    isTTY = Boolean(stream && stream.isTTY),
    useColor = !process.env.NO_COLOR && (Boolean(stream?.isTTY) || process.env.FORCE_COLOR === "1"),
    intervalMs = 90,
    spawnImpl = spawn,
    platform = process.platform,
    onStatus = null,
  } = options;

  const frames = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];
  const verLabel = targetVersion ? ` v${String(targetVersion).replace(/^v/i, "")}` : "";
  const startedAt = Date.now();
  let frameIdx = 0;
  let statusText = "Menghubungi npm registry";
  let summary = "";
  let timer = null;

  const renderLine = () => {
    if (!isTTY || typeof stream?.write !== "function") return;
    const secs = ((Date.now() - startedAt) / 1000).toFixed(1);
    const maxCols = Math.max(28, (Number(stream.columns) || 80) - 2);
    const prefix = `Menginstall${verLabel} · `;
    const suffix = ` (${secs}s)`;
    const avail = Math.max(12, maxCols - 4 - prefix.length - suffix.length);
    const clippedStatus = statusText.length > avail ? `${statusText.slice(0, avail - 1)}…` : statusText;
    const frameChar = frames[frameIdx % frames.length];
    frameIdx++;
    const styledFrame = useColor ? `\x1b[36m${frameChar}\x1b[0m` : frameChar;
    const styledBody = useColor
      ? `\x1b[1m${prefix}\x1b[0m\x1b[2m${clippedStatus}${suffix}\x1b[0m`
      : `${prefix}${clippedStatus}${suffix}`;
    stream.write(`\r\x1b[2K  ${styledFrame} ${styledBody}`);
  };

  if (isTTY) {
    renderLine();
    if (intervalMs > 0) {
      timer = setInterval(renderLine, intervalMs);
      timer.unref?.();
    }
  }

  try {
    const res = await installLatestUpdateAsync({
      spawnImpl,
      platform,
      verbose: true,
      onLog: (rawLine) => {
        const trimmed = String(rawLine || "").trim();
        if (/^(?:added|changed|removed|up to date)\b/i.test(trimmed)) {
          summary = trimmed;
        }
        const parsed = parseUpdateLogLine(trimmed);
        if (parsed && parsed !== statusText) {
          statusText = parsed;
          if (typeof onStatus === "function") onStatus(parsed);
          if (isTTY) renderLine();
        }
      },
    });
    const durationMs = Math.max(0, Date.now() - startedAt);
    return { ...res, durationMs, summary };
  } finally {
    if (timer) {
      clearInterval(timer);
      timer = null;
    }
    if (isTTY && typeof stream?.write === "function") {
      stream.write("\r\x1b[2K");
    }
  }
}

/**
 * Non-blocking check against npm registry with local cache and short timeout.
 * Returns { currentVersion, latestVersion, command, fromCache } when a newer version exists, or null.
 */
export async function checkForUpdates(options = {}) {
  const {
    currentVersion = VERSION,
    home = homedir(),
    now = Date.now(),
    checkIntervalMs = DEFAULT_CHECK_INTERVAL_MS,
    timeoutMs = DEFAULT_TIMEOUT_MS,
    force = false,
    fetchImpl = globalThis.fetch,
    env = process.env,
  } = options;

  const disabled = String(env?.AGENTIK_NO_UPDATE_NOTIFIER || "").trim().toLowerCase();
  if (!force && (disabled === "1" || disabled === "true")) {
    return null;
  }

  if (!force) {
    const cached = readUpdateCache(home);
    if (cached && now - cached.checkedAt >= 0 && now - cached.checkedAt < checkIntervalMs) {
      if (isNewerVersion(cached.latestVersion, currentVersion)) {
        return {
          currentVersion,
          latestVersion: cached.latestVersion,
          command: UPDATE_COMMAND,
          fromCache: true,
          tarball: cached.tarball || "",
          unpackedSize: cached.unpackedSize || 0,
          fileCount: cached.fileCount || 0,
          shasum: cached.shasum || "",
          dependencies: cached.dependencies || [],
        };
      }
      return null;
    }
  }

  if (typeof fetchImpl !== "function") return null;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  timer.unref?.();

  try {
    const res = await fetchImpl(NPM_LATEST_URL, {
      headers: { Accept: "application/json" },
      signal: controller.signal,
    });
    if (!res || !res.ok) return null;
    const data = await res.json();
    const latestVersion = typeof data?.version === "string" ? data.version.trim() : "";
    if (!latestVersion) return null;

    const dist = data?.dist && typeof data.dist === "object" ? data.dist : {};
    const tarball = typeof dist.tarball === "string" ? dist.tarball : "";
    const unpackedSize = Number.isFinite(Number(dist.unpackedSize)) ? Number(dist.unpackedSize) : 0;
    const fileCount = Number.isFinite(Number(dist.fileCount)) ? Number(dist.fileCount) : 0;
    const shasum = typeof dist.shasum === "string" ? dist.shasum : "";
    const dependencies =
      data?.dependencies && typeof data.dependencies === "object"
        ? Object.keys(data.dependencies)
        : [];

    writeUpdateCache(
      { checkedAt: now, latestVersion, tarball, unpackedSize, fileCount, shasum, dependencies },
      home
    );

    if (isNewerVersion(latestVersion, currentVersion)) {
      return {
        currentVersion,
        latestVersion,
        command: UPDATE_COMMAND,
        fromCache: false,
        tarball,
        unpackedSize,
        fileCount,
        shasum,
        dependencies,
      };
    }
    return null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export function isLocalDevCheckout(metaUrl = import.meta.url) {
  try {
    const pkgRoot = fileURLToPath(new URL("..", metaUrl));
    return existsSync(join(pkgRoot, ".git"));
  } catch {
    return false;
  }
}

/**
 * Checks for a newer npm release on interactive startup and auto-installs if enabled.
 * Automatically skips non-TTY runs, local git dev checkouts (unless forced), and re-exec loops.
 */
export async function maybeAutoUpdateOnStartup(options = {}) {
  const {
    autoUpdate = true,
    forceAutoUpdate = false,
    isTTY = Boolean(process.stdin.isTTY && process.stdout.isTTY),
    env = process.env,
    io = { log: (m) => console.log(m), error: (m) => console.error(m) },
    isDevCheckout = isLocalDevCheckout(),
    checkForUpdatesImpl = checkForUpdates,
    installLatestUpdateImpl = installLatestUpdateWithProgress,
    confirmUpdateImpl = null,
    relaunchImpl = null,
    currentVersion = VERSION,
  } = options;

  if (!autoUpdate || !isTTY) {
    return { status: "skipped", reason: !autoUpdate ? "disabled" : "non-tty" };
  }
  if (String(env?.AGENTIK_SKIP_STARTUP_UPDATE || "").trim() === "1") {
    return { status: "skipped", reason: "already-updated" };
  }
  if (isDevCheckout && !forceAutoUpdate) {
    return { status: "skipped", reason: "local-dev-checkout" };
  }

  const info = await checkForUpdatesImpl({ currentVersion, env });
  if (!info) {
    return { status: "up-to-date" };
  }

  if (typeof confirmUpdateImpl === "function") {
    io.log(`Update baru tersedia: v${info.latestVersion} (saat ini v${info.currentVersion}).`);
    const details = formatUpdateDetails(info);
    if (details) {
      io.log(details);
    }
    const approved = await confirmUpdateImpl(info);
    if (!approved) {
      io.log(`Update dilewati. Jalankan "acode update" di terminal kapan saja untuk menginstall v${info.latestVersion}.`);
      return { status: "declined", info };
    }
    io.log(`Menginstall v${info.latestVersion} via "${info.command}"...`);
  } else {
    io.log(
      `Update baru tersedia: v${info.latestVersion} (saat ini v${info.currentVersion}). Auto-updating via "${info.command}"...`
    );
    const details = formatUpdateDetails(info);
    if (details) {
      io.log(details);
    }
  }
  const res = await installLatestUpdateImpl({ targetVersion: info.latestVersion });
  if (!res.ok) {
    io.error(
      `[!] Auto-update gagal (exit ${res.status})${res.error ? `: ${res.error}` : ""}. Melanjutkan dengan v${info.currentVersion}...`
    );
    return { status: "failed", info, result: res };
  }

  const durSuffix = typeof res.durationMs === "number" && res.durationMs > 0
    ? ` (${(res.durationMs / 1000).toFixed(1)}s)`
    : "";
  io.log(`[OK] Berhasil auto-update ke Agentik Code v${info.latestVersion}!${durSuffix}`);
  if (typeof relaunchImpl === "function") {
    const exitCode = await relaunchImpl(info);
    return { status: "updated-relaunch", info, exitCode };
  }
  return { status: "updated", info };
}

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

export function buildNpmInstallSpawnSpec(platform = process.platform, verbose = false) {
  const npmArgs = ["install", "-g", `${PACKAGE_NAME}@latest`, "--no-audit", "--no-fund"];
  if (verbose) {
    npmArgs.push("--loglevel=http");
  }
  if (platform === "win32") {
    return {
      cmd: process.env.ComSpec || "cmd.exe",
      args: ["/d", "/s", "/c", `npm.cmd ${npmArgs.join(" ")}`],
      shell: false,
    };
  }
  return {
    cmd: "npm",
    args: npmArgs,
    shell: false,
  };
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
  const { cmd, args, shell } = buildNpmInstallSpawnSpec(platform, verbose);
  const result = spawnImpl(cmd, args, {
    stdio,
    shell,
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
  const { cmd, args, shell } = buildNpmInstallSpawnSpec(platform, verbose);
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
      child = spawnImpl(cmd, args, {
        stdio: ["ignore", "pipe", "pipe"],
        shell,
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

export function parseUpdateDownloadItem(rawLine) {
  const line = String(rawLine || "").trim();
  if (!line) return null;
  const match = line.match(
    /^npm\s+http\s+fetch\s+\w+\s+\d+\s+https?:\/\/[^/\s]+\/([^\s]+)(?:\s+(\d+(?:\.\d+)?m?s)\b)?/i
  );
  if (!match) return null;
  const rawPath = match[1].replace(/[?#].*$/, "");
  const isTarball = rawPath.includes("/-/") || rawPath.endsWith(".tgz");
  if (!isTarball) return null;
  const duration = match[2] || "";
  const parts = rawPath.split("/-/");
  const pkgRaw = parts[0].replace(/^\/+|\/+$/g, "");
  const fileRaw = (parts[1] || rawPath.split("/").pop() || "").replace(/^\/+|\/+$/g, "");
  let pkgName = pkgRaw;
  let fileName = fileRaw;
  try {
    pkgName = decodeURIComponent(pkgRaw);
  } catch {
    // keep raw
  }
  try {
    fileName = decodeURIComponent(fileRaw);
  } catch {
    // keep raw
  }
  let label = fileName || pkgName;
  if (pkgName.startsWith("@") && fileName && !fileName.startsWith("@")) {
    const scope = pkgName.split("/")[0];
    label = `${scope}/${fileName}`;
  }
  if (!label) return null;
  const shortLabel = label.length > 44 ? `${label.slice(0, 43)}…` : label;
  return duration ? `${shortLabel} (${duration})` : shortLabel;
}

export function buildUpdateProgressBar(percent, width = 20) {
  const clamped = Math.max(0, Math.min(100, Math.round(Number(percent) || 0)));
  const filled = Math.round((clamped / 100) * width);
  return `${"█".repeat(filled)}${"░".repeat(Math.max(0, width - filled))}`;
}

/**
 * Runs global npm update asynchronously with a clean 3-line live progress bar + 4-stage stepper
 * instead of dumping raw npm HTTP logs to the terminal.
 */
export async function installLatestUpdateWithProgress(options = {}) {
  const {
    currentVersion = "",
    targetVersion = "",
    stream = process.stdout,
    isTTY = Boolean(stream && stream.isTTY),
    useColor = !process.env.NO_COLOR && (Boolean(stream?.isTTY) || process.env.FORCE_COLOR === "1"),
    intervalMs = 80,
    spawnImpl = spawn,
    platform = process.platform,
    onStatus = null,
  } = options;

  const frames = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];
  const cleanCur = currentVersion ? `v${String(currentVersion).replace(/^v/i, "")}` : "";
  const cleanTarget = targetVersion ? `v${String(targetVersion).replace(/^v/i, "")}` : "";
  const headerText = cleanCur && cleanTarget
    ? `↑ Update agentikcode ${cleanCur} → ${cleanTarget}`
    : cleanTarget
      ? `↑ Menginstall agentikcode ${cleanTarget}`
      : "↑ Menginstall update agentikcode";
  const startedAt = Date.now();
  let lastActivityAt = startedAt;
  let frameIdx = 0;
  let statusText = "Menghubungi npm registry";
  let summary = "";
  let stage = 1; // 1: registry, 2: download, 3: install/reify, 4: done
  let percent = 10;
  let processedPackages = 0;
  let downloadedPackages = 0;
  const recentDownloads = [];
  let renderedLines = 0;
  let timer = null;

  const stageLabel = () => {
    if (stage === 1) return "1/4 Memeriksa registry";
    if (stage === 2) return "2/4 Mengunduh paket";
    if (stage === 3) return "3/4 Memasang paket";
    return "4/4 Selesai";
  };

  const clipText = (text, maxLen) => {
    if (text.length <= maxLen) return text;
    return `${text.slice(0, Math.max(1, maxLen - 1))}…`;
  };

  const renderBlock = () => {
    if (!isTTY || typeof stream?.write !== "function") return;
    const now = Date.now();
    const secs = ((now - startedAt) / 1000).toFixed(1);
    const maxCols = Math.max(36, (Number(stream.columns) || 80) - 2);

    // Smoothly advance during npm reify/extract quiet periods so UI never feels frozen
    if (stage === 2 && downloadedPackages > 0 && now - lastActivityAt > 1800) {
      stage = 3;
      percent = Math.max(percent, 74);
      if (!/menyelesaikan|memasang/i.test(statusText)) {
        statusText = "Mengekstrak & memasang binary";
      }
    } else if (stage === 3 && percent < 94) {
      percent = Math.min(94, percent + 0.6);
    } else if (stage === 1 && percent < 22 && now - startedAt > 1200) {
      percent = Math.min(22, percent + 0.5);
    }

    const pctInt = Math.max(0, Math.min(100, Math.round(percent)));
    const barWidth = maxCols >= 64 ? 20 : 12;
    const barRaw = buildUpdateProgressBar(pctInt, barWidth);
    const line1Raw = clipText(headerText, maxCols - 2);
    const metaRight = ` ${String(pctInt).padStart(2, " ")}% · ${stageLabel()} (${secs}s)`;
    const line2Raw = clipText(`[${barRaw}]${metaRight}`, maxCols - 2);
    const pkgSuffix = processedPackages > 0 ? ` (${processedPackages} paket diproses)` : "";
    const frameChar = frames[frameIdx % frames.length];
    frameIdx++;
    const line3Detail = clipText(`${statusText}${pkgSuffix}`, Math.max(12, maxCols - 6));

    const l1 = useColor ? `  \x1b[1m\x1b[33m${line1Raw}\x1b[0m` : `  ${line1Raw}`;
    const l2 = useColor
      ? `  \x1b[2m[\x1b[0m\x1b[36m${barRaw.slice(0, Math.round((pctInt / 100) * barWidth))}\x1b[0m\x1b[2m${barRaw.slice(Math.round((pctInt / 100) * barWidth))}]\x1b[0m\x1b[1m ${String(pctInt).padStart(2, " ")}%\x1b[0m\x1b[2m · ${clipText(`${stageLabel()} (${secs}s)`, Math.max(12, maxCols - barWidth - 11))}\x1b[0m`
      : `  ${line2Raw}`;
    const l3 = useColor
      ? `  \x1b[36m${frameChar}\x1b[0m \x1b[2m${line3Detail}\x1b[0m`
      : `  ${frameChar} ${line3Detail}`;

    const lines = [l1, l2, l3];
    if (stage === 2 && recentDownloads.length > 0) {
      for (const item of recentDownloads) {
        const detail = clipText(`↓ ${item}`, Math.max(12, maxCols - 6));
        lines.push(useColor ? `    \x1b[2m${detail}\x1b[0m` : `    ${detail}`);
      }
    }

    const prevLines = renderedLines;
    const prefixMove = prevLines > 1 ? `\x1b[${prevLines - 1}A\r` : "\r";
    const body = lines.map((line) => `\x1b[2K${line}`).join("\n");
    const extra = Math.max(0, prevLines - lines.length);
    const clearTail = extra > 0 ? `${"\n\x1b[2K".repeat(extra)}\x1b[${extra}A` : "";
    stream.write(`${prefixMove}${body}${clearTail}`);
    renderedLines = lines.length;
  };

  if (isTTY) {
    renderBlock();
    if (intervalMs > 0) {
      timer = setInterval(renderBlock, intervalMs);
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
          stage = 3;
          percent = Math.max(percent, 92);
        }
        const downloadItem = parseUpdateDownloadItem(trimmed);
        let downloadUpdated = false;
        if (downloadItem && recentDownloads[recentDownloads.length - 1] !== downloadItem) {
          recentDownloads.push(downloadItem);
          if (recentDownloads.length > 3) recentDownloads.shift();
          downloadUpdated = true;
        }
        const parsed = parseUpdateLogLine(trimmed);
        if (parsed) {
          lastActivityAt = Date.now();
          if (parsed.startsWith("Memeriksa ")) {
            processedPackages++;
            stage = Math.max(stage, 1);
            percent = Math.max(percent, Math.min(28, 12 + processedPackages * 3));
          } else if (parsed.startsWith("Mengunduh ")) {
            processedPackages++;
            downloadedPackages++;
            stage = Math.max(stage, 2);
            percent = Math.max(percent, Math.min(72, 32 + downloadedPackages * 8));
          } else if (parsed === "Menyelesaikan instalasi") {
            stage = 3;
            percent = Math.max(percent, 92);
          }
          if (parsed !== statusText) {
            statusText = parsed;
            if (typeof onStatus === "function") onStatus(parsed);
            if (isTTY) renderBlock();
          } else if (downloadUpdated && isTTY) {
            renderBlock();
          }
        }
      },
    });
    if (res.ok && isTTY) {
      stage = 4;
      percent = 100;
      statusText = "Instalasi selesai";
      renderBlock();
    }
    const durationMs = Math.max(0, Date.now() - startedAt);
    return { ...res, durationMs, summary };
  } finally {
    if (timer) {
      clearInterval(timer);
      timer = null;
    }
    if (isTTY && renderedLines > 0 && typeof stream?.write === "function") {
      const up = renderedLines > 1 ? `\x1b[${renderedLines - 1}A\r` : "\r";
      const clears = Array(renderedLines).fill("\x1b[2K").join("\n");
      stream.write(`${up}${clears}${up}`);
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
  const res = await installLatestUpdateImpl({
    currentVersion: info.currentVersion,
    targetVersion: info.latestVersion,
  });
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

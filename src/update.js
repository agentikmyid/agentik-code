import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { VERSION } from "./config.js";

export const PACKAGE_NAME = "agentikcode";
export const NPM_LATEST_URL = `https://registry.npmjs.org/${PACKAGE_NAME}/latest`;
export const UPDATE_COMMAND = `npm i -g ${PACKAGE_NAME}@latest`;
export const DEFAULT_CHECK_INTERVAL_MS = 12 * 60 * 60 * 1000;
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
    return { checkedAt, latestVersion };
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

export function formatUpdateNotice(info) {
  if (!info || !info.latestVersion) return "";
  return `Update tersedia: v${info.latestVersion} (saat ini v${info.currentVersion}) · Jalankan: ${info.command || UPDATE_COMMAND}`;
}

/**
 * Runs global npm update for agentikcode@latest.
 * Returns { ok, status, command, error }.
 */
export function installLatestUpdate(options = {}) {
  const {
    spawnImpl = spawnSync,
    stdio = "inherit",
    platform = process.platform,
  } = options;
  const npmCmd = platform === "win32" ? "npm.cmd" : "npm";
  const args = ["install", "-g", `${PACKAGE_NAME}@latest`];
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

    writeUpdateCache({ checkedAt: now, latestVersion }, home);

    if (isNewerVersion(latestVersion, currentVersion)) {
      return {
        currentVersion,
        latestVersion,
        command: UPDATE_COMMAND,
        fromCache: false,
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
    installLatestUpdateImpl = installLatestUpdate,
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

  io.log(
    `Update baru tersedia: v${info.latestVersion} (saat ini v${info.currentVersion}). Auto-updating via "${info.command}"...`
  );
  const res = installLatestUpdateImpl();
  if (!res.ok) {
    io.error(
      `[!] Auto-update gagal (exit ${res.status})${res.error ? `: ${res.error}` : ""}. Melanjutkan dengan v${info.currentVersion}...`
    );
    return { status: "failed", info, result: res };
  }

  io.log(`[OK] Berhasil auto-update ke Agentik Code v${info.latestVersion}!`);
  if (typeof relaunchImpl === "function") {
    const exitCode = relaunchImpl(info);
    return { status: "updated-relaunch", info, exitCode };
  }
  return { status: "updated", info };
}

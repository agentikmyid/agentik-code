import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";

const MIME_TO_EXT = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/jpg": "jpg",
  "image/webp": "webp",
  "image/gif": "gif",
  "image/avif": "avif",
};

const MD_DATA_IMG_RE =
  /!\[([^\]]*)\]\(\s*data:(image\/(?:png|jpe?g|webp|gif|avif));base64,([A-Za-z0-9+/=\s]{200,})\s*\)/gi;

const BARE_DATA_IMG_RE =
  /data:(image\/(?:png|jpe?g|webp|gif|avif));base64,([A-Za-z0-9+/=]{1000,})/gi;

const DATA_IMG_PREFIX_RE =
  /(?:!\[[^\]]{0,120}\]\(\s*)?data:image\/(?:png|jpe?g|webp|gif|avif);base64,/i;

function formatBytesCompact(bytes) {
  const n = Number(bytes) || 0;
  if (n >= 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MB`;
  if (n >= 1024) return `${Math.max(1, Math.round(n / 1024))} KB`;
  return `${n} B`;
}

function makeTimestampSlug(now = new Date()) {
  const pad = (v) => String(v).padStart(2, "0");
  return (
    `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-` +
    `${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`
  );
}

/**
 * Streaming filter that suppresses huge inline `data:image/...;base64,...` blobs
 * during token streaming so terminal output never floods with random base64 text.
 */
export function createStreamImageFilter() {
  let pending = "";
  let inBase64 = false;
  let expectClosingParen = false;
  let suppressedCount = 0;

  const HOLD_TAIL = 48;

  function findPossibleTriggerStart(buf) {
    const low = buf.toLowerCase();
    const candidates = [low.lastIndexOf("!["), low.lastIndexOf("data:")];
    let idx = -1;
    for (const c of candidates) {
      if (c >= 0 && buf.length - c <= 140) {
        if (idx === -1 || c < idx) idx = c;
      }
    }
    return idx;
  }

  function push(chunk) {
    if (!chunk || typeof chunk !== "string") return "";
    let out = "";
    let text = chunk;
    let pos = 0;

    while (pos < text.length) {
      if (inBase64) {
        const rest = text.slice(pos);
        const m = rest.match(/^[A-Za-z0-9+/=\s]+/);
        if (m) {
          pos += m[0].length;
          if (pos >= text.length) break;
        }
        if (expectClosingParen && text[pos] === ")") {
          pos += 1;
        }
        inBase64 = false;
        expectClosingParen = false;
        continue;
      }

      const combined = pending + text.slice(pos);
      const match = DATA_IMG_PREFIX_RE.exec(combined);
      if (match) {
        const before = combined.slice(0, match.index);
        if (before) out += before;
        suppressedCount += 1;
        out += `\n🖼️ [Menerima gambar #${suppressedCount} dari model...]\n`;
        expectClosingParen = match[0].startsWith("![");
        const consumedFromChunk = match.index + match[0].length - pending.length;
        pending = "";
        inBase64 = true;
        pos += Math.max(0, consumedFromChunk);
        continue;
      }

      const trigIdx = findPossibleTriggerStart(combined);
      if (trigIdx !== -1) {
        if (trigIdx > 0) out += combined.slice(0, trigIdx);
        pending = combined.slice(trigIdx);
      } else if (combined.length > HOLD_TAIL) {
        out += combined.slice(0, combined.length - HOLD_TAIL);
        pending = combined.slice(combined.length - HOLD_TAIL);
      } else {
        pending = combined;
      }
      break;
    }

    return out;
  }

  function flush() {
    if (inBase64) {
      pending = "";
      return "";
    }
    const rem = pending;
    pending = "";
    return rem;
  }

  return {
    push,
    flush,
    get suppressedCount() {
      return suppressedCount;
    },
  };
}

/**
 * Decode inline base64 images from assistant markdown/text, save them to
 * `<workspaceRoot>/generated-images/`, and replace the raw base64 blobs with
 * concise saved-file references so terminal display & chat history stay clean.
 */
export function extractAndSaveInlineImages(text, workspaceRoot, { now = new Date(), outDirName = "generated-images" } = {}) {
  const raw = String(text || "");
  if (!raw || !raw.toLowerCase().includes("data:image/")) {
    return { text: raw, savedImages: [] };
  }

  const savedImages = [];
  const slug = makeTimestampSlug(now);
  const targetDir = workspaceRoot ? join(workspaceRoot, outDirName) : null;

  function saveOne(mimeRaw, b64Raw, altText = "") {
    const mime = String(mimeRaw || "image/png").toLowerCase();
    const ext = MIME_TO_EXT[mime] || "png";
    const cleanB64 = String(b64Raw || "").replace(/\s+/g, "");
    if (cleanB64.length < 100) return null;

    let buf;
    try {
      buf = Buffer.from(cleanB64, "base64");
    } catch {
      return null;
    }
    if (!buf || buf.length < 32) return null;

    const idx = savedImages.length + 1;
    const filename = idx === 1 ? `img-${slug}.${ext}` : `img-${slug}-${idx}.${ext}`;
    let absPath = "";
    let relPath = `${outDirName}/${filename}`;

    if (targetDir) {
      try {
        mkdirSync(targetDir, { recursive: true });
        ensureGitExcludeEntry(workspaceRoot, `${outDirName}/`);
        absPath = join(targetDir, filename);
        writeFileSync(absPath, buf);
        relPath = relative(workspaceRoot, absPath).replace(/\\/g, "/");
      } catch {
        return `🖼️ [Gambar ${ext.toUpperCase()} (${formatBytesCompact(buf.length)}) gagal disimpan ke disk]`;
      }
    }

    const info = {
      path: absPath,
      relativePath: relPath,
      bytes: buf.length,
      mime,
      alt: String(altText || "").trim(),
    };
    savedImages.push(info);
    return `🖼️ Gambar disimpan: ${relPath} (${formatBytesCompact(buf.length)}) · ketik /open untuk membuka`;
  }

  let cleaned = raw.replace(MD_DATA_IMG_RE, (full, alt, mime, b64) => {
    return saveOne(mime, b64, alt) ?? full;
  });

  cleaned = cleaned.replace(BARE_DATA_IMG_RE, (full, mime, b64) => {
    return saveOne(mime, b64, "") ?? full;
  });

  return { text: cleaned, savedImages };
}

/**
 * Strip any huge inline base64 data URI inside plain string messages before
 * persisting session JSON to disk.
 */
export function stripInlineBase64Images(text) {
  const raw = String(text || "");
  if (!raw || !raw.toLowerCase().includes("data:image/")) return raw;
  return raw
    .replace(MD_DATA_IMG_RE, () => "[Gambar base64 tidak disimpan di file sesi]")
    .replace(BARE_DATA_IMG_RE, () => "[Gambar base64 tidak disimpan di file sesi]");
}

/**
 * Add an entry to local `.git/info/exclude` (when inside a git repo) so generated
 * images are never accidentally staged/committed without dirtying `.gitignore`.
 */
export function ensureGitExcludeEntry(workspaceRoot, entry = "generated-images/") {
  if (!workspaceRoot || !entry) return false;
  try {
    const gitDir = join(workspaceRoot, ".git");
    if (!existsSync(gitDir) || !statSync(gitDir).isDirectory()) return false;
    const infoDir = join(gitDir, "info");
    mkdirSync(infoDir, { recursive: true });
    const excludePath = join(infoDir, "exclude");
    const existing = existsSync(excludePath) ? readFileSync(excludePath, "utf8") : "";
    const lines = existing.split(/\r?\n/).map((l) => l.trim());
    const cleanEntry = String(entry).trim();
    if (lines.includes(cleanEntry) || lines.includes(cleanEntry.replace(/\/$/, ""))) {
      return false;
    }
    const prefix = existing.length > 0 && !existing.endsWith("\n") ? "\n" : "";
    writeFileSync(excludePath, `${existing}${prefix}${cleanEntry}\n`, "utf8");
    return true;
  } catch {
    return false;
  }
}

/**
 * Find the most recently modified image file inside `<workspaceRoot>/generated-images/`.
 */
export function findLatestGeneratedImage(workspaceRoot, outDirName = "generated-images") {
  if (!workspaceRoot) return null;
  const dir = join(workspaceRoot, outDirName);
  if (!existsSync(dir)) return null;
  try {
    const files = readdirSync(dir)
      .filter((f) => /\.(png|jpe?g|webp|gif|avif|svg)$/i.test(f))
      .map((f) => {
        const full = join(dir, f);
        let mtimeMs = 0;
        try {
          mtimeMs = statSync(full).mtimeMs || 0;
        } catch {
          mtimeMs = 0;
        }
        return { full, relativePath: `${outDirName}/${f}`, mtimeMs };
      })
      .sort((a, b) => b.mtimeMs - a.mtimeMs);
    return files[0] || null;
  } catch {
    return null;
  }
}

/**
 * Open a local file using the OS default application (detached, non-blocking).
 */
export function openFileInOsViewer(filePath, { platform = process.platform, spawnImpl = spawn } = {}) {
  const abs = resolve(String(filePath || ""));
  if (!abs || !existsSync(abs)) {
    return { ok: false, error: `File tidak ditemukan: ${filePath}` };
  }
  try {
    let cmd;
    let args;
    if (platform === "win32") {
      cmd = "cmd.exe";
      args = ["/c", "start", "", abs];
    } else if (platform === "darwin") {
      cmd = "open";
      args = [abs];
    } else {
      cmd = "xdg-open";
      args = [abs];
    }
    const child = spawnImpl(cmd, args, {
      detached: true,
      stdio: "ignore",
      windowsHide: true,
    });
    child?.unref?.();
    return { ok: true, path: abs };
  } catch (err) {
    return { ok: false, error: err?.message || String(err) };
  }
}

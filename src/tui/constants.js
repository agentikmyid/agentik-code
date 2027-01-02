import { VERIFIED_MODELS } from "../config.js";
import { theme } from "./text.js";

export const SPINNER_FRAMES = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];
export const THINKING_PULSE_FRAMES = ["◇", "◈", "◆", "◈"];
export const THINKING_WAVE_FRAMES = [
  "▰▱▱▱▱",
  "▰▰▱▱▱",
  "▱▰▰▱▱",
  "▱▱▰▰▱",
  "▱▱▱▰▰",
  "▱▱▱▱▰",
  "▱▱▱▰▰",
  "▱▱▰▰▱",
  "▱▰▰▱▱",
  "▰▰▱▱▱",
];

export function getThinkingAnimation(frame = 0) {
  const idx = Math.max(0, Math.floor(Number(frame) || 0));
  return {
    spinner: SPINNER_FRAMES[idx % SPINNER_FRAMES.length],
    pulse: THINKING_PULSE_FRAMES[Math.floor(idx / 2) % THINKING_PULSE_FRAMES.length],
    wave: THINKING_WAVE_FRAMES[idx % THINKING_WAVE_FRAMES.length],
    cursor: idx % 4 < 2 ? "▌" : " ",
  };
}

export function extractLatestThoughtLine(reasoning, maxLen = 72) {
  const raw = String(reasoning || "");
  if (!raw.trim()) return "";
  const lines = raw
    .split(/\r?\n/)
    .map((l) => l.replace(/\s+/g, " ").trim())
    .filter(Boolean);
  if (lines.length === 0) return "";
  const latest = lines[lines.length - 1];
  const limit = Math.max(16, Number(maxLen) || 72);
  if (latest.length <= limit) return latest;
  return latest.slice(0, limit - 1).trimEnd() + "…";
}

const PHASE_RAILS = ["●○○", "○●○", "○○●"];

export function getThinkingPhaseInfo(timeline, opts = {}) {
  const elapsedSec = Math.max(0, Math.floor(Number(opts.elapsedSec) || 0));
  const spinnerFrame = Math.max(0, Math.floor(Number(opts.spinnerFrame) || 0));
  const statusText = String(opts.statusText || "").trim();
  const currentStep = Math.max(0, Math.floor(Number(opts.currentStep) || 0));
  const stepBadge = currentStep > 0 ? `Step ${currentStep}` : "";

  if (/coba ulang|koneksi\/limit|retry/i.test(statusText)) {
    return { phase: statusText, stepIndex: 0, totalSteps: 1, stepBadge, rail: "●" };
  }

  if (/meringkas|compact/i.test(statusText)) {
    const compactPhases = [
      "Mengumpulkan keputusan, file diubah & konteks penting...",
      "Menyusun ringkasan terstruktur via LLM...",
      "Memangkas riwayat lama agar konteks kembali lega...",
    ];
    const compactTick = Math.max(Math.floor(elapsedSec / 2), Math.floor(spinnerFrame / 12));
    const cIdx = compactTick % compactPhases.length;
    return {
      phase: compactPhases[cIdx],
      stepIndex: cIdx,
      totalSteps: compactPhases.length,
      stepBadge: "COMPACT",
      rail: PHASE_RAILS[cIdx % PHASE_RAILS.length],
    };
  }

  const items = Array.isArray(timeline) ? timeline : [];
  let lastUserIdx = -1;
  let lastUserText = "";
  for (let i = items.length - 1; i >= 0; i--) {
    if (items[i]?.kind === "user") {
      lastUserIdx = i;
      lastUserText = String(items[i].text || "").replace(/\s+/g, " ").trim();
      break;
    }
  }

  let lastTool = null;
  for (let i = items.length - 1; i > lastUserIdx; i--) {
    if (items[i]?.kind === "tool") {
      lastTool = items[i];
      break;
    }
  }

  const promptSnippet =
    lastUserText.length > 42 ? lastUserText.slice(0, 41).trimEnd() + "…" : lastUserText;

  let phases;
  if (lastTool) {
    const toolLabel = String(lastTool.summary || lastTool.name || "tool").trim();
    const shortTool = toolLabel.length > 44 ? toolLabel.slice(0, 43).trimEnd() + "…" : toolLabel;
    phases = [
      "Menganalisis hasil " + shortTool + "...",
      "Memetakan konteks & menentukan langkah berikutnya...",
      "Menyusun jawaban / perubahan kode...",
    ];
  } else {
    phases = [
      promptSnippet
        ? 'Memahami permintaan: "' + promptSnippet + '"...'
        : "Memahami permintaan & konteks workspace...",
      "Merencanakan pendekatan & cek kebutuhan tool...",
      "Menyusun penalaran & jawaban terbaik...",
    ];
  }

  const phaseTick = Math.max(Math.floor(elapsedSec / 3), Math.floor(spinnerFrame / 16));
  const stepIndex = phaseTick % phases.length;
  return {
    phase: phases[stepIndex],
    stepIndex,
    totalSteps: phases.length,
    stepBadge,
    rail: PHASE_RAILS[stepIndex % PHASE_RAILS.length],
  };
}

export function extractPartialJsonString(raw, key) {
  const s = String(raw || "");
  if (!s || !key) return null;
  const re = new RegExp(`"${key}"\\s*:\\s*"`);
  const match = re.exec(s);
  if (!match) return null;
  let out = "";
  let i = match.index + match[0].length;
  let complete = false;
  while (i < s.length) {
    const ch = s[i];
    if (ch === '"') {
      complete = true;
      break;
    }
    if (ch === "\\") {
      if (i + 1 >= s.length) break;
      const next = s[i + 1];
      if (next === "n") { out += "\n"; i += 2; continue; }
      if (next === "r") { out += "\r"; i += 2; continue; }
      if (next === "t") { out += "\t"; i += 2; continue; }
      if (next === '"') { out += '"'; i += 2; continue; }
      if (next === "\\") { out += "\\"; i += 2; continue; }
      if (next === "/") { out += "/"; i += 2; continue; }
      if (next === "b") { out += "\b"; i += 2; continue; }
      if (next === "f") { out += "\f"; i += 2; continue; }
      if (next === "u") {
        if (i + 6 <= s.length && /^[0-9a-fA-F]{4}$/.test(s.slice(i + 2, i + 6))) {
          out += String.fromCharCode(parseInt(s.slice(i + 2, i + 6), 16));
          i += 6;
          continue;
        }
        break;
      }
      out += next;
      i += 2;
      continue;
    }
    out += ch;
    i++;
  }
  return { value: out, complete };
}

export function extractStreamingToolPreview(toolName, rawArgs, maxLines = 7) {
  const name = String(toolName || "tool").trim();
  const raw = String(rawArgs || "");
  const pathVal = extractPartialJsonString(raw, "path")?.value || "";
  const limit = Math.max(1, Number(maxLines) || 7);

  let actionLabel = `MENYIAPKAN ${name.toUpperCase()}`;
  let codeText = "";
  let linePrefix = "";

  if (name === "write_file") {
    actionLabel = pathVal ? `MENULIS KODE · ${pathVal}` : "MENULIS KODE";
    codeText = extractPartialJsonString(raw, "content")?.value || "";
    linePrefix = "+ ";
  } else if (name === "edit_file") {
    actionLabel = pathVal ? `MENGEDIT KODE · ${pathVal}` : "MENGEDIT KODE";
    const repl = extractPartialJsonString(raw, "replacement");
    const targ = extractPartialJsonString(raw, "target");
    if (repl && repl.value.length > 0) {
      codeText = repl.value;
      linePrefix = "+ ";
    } else if (targ && targ.value.length > 0) {
      codeText = targ.value;
      linePrefix = "- ";
    }
  } else if (name === "run_command") {
    actionLabel = "MENYIAPKAN PERINTAH";
    codeText = extractPartialJsonString(raw, "command")?.value || "";
    linePrefix = "$ ";
  } else if (pathVal) {
    actionLabel = `${name.toUpperCase()} · ${pathVal}`;
  }

  const allLines = codeText ? codeText.split(/\r?\n/) : [];
  const totalLines = allLines.length;
  const visibleLines = totalLines > limit ? allLines.slice(-limit) : allLines;
  const hiddenAbove = Math.max(0, totalLines - visibleLines.length);

  return {
    name,
    path: pathVal,
    actionLabel,
    linePrefix,
    visibleLines,
    totalLines,
    hiddenAbove,
    charCount: raw.length,
  };
}

export const CONFIRM_OPTIONS = [
  { key: "y", action: "allow", label: "[Y] IZINKAN", desc: "Izinkan aksi ini sekali saja", color: () => theme.emerald, pill: () => theme.pillOk },
  { key: "n", action: "deny", label: "[N] TOLAK", desc: "Tolak aksi ini & minta cara lain", color: () => theme.rose, pill: () => theme.pillDown },
  { key: "a", action: "always", label: "[A] ALWAYS (SESI)", desc: "Aktifkan AUTO-APPROVE sampai sesi selesai", color: () => theme.goldBright, pill: () => theme.pillGold },
  { key: "esc", action: "cancel", label: "[ESC] BATAL", desc: "Hentikan seluruh giliran agent saat ini", color: () => theme.muted, pill: () => theme.pillDark },
];

export function getConfirmOptions(pendingConfirm) {
  if (!pendingConfirm) return CONFIRM_OPTIONS;
  if (pendingConfirm.dangerous) {
    return [
      {
        key: "y",
        action: "allow",
        label: "[Y] TETAP JALANKAN",
        desc: "Perintah berisiko — izinkan sekali ini saja",
        color: () => theme.rose,
        pill: () => theme.pillDown,
      },
      CONFIRM_OPTIONS[1],
      CONFIRM_OPTIONS[3],
    ];
  }
  const supportsDiff =
    pendingConfirm.toolName === "edit_file" || pendingConfirm.toolName === "write_file";
  const opts = [CONFIRM_OPTIONS[0], CONFIRM_OPTIONS[1], CONFIRM_OPTIONS[2]];
  if (supportsDiff) {
    opts.push({
      key: "e",
      action: "always_edits",
      label: "[E] ALLOW EDITS",
      desc: "Izinkan semua edit/tulis file di sesi ini (tetap konfirmasi run_command)",
      color: () => theme.cyan,
      pill: () => theme.pillBlue,
    });
  } else if (pendingConfirm.toolName === "run_command" && pendingConfirm.commandPrefix) {
    opts.push({
      key: "p",
      action: "always_prefix",
      label: `[P] ALLOW '${pendingConfirm.commandPrefix}'`,
      desc: `Izinkan perintah berawalan '${pendingConfirm.commandPrefix}' di sesi ini`,
      color: () => theme.cyan,
      pill: () => theme.pillBlue,
    });
  }
  opts.push(CONFIRM_OPTIONS[3]);
  if (supportsDiff) {
    const expanded = Boolean(pendingConfirm.showFullDiff);
    opts.push({
      key: "d",
      action: "toggle_diff",
      label: expanded ? "[D] RINGKAS DIFF" : "[D] DIFF PENUH",
      desc: expanded
        ? "Kembali ke preview diff ringkas"
        : "Perluas seluruh baris perubahan file di timeline",
      color: () => theme.cyan,
      pill: () => theme.pillBlue,
    });
  }
  return opts;
}

export const SLASH_COMMANDS = [
  { cmd: "/model", desc: "Ganti model aktif / buka Model Picker (Ctrl+P)", args: "<id|alias>" },
  { cmd: "/sessions", desc: "Lanjutkan atau hapus sesi percakapan tersimpan", args: "[delete <id>|clear]" },
  { cmd: "/new", desc: "Mulai sesi baru & reset konteks percakapan", args: "" },
  { cmd: "/plan", desc: "Toggle mode PLAN (read-only: susun rencana tanpa edit file)", args: "" },
  { cmd: "/undo", desc: "Batalkan edit file terakhir oleh agent", args: "" },
  { cmd: "/compact", desc: "Ringkas riwayat chat panjang via LLM (hemat token)", args: "[fokus]" },
  { cmd: "/diff", desc: "Lihat git diff workspace di TUI (bisa klik dropdown)", args: "[staged|file]" },
  { cmd: "/workspace", desc: "Pindah folder workspace (Ctrl+O / picker)", args: "<path>" },
  { cmd: "/help", desc: "Tampilkan panduan shortcut & perintah", args: "" },
  { cmd: "/local", desc: "Pakai AI lokal (Ollama, LM Studio, llama.cpp, vLLM) tanpa API key", args: "[ollama|lmstudio|url|off]" },
  { cmd: "/commit", desc: "Stage & commit perubahan (auto-generate pesan bila kosong)", args: "[pesan]" },
  { cmd: "/rewind", desc: "Batalkan seluruh perubahan file pada giliran terakhir", args: "" },
  { cmd: "/auto", desc: "Toggle mode SAFE vs AUTO-APPROVE", args: "" },
  { cmd: "/attach", desc: "Lampirkan foto/gambar (bisa dari folder luar workspace)", args: "<path|clear>" },
  { cmd: "/open", desc: "Buka gambar terakhir di generated-images/ (atau path file) di viewer OS", args: "[path]" },
  { cmd: "/copy", desc: "Salin jawaban/kode terakhir ke clipboard (Ctrl+Y)", args: "[code]" },
  { cmd: "/find", desc: "Cari teks di timeline & lompat ke hasil (Ctrl+F)", args: "<teks>" },
  { cmd: "/tokens", desc: "Lihat detail pemakaian token & estimasi biaya IDR sesi", args: "" },
  { cmd: "/context", desc: "Lihat / atur batas konteks & auto-compact (default 200K)", args: "[200k|85%|on|off|reset]" },
  { cmd: "/theme", desc: "Ganti tema warna TUI (Obsidian, OpenCode, GitHub, Tokyo, dll.)", args: "<nama>" },
  { cmd: "/icons", desc: "Toggle / ganti mode ikon TUI (unicode / nerd)", args: "<unicode|nerd>" },
  { cmd: "/thinking", desc: "Toggle tampilan reasoning/thinking model", args: "" },
  { cmd: "/sidebar", desc: "Tampilkan/sembunyikan sidebar kanan (Ctrl+B)", args: "" },
  { cmd: "/mouse", desc: "Toggle scroll mouse & drag slider vs select/paste normal", args: "" },
  { cmd: "/verbose", desc: "Toggle mode detail (latency, args & output tool)", args: "" },
  { cmd: "/collapse", desc: "Ringkas/buka blok thinking & output tool", args: "" },
  { cmd: "/trajectory", desc: "Buka Trajectory Inspector & lompat langkah (Ctrl+T)", args: "" },
  { cmd: "/mcp", desc: "Lihat status server & tool MCP (atau /mcp reload|trust)", args: "[reload|trust]" },
  { cmd: "/init", desc: "Analisis repo dengan AI & buat/perbarui AGENTS.md", args: "[--force|catatan]" },
  { cmd: "/memory", desc: "Lihat, hapus, atau toggle memori persisten otomatis", args: "[on|off|del|clear]" },
  { cmd: "/remember", desc: "Simpan catatan/preferensi ke memori lokal (lintas sesi)", args: "[global] <catatan>" },
  { cmd: "/cd", desc: "Pindah cepat ke folder lain (cth: /cd ..)", args: "<path>" },
  { cmd: "/clear", desc: "Bersihkan layar chat (konteks percakapan tetap aktif)", args: "" },
  { cmd: "/exit", desc: "Keluar dari Agentik Code", args: "" },
];

// Official AGENTIK Executive Command Center 2-line Gold-to-Amber Crest (compact fallback)
export const CREST_TOP = " ▄▀█ █▀▀ █▀▀ █▄ █ ▀█▀ █ █▄▀ ";
export const CREST_BOT = " █▀█ █▄█ ██▄ █ ▀█  █  █ █ █ ";

// Large 6-line Shadow 3D Bold AGENTIK Crest (61 cols wide)
export const CREST_LARGE = Object.freeze([
  " █████╗   ██████╗  ███████╗ ███╗   ██╗ ████████╗ ██╗ ██╗  ██╗",
  "██╔══██╗ ██╔════╝  ██╔════╝ ████╗  ██║ ╚══██╔══╝ ██║ ██║ ██╔╝",
  "███████║ ██║  ███╗ █████╗   ██╔██╗ ██║    ██║    ██║ █████╔╝ ",
  "██╔══██║ ██║   ██║ ██╔══╝   ██║╚██╗██║    ██║    ██║ ██╔═██╗ ",
  "██║  ██║ ╚██████╔╝ ███████╗ ██║ ╚████║    ██║    ██║ ██║  ██╗",
  "╚═╝  ╚═╝  ╚═════╝  ╚══════╝ ╚═╝  ╚═══╝    ╚═╝    ╚═╝ ╚═╝  ╚═╝",
]);

export function formatTokens(n) {
  if (!n) return "0";
  if (n >= 1000000) return `${(n / 1000000).toFixed(1)}M`;
  if (n >= 1000) return `${(n / 1000).toFixed(1)}k`;
  return String(n);
}

export function formatElapsed(sec) {
  const s = Math.max(0, Math.floor(Number(sec) || 0));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  const r = s % 60;
  if (m < 60) return `${m}m ${String(r).padStart(2, "0")}s`;
  const hr = Math.floor(m / 60);
  const rm = m % 60;
  return `${hr}h ${String(rm).padStart(2, "0")}m ${String(r).padStart(2, "0")}s`;
}

/**
 * Resolve the maximum context window (in tokens) for a given model ID.
 */
export function getModelContextLimit(modelId) {
  const id = String(modelId || "").trim().toLowerCase();
  const matched = VERIFIED_MODELS.find((m) => m.id.toLowerCase() === id);
  if (matched?.context) {
    const ctxStr = String(matched.context).trim().toUpperCase();
    const mMatch = ctxStr.match(/^(\d+(?:\.\d+)?)M$/);
    if (mMatch) return Math.round(Number(mMatch[1]) * 1_000_000);
    const kMatch = ctxStr.match(/^(\d+(?:\.\d+)?)K$/);
    if (kMatch) return Math.round(Number(kMatch[1]) * 1_000);
  }
  if (id.includes("gemini") || id.includes("deepseek") || id.includes("glm")) {
    return 1_000_000;
  }
  return 200_000;
}

/**
 * Build a structured chronological trajectory outline from `state.timeline`.
 */
export function buildTrajectoryItems(timeline) {
  if (!Array.isArray(timeline)) return [];
  const items = [];
  let turn = 0;

  for (let i = 0; i < timeline.length; i++) {
    const entry = timeline[i];
    if (!entry) continue;

    if (entry.kind === "user") {
      turn++;
      const firstLine = String(entry.text || "").split(/\r?\n/)[0].trim();
      items.push({
        timelineIndex: i,
        turn,
        kind: "turn",
        icon: "■",
        label: `Turn ${turn}: ${firstLine || "(prompt)"}`,
        status: "ok",
        durationMs: null,
        detail: String(entry.text || ""),
      });
    } else if (entry.kind === "assistant") {
      if (entry.reasoning) {
        items.push({
          timelineIndex: i,
          turn,
          kind: "thinking",
          icon: "◈",
          label: `Thinking (${entry.reasoning.length} chr)`,
          status: "ok",
          durationMs: entry.telemetry?.durationMs ?? null,
          detail: String(entry.reasoning),
        });
      }
      if (entry.text) {
        const firstLine = String(entry.text).split(/\r?\n/).find((l) => l.trim()) || "";
        items.push({
          timelineIndex: i,
          turn,
          kind: "assistant",
          icon: "◆",
          label: `Assistant: ${firstLine.trim()}`,
          status: "ok",
          durationMs: entry.telemetry?.durationMs ?? null,
          detail: String(entry.text),
        });
      }
    } else if (entry.kind === "tool") {
      let icon = "✗";
      if (entry.status === "ok") icon = "✓";
      else if (entry.status === "running") icon = "…";
      else if (entry.status === "confirm") icon = "?";
      else if (entry.status === "declined" || entry.status === "aborted") icon = "⊘";

      const argsLine = entry.args ? `args: ${JSON.stringify(entry.args)}` : "";
      const outputText = entry.fullPreview || entry.preview || "";
      const detail = [argsLine, outputText].filter(Boolean).join("\n\n") || `(status: ${entry.status})`;
      items.push({
        timelineIndex: i,
        turn,
        kind: "tool",
        icon,
        label: entry.summary || entry.name || "tool",
        status: entry.status || "ok",
        durationMs: typeof entry.durationMs === "number" ? entry.durationMs : null,
        detail,
      });
    }
  }

  return items;
}
export function getSlashSuggestions(input) {
  if (!input.startsWith("/") || input.includes("\n")) return [];
  const firstToken = input.split(/\s+/)[0].toLowerCase();
  if (input.includes(" ")) return [];
  return SLASH_COMMANDS.filter((item) => item.cmd.startsWith(firstToken));
}

export const MAX_SLASH_SUGGESTIONS = 10;

export function resolveSlashEnter(input, slashIdx = 0) {
  const suggestions = getSlashSuggestions(input);
  if (suggestions.length === 0) return input;
  const shownCount = Math.min(suggestions.length, MAX_SLASH_SUGGESTIONS);
  const pick = suggestions[((slashIdx % shownCount) + shownCount) % shownCount];
  return pick ? pick.cmd : input;
}

export function getAtMentionContext(input, cursor) {
  const before = String(input || "").slice(0, cursor);
  const match = before.match(/(?:^|\s)@([A-Za-z0-9_./\\-]*)$/);
  if (!match) return null;
  const query = match[1].replace(/\\/g, "/");
  const start = before.length - query.length - 1; // index of '@'
  return { query, start, end: cursor };
}

export function getFileSuggestions(state) {
  if (state.modal || state.pendingConfirm) return { ctx: null, items: [] };
  const ctx = getAtMentionContext(state.input, state.cursor);
  if (!ctx) return { ctx: null, items: [] };
  const files = Array.isArray(state.workspaceFiles) ? state.workspaceFiles : [];
  const q = ctx.query.toLowerCase();
  const matched = q
    ? files.filter((f) => f.toLowerCase().includes(q))
    : files;
  return { ctx, items: matched.slice(0, 6) };
}

/**
 * Extract the latest assistant response (or its last fenced code block when mode === "code")
 * for /copy and Ctrl+Y.
 */
export function extractCopyTarget(timeline, mode = "all") {
  if (!Array.isArray(timeline)) return null;
  for (let i = timeline.length - 1; i >= 0; i--) {
    const entry = timeline[i];
    if (entry?.kind === "assistant" && entry.text && entry.text.trim()) {
      if (mode === "code") {
        const blocks = [...entry.text.matchAll(/```[^\n]*\r?\n([\s\S]*?)```/g)];
        if (blocks.length > 0) {
          return { text: blocks[blocks.length - 1][1].replace(/\r?\n$/, ""), kind: "code" };
        }
      }
      return { text: entry.text.trim(), kind: "assistant" };
    }
  }
  return null;
}

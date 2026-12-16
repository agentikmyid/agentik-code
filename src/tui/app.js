import { execSync, spawn } from "node:child_process";
import { basename, dirname } from "node:path";
import { buildSystemPrompt, readGitBranch, readGitChangedFiles, runAgentTurn } from "../agent.js";
import { resolveModelAlias, VERIFIED_MODELS, VERSION } from "../config.js";
import {
  appendPromptHistory,
  collectWorkspaceFiles,
  compactConversation,
  createSessionId,
  createUndoManager,
  expandFileMentions,
  listSessions,
  listWorkspaceBrowserEntries,
  loadPromptHistory,
  loadRecentWorkspaces,
  loadSession,
  recordRecentWorkspace,
  resolveWorkspaceTarget,
  saveSession,
} from "../session.js";
import { checkForUpdates, formatUpdateNotice } from "../update.js";
import { createInputParser } from "./input.js";
import {
  padVisible,
  renderMarkdownLines,
  theme,
  truncateVisible,
  visibleWidth,
  wrapPlainText,
} from "./text.js";

const SPINNER_FRAMES = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];

const CONFIRM_OPTIONS = [
  { key: "y", action: "allow", label: "[Y] IZINKAN", desc: "Izinkan aksi ini sekali saja", color: () => theme.emerald, pill: () => theme.pillOk },
  { key: "n", action: "deny", label: "[N] TOLAK", desc: "Tolak aksi ini & minta cara lain", color: () => theme.rose, pill: () => theme.pillDown },
  { key: "a", action: "always", label: "[A] ALWAYS (SESI)", desc: "Aktifkan AUTO-APPROVE sampai sesi selesai", color: () => theme.goldBright, pill: () => theme.pillGold },
  { key: "esc", action: "cancel", label: "[ESC] BATAL", desc: "Hentikan seluruh giliran agent saat ini", color: () => theme.muted, pill: () => theme.pillDark },
];

const SLASH_COMMANDS = [
  { cmd: "/model", desc: "Ganti model aktif / buka Model Picker (Ctrl+P)", args: "<id|alias>" },
  { cmd: "/workspace", desc: "Pindah folder workspace (Ctrl+O / picker)", args: "<path>" },
  { cmd: "/cd", desc: "Pindah cepat ke folder lain (cth: /cd ..)", args: "<path>" },
  { cmd: "/sessions", desc: "Lanjutkan sesi percakapan sebelumnya", args: "" },
  { cmd: "/undo", desc: "Batalkan edit file terakhir oleh agent", args: "" },
  { cmd: "/compact", desc: "Ringkas riwayat chat panjang (hemat token)", args: "" },
  { cmd: "/verbose", desc: "Toggle mode detail (latency, args & output tool)", args: "" },
  { cmd: "/sidebar", desc: "Tampilkan/sembunyikan sidebar kanan (Ctrl+B)", args: "" },
  { cmd: "/auto", desc: "Toggle mode SAFE vs AUTO-APPROVE", args: "" },
  { cmd: "/thinking", desc: "Toggle tampilan reasoning/thinking model", args: "" },
  { cmd: "/diff", desc: "Lihat ringkasan git diff workspace", args: "" },
  { cmd: "/tokens", desc: "Lihat detail pemakaian token sesi", args: "" },
  { cmd: "/clear", desc: "Reset percakapan sesi ini", args: "" },
  { cmd: "/update", desc: "Cek versi terbaru Agentik Code di npm", args: "" },
  { cmd: "/help", desc: "Tampilkan panduan shortcut & perintah", args: "" },
  { cmd: "/exit", desc: "Keluar dari Agentik Code", args: "" },
];

// Official AGENTIK Executive Command Center 2-line Gold-to-Amber Crest
const CREST_TOP = " ▄▀█ █▀▀ █▀▀ █▄ █ ▀█▀ █ █▄▀ ";
const CREST_BOT = " █▀█ █▄█ ██▄ █ ▀█  █  █ █ █ ";

function formatTokens(n) {
  if (!n) return "0";
  if (n >= 1000000) return `${(n / 1000000).toFixed(1)}M`;
  if (n >= 1000) return `${(n / 1000).toFixed(1)}k`;
  return String(n);
}

export function getSlashSuggestions(input) {
  if (!input.startsWith("/") || input.includes("\n")) return [];
  const firstToken = input.split(/\s+/)[0].toLowerCase();
  if (input.includes(" ")) return [];
  return SLASH_COMMANDS.filter((item) => item.cmd.startsWith(firstToken));
}

export function resolveSlashEnter(input, slashIdx = 0) {
  const suggestions = getSlashSuggestions(input);
  if (suggestions.length === 0) return input;
  const shownCount = Math.min(suggestions.length, 6);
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

function getFileSuggestions(state) {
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
 * Match Agentik Executive Command Center console font (Consolas 20) & UTF-8 on classic Windows conhost.
 * Windows Terminal / VS Code terminals already manage font & UTF-8 natively and respect OSC 11/10.
 */
function applyClassicWindowsConsoleFont() {
  if (process.platform !== "win32") return;
  if (process.env.WT_SESSION || process.env.TERM_PROGRAM) return;
  try {
    const psScript = [
      "$code = @'",
      "using System;",
      "using System.Runtime.InteropServices;",
      "public class AcodeFont {",
      "  [StructLayout(LayoutKind.Sequential)] public struct COORD { public short X; public short Y; }",
      "  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)] public struct CONSOLE_FONT_INFOEX {",
      "    public uint cbSize; public uint nFont; public COORD dwFontSize; public uint FontFamily; public uint FontWeight;",
      "    [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 32)] public string FaceName;",
      "  }",
      "  [DllImport(\"kernel32.dll\")] public static extern IntPtr GetStdHandle(int nStdHandle);",
      "  [DllImport(\"kernel32.dll\")] public static extern bool SetConsoleOutputCP(uint wCodePageID);",
      "  [DllImport(\"kernel32.dll\")] public static extern bool SetConsoleCP(uint wCodePageID);",
      "  [DllImport(\"kernel32.dll\", CharSet = CharSet.Unicode)] public static extern bool SetCurrentConsoleFontEx(IntPtr h, bool max, ref CONSOLE_FONT_INFOEX info);",
      "  public static void Apply() {",
      "    SetConsoleOutputCP(65001); SetConsoleCP(65001);",
      "    var f = new CONSOLE_FONT_INFOEX(); f.cbSize = (uint)Marshal.SizeOf(f);",
      "    f.dwFontSize.X = 0; f.dwFontSize.Y = 20; f.FontFamily = 54; f.FontWeight = 400; f.FaceName = \"Consolas\";",
      "    SetCurrentConsoleFontEx(GetStdHandle(-11), false, ref f);",
      "  }",
      "}",
      "'@",
      "Add-Type -TypeDefinition $code -ErrorAction SilentlyContinue; [AcodeFont]::Apply()",
    ].join("\n");
    const child = spawn("powershell", ["-NoProfile", "-NonInteractive", "-Command", psScript], {
      stdio: "ignore",
      windowsHide: true,
    });
    child.unref();
  } catch {
    // ignore on restricted environments
  }
}

function makeBoxTop(title, rightTag, boxWidth, borderColor = theme.border) {
  const inner = Math.max(boxWidth - 2, 4);
  if (!title && !rightTag) {
    return `${borderColor}┌${"─".repeat(inner)}┐${theme.reset}`;
  }
  const leftPart = title ? ` ■ ${title} ` : "";
  const rightPart = rightTag ? ` ${rightTag} ` : "";
  const fillLen = Math.max(inner - visibleWidth(leftPart) - visibleWidth(rightPart) - 2, 1);
  return (
    `${borderColor}┌─${theme.reset}` +
    (leftPart ? `${theme.bold}${theme.gold}${leftPart}${theme.reset}` : "") +
    `${borderColor}${"─".repeat(fillLen)}${theme.reset}` +
    (rightPart ? `${theme.muted}${rightPart}${theme.reset}` : "") +
    `${borderColor}─┐${theme.reset}`
  );
}

function makeBoxSep(boxWidth, borderColor = theme.border) {
  return `${borderColor}├${"─".repeat(Math.max(boxWidth - 2, 4))}┤${theme.reset}`;
}

function makeBoxBot(boxWidth, borderColor = theme.border) {
  return `${borderColor}└${"─".repeat(Math.max(boxWidth - 2, 4))}┘${theme.reset}`;
}

function makeBoxRow(content, boxWidth, borderColor = theme.border, bgColor = "") {
  const inner = Math.max(boxWidth - 4, 2);
  if (bgColor) {
    return `${borderColor}│${theme.reset}${bgColor} ${padVisible(content, inner, bgColor)} ${theme.reset}${borderColor}│${theme.reset}`;
  }
  return `${borderColor}│${theme.reset} ${padVisible(content, inner)} ${borderColor}│${theme.reset}`;
}

function renderWelcomeLines(state, width, height) {
  const lines = [];
  const boxWidth = Math.min(Math.max(width - 4, 40), 98);
  const leftPad = " ".repeat(Math.max(Math.floor((width - boxWidth) / 2), 0));
  const dirLabel = state.gitBranch
    ? `${state.workspaceName} (${state.gitBranch})`
    : state.workspaceName;

  // 1. Official AGENTIK Executive Command Center Gold Crest Box
  lines.push(`${leftPad}${makeBoxTop("", "", boxWidth, theme.borderGold)}`);
  if (boxWidth >= 80) {
    const sub1 = "A U T O N O M O U S   C O D I N G   A G E N T";
    const sub2 = `agentik.my.id  ·  api.agentik.my.id  ·  v${VERSION}`;
    lines.push(
      `${leftPad}${makeBoxRow(
        `${theme.bold}${theme.goldBright}${CREST_TOP}${theme.reset}   ${theme.bold}${theme.platinum}${sub1}${theme.reset}`,
        boxWidth,
        theme.borderGold
      )}`
    );
    lines.push(
      `${leftPad}${makeBoxRow(
        `${theme.bold}${theme.amber}${CREST_BOT}${theme.reset}   ${theme.muted}${sub2}${theme.reset}`,
        boxWidth,
        theme.borderGold
      )}`
    );
  } else if (boxWidth >= 58) {
    const sub1 = "A G E N T I K   C O D E";
    const sub2 = `agentik.my.id  ·  v${VERSION}`;
    lines.push(
      `${leftPad}${makeBoxRow(
        `${theme.bold}${theme.goldBright}${CREST_TOP}${theme.reset}  ${theme.bold}${theme.platinum}${sub1}${theme.reset}`,
        boxWidth,
        theme.borderGold
      )}`
    );
    lines.push(
      `${leftPad}${makeBoxRow(
        `${theme.bold}${theme.amber}${CREST_BOT}${theme.reset}  ${theme.muted}${sub2}${theme.reset}`,
        boxWidth,
        theme.borderGold
      )}`
    );
  } else {
    lines.push(
      `${leftPad}${makeBoxRow(
        `${theme.bold}${theme.goldBright}■ AGENTIK CODE${theme.reset}  ${theme.muted}v${VERSION}  ·  agentik.my.id${theme.reset}`,
        boxWidth,
        theme.borderGold
      )}`
    );
  }
  lines.push(`${leftPad}${makeBoxBot(boxWidth, theme.borderGold)}`);
  lines.push("");

  // 2. Session Telemetry Strip + Command Deck (Executive Command Center style)
  lines.push(`${leftPad}${makeBoxTop("CODING WORKSPACE", "READY · QRIS GATEWAY", boxWidth, theme.border)}`);

  const modePill = state.config.autoApprove
    ? `${theme.pillGold} ■ AUTO ${theme.reset}`
    : `${theme.pillOk} ■ SAFE ${theme.reset}`;
  const modelPill = `${theme.pillBlue} ${state.config.model} ${theme.reset}`;
  const strip =
    `${theme.muted}MODEL${theme.reset} ${modelPill}  ${theme.border}│${theme.reset}  ` +
    `${theme.muted}DIR${theme.reset} ${theme.bold}${theme.platinum}${truncateVisible(dirLabel, 24)}${theme.reset}  ${theme.border}│${theme.reset}  ` +
    `${theme.muted}MODE${theme.reset} ${modePill}`;
  lines.push(`${leftPad}${makeBoxRow(strip, boxWidth, theme.border)}`);
  lines.push(`${leftPad}${makeBoxSep(boxWidth, theme.border)}`);

  const inner = boxWidth - 4;
  if (inner >= 72) {
    const colW = Math.floor((inner - 4) / 2);
    const hdr =
      `${padVisible(`${theme.bold}${theme.gold}» NAVIGASI & KONTROL${theme.reset}`, colW)} ${theme.border}│${theme.reset} ` +
      `${padVisible(`${theme.bold}${theme.cyan}» SLASH COMMANDS${theme.reset}`, colW)}`;
    lines.push(`${leftPad}${makeBoxRow(hdr, boxWidth, theme.border)}`);
    lines.push(`${leftPad}${makeBoxSep(boxWidth, theme.border)}`);

    const rows = [
      [
        `${theme.bold}${theme.goldBright}[Ctrl+P]${theme.reset} ${theme.platinum}Model Picker${theme.reset} ${theme.muted}· 8 Model AI${theme.reset}`,
        `${theme.bold}${theme.cyan}[/undo]${theme.reset}      ${theme.platinum}Batalkan edit${theme.reset} ${theme.muted}terakhir${theme.reset}`,
      ],
      [
        `${theme.bold}${theme.goldBright}[Ctrl+O]${theme.reset} ${theme.platinum}Workspace${theme.reset}    ${theme.muted}· /cd <path>${theme.reset}`,
        `${theme.bold}${theme.cyan}[/sessions]${theme.reset}  ${theme.platinum}Lanjut sesi${theme.reset}   ${theme.muted}· /compact${theme.reset}`,
      ],
      [
        `${theme.bold}${theme.goldBright}[@file]${theme.reset}  ${theme.platinum}Lampirkan${theme.reset}    ${theme.muted}· Ctrl+J newline${theme.reset}`,
        `${theme.bold}${theme.cyan}[/verbose]${theme.reset}   ${theme.platinum}Mode detail${theme.reset}   ${theme.muted}· /auto${theme.reset}`,
      ],
      [
        `${theme.bold}${theme.goldBright}[Ctrl+C]${theme.reset} ${theme.platinum}Batalkan${theme.reset}     ${theme.muted}· 2x Keluar${theme.reset}`,
        `${theme.bold}${theme.violet}[/help]${theme.reset}      ${theme.platinum}Panduan${theme.reset}       ${theme.muted}· /clear${theme.reset}`,
      ],
    ];
    for (const [l, r] of rows) {
      const row = `${padVisible(l, colW)} ${theme.border}│${theme.reset} ${padVisible(r, colW)}`;
      lines.push(`${leftPad}${makeBoxRow(row, boxWidth, theme.border)}`);
    }
    lines.push(`${leftPad}${makeBoxSep(boxWidth, theme.border)}`);
    lines.push(
      `${leftPad}${makeBoxRow(
        `${theme.bold}${theme.emerald}» COBA KETIK:${theme.reset} ${theme.silver}"Jelaskan isi project ini"  ·  "Cari bug di @src/..."  ·  "Tambahkan unit test"${theme.reset}`,
        boxWidth,
        theme.border
      )}`
    );
  } else {
    lines.push(
      `${leftPad}${makeBoxRow(
        `${theme.bold}${theme.goldBright}[Ctrl+P]${theme.reset} ${theme.muted}Models · ${theme.bold}${theme.cyan}[@file]${theme.reset} ${theme.muted}Lampirkan · ${theme.bold}${theme.emerald}[/undo]${theme.reset} ${theme.muted}Batal edit · ${theme.bold}${theme.violet}[/help]${theme.reset}`,
        boxWidth,
        theme.border
      )}`
    );
  }

  lines.push(`${leftPad}${makeBoxBot(boxWidth, theme.border)}`);

  const topSpace = Math.max(Math.floor((height - lines.length) / 2), 1);
  return [...Array(topSpace).fill(""), ...lines];
}

function renderTimelineLines(state, width) {
  const lines = [""];
  const contentWidth = Math.max(width - 4, 20);

  for (const entry of state.timeline) {
    if (entry.kind === "user") {
      const wrapped = wrapPlainText(entry.text, Math.max(contentWidth - 4, 12));
      const attachTag =
        entry.attached?.length > 0
          ? `  ${theme.cyan}${entry.attached.map((f) => `@${f}`).join(" ")}${theme.reset}`
          : "";
      lines.push(
        ` ${theme.gold}┃${theme.reset} ${padVisible(`${theme.bold}${theme.goldBright}■ YOU${theme.reset}${attachTag}`, contentWidth - 2, theme.bgUser)}`
      );
      for (const wl of wrapped) {
        lines.push(
          ` ${theme.gold}┃${theme.reset} ${padVisible(`${theme.platinum}${wl}`, contentWidth - 2, theme.bgUser)}`
        );
      }
      lines.push("");
      continue;
    }

    if (entry.kind === "system") {
      const color =
        entry.level === "error"
          ? theme.rose
          : entry.level === "warn"
            ? theme.goldBright
            : entry.level === "success"
              ? theme.emerald
              : theme.muted;
      const wrapped = wrapPlainText(entry.text, Math.max(contentWidth - 4, 12));
      for (const wl of wrapped) {
        lines.push(`  ${color}${wl}${theme.reset}`);
      }
      lines.push("");
      continue;
    }

    if (entry.kind === "assistant") {
      if (entry.reasoning && state.config.showThinking !== false) {
        lines.push(`  ${theme.bold}${theme.violet}■ THINKING${theme.reset}`);
        const thinkLines = wrapPlainText(entry.reasoning, Math.max(contentWidth - 4, 12));
        for (const tl of thinkLines) {
          lines.push(`  ${theme.border}│${theme.reset} ${theme.muted}${theme.italic}${tl}${theme.reset}`);
        }
        lines.push("");
      }

      if (entry.text) {
        const mdLines = renderMarkdownLines(entry.text, contentWidth);
        for (const ml of mdLines) {
          lines.push(`  ${ml}`);
        }
        lines.push("");
      }

      if (state.config.verbose && entry.telemetry) {
        const t = entry.telemetry;
        const tokStr = t.usage
          ? ` · +${formatTokens(t.usage.prompt_tokens || 0)} in / +${formatTokens(t.usage.completion_tokens || 0)} out`
          : "";
        lines.push(
          `  ${theme.muted}· step ${t.step || 1} · ${t.model || state.config.model} · ${t.durationMs ?? 0} ms${tokStr}${theme.reset}`
        );
        lines.push("");
      }
      continue;
    }

    if (entry.kind === "tool") {
      const verbose = Boolean(state.config.verbose);
      let badge;
      let frameBorder = theme.border;
      if (entry.status === "running") {
        const frame = SPINNER_FRAMES[state.spinnerFrame % SPINNER_FRAMES.length];
        badge = `${theme.goldBright}${frame}${theme.reset}`;
        frameBorder = theme.borderGold;
      } else if (entry.status === "confirm") {
        badge = `${theme.goldBright}?${theme.reset}`;
        frameBorder = theme.borderGold;
      } else if (entry.status === "ok") {
        badge = `${theme.emerald}✓${theme.reset}`;
      } else if (entry.status === "declined" || entry.status === "aborted") {
        badge = `${theme.gold}⏭${theme.reset}`;
      } else {
        badge = `${theme.rose}✗${theme.reset}`;
      }

      const durTag =
        verbose && typeof entry.durationMs === "number"
          ? ` ${theme.muted}(${entry.durationMs} ms)${theme.reset}`
          : "";
      const headerLabel = ` ${badge} ${theme.bold}${theme.platinum}${entry.summary}${theme.reset}${durTag} `;
      const topBarLen = Math.max(contentWidth - visibleWidth(headerLabel) - 2, 2);
      lines.push(
        `  ${frameBorder}┌─${headerLabel}${frameBorder}${"─".repeat(topBarLen)}${theme.reset}`
      );

      if (verbose && entry.args && Object.keys(entry.args).length > 0) {
        const argsStr = JSON.stringify(entry.args);
        const argsWrapped = wrapPlainText(`args: ${argsStr.slice(0, 400)}`, Math.max(contentWidth - 4, 10));
        for (const al of argsWrapped.slice(0, 4)) {
          lines.push(`  ${frameBorder}│${theme.reset} ${theme.cyan}${al}${theme.reset}`);
        }
      }

      const showEditDiff =
        entry.name === "edit_file" && entry.args?.target && entry.args?.replacement !== undefined;
      const showWriteDiff =
        entry.name === "write_file" &&
        typeof entry.previousContent === "string" &&
        typeof entry.args?.content === "string";

      if (showEditDiff || showWriteDiff) {
        const oldLines = String(showEditDiff ? entry.args.target : entry.previousContent).split(/\r?\n/);
        const newLines = String(showEditDiff ? entry.args.replacement : entry.args.content).split(/\r?\n/);
        const maxDiff = verbose ? 40 : showEditDiff ? 12 : 6;
        for (const l of oldLines.slice(0, maxDiff)) {
          lines.push(
            `  ${frameBorder}│${theme.reset} ${theme.rose}- ${truncateVisible(l, Math.max(contentWidth - 6, 10))}${theme.reset}`
          );
        }
        if (oldLines.length > maxDiff) {
          lines.push(`  ${frameBorder}│${theme.reset} ${theme.muted}  … (${oldLines.length - maxDiff} baris lama lainnya)${theme.reset}`);
        }
        for (const l of newLines.slice(0, maxDiff)) {
          lines.push(
            `  ${frameBorder}│${theme.reset} ${theme.emerald}+ ${truncateVisible(l, Math.max(contentWidth - 6, 10))}${theme.reset}`
          );
        }
        if (newLines.length > maxDiff) {
          lines.push(`  ${frameBorder}│${theme.reset} ${theme.muted}  … (${newLines.length - maxDiff} baris baru lainnya)${theme.reset}`);
        }
      }

      const outputSource = verbose && entry.fullPreview ? entry.fullPreview : entry.preview;
      if (outputSource) {
        const maxOutLines = verbose ? 28 : 6;
        const prevLines = outputSource.split(/\r?\n/);
        for (const pl of prevLines.slice(0, maxOutLines)) {
          const color = entry.status === "error" ? theme.rose : theme.muted;
          lines.push(
            `  ${frameBorder}│${theme.reset} ${color}${truncateVisible(pl, Math.max(contentWidth - 4, 10))}${theme.reset}`
          );
        }
        if (prevLines.length > maxOutLines) {
          lines.push(
            `  ${frameBorder}│${theme.reset} ${theme.muted}  … (+${prevLines.length - maxOutLines} baris lagi${verbose ? "" : " · ketik /verbose untuk detail"})${theme.reset}`
          );
        }
      } else if (entry.status === "confirm") {
        lines.push(`  ${frameBorder}│${theme.reset} ${theme.goldBright}Menunggu konfirmasi [Y] Izinkan · [N] Tolak · [A] Always…${theme.reset}`);
      } else if (entry.status === "declined") {
        lines.push(`  ${frameBorder}│${theme.reset} ${theme.gold}Ditolak oleh user.${theme.reset}`);
      } else if (entry.status === "aborted") {
        lines.push(`  ${frameBorder}│${theme.reset} ${theme.gold}Dibatalkan (Ctrl+C).${theme.reset}`);
      }

      lines.push(`  ${frameBorder}└${"─".repeat(Math.max(contentWidth - 1, 2))}${theme.reset}`);
      lines.push("");
    }
  }

  if (state.busy && state.statusText) {
    const frame = SPINNER_FRAMES[state.spinnerFrame % SPINNER_FRAMES.length];
    const elapsed = state.busyStartedAt
      ? ` (${((Date.now() - state.busyStartedAt) / 1000).toFixed(1)}s)`
      : "";
    lines.push(
      `  ${theme.goldBright}${frame}${theme.reset} ${theme.silver}${state.statusText}${theme.muted}${elapsed}${theme.reset}`
    );
    lines.push("");
  }

  return lines;
}

function buildComposerVisual(input, cursorIndex, innerWidth, maxVisibleRows = 5) {
  const width = Math.max(innerWidth, 10);
  const lines = [];
  let cursorRow = 0;
  let cursorCol = 0;

  let lineText = "";
  let lineWidth = 0;

  for (let i = 0; i <= input.length; i++) {
    if (i === cursorIndex) {
      cursorRow = lines.length;
      cursorCol = lineWidth;
    }
    if (i === input.length) break;

    const ch = input[i];
    if (ch === "\n") {
      lines.push(lineText);
      lineText = "";
      lineWidth = 0;
      continue;
    }

    const w = visibleWidth(ch);
    if (lineWidth + w >= width) {
      lines.push(lineText);
      lineText = ch;
      lineWidth = w;
    } else {
      lineText += ch;
      lineWidth += w;
    }
  }
  lines.push(lineText);

  let startRow = 0;
  if (lines.length > maxVisibleRows) {
    startRow = Math.max(0, Math.min(cursorRow - maxVisibleRows + 1, lines.length - maxVisibleRows));
    if (cursorRow < startRow) startRow = cursorRow;
  }

  return {
    visibleLines: lines.slice(startRow, startRow + maxVisibleRows),
    cursorRowOffset: cursorRow - startRow,
    cursorCol,
    totalLines: lines.length,
  };
}

function overlayModal(screenLines, cols, rows, title, bodyLines, footerHint) {
  const modalWidth = Math.min(Math.max(cols - 8, 46), 88);
  const innerWidth = modalWidth - 4;
  const maxBody = Math.max(rows - 8, 6);
  const clippedBody = bodyLines.slice(0, maxBody);
  const modalHeight = clippedBody.length + 4;

  const startRow = Math.max(Math.floor((rows - modalHeight) / 2), 1);
  const startCol = Math.max(Math.floor((cols - modalWidth) / 2), 0);
  const leftPad = " ".repeat(startCol);

  const modalLines = [
    `${leftPad}${theme.bgCard}${makeBoxTop(title, "ESC TUTUP", modalWidth, theme.borderGold)}`,
  ];

  for (const bl of clippedBody) {
    modalLines.push(`${leftPad}${makeBoxRow(bl, modalWidth, theme.borderGold, theme.bgCard)}`);
  }

  modalLines.push(
    `${leftPad}${makeBoxRow(`${theme.muted}${footerHint}`, modalWidth, theme.borderGold, theme.bgCard)}`
  );
  modalLines.push(`${leftPad}${theme.bgCard}${makeBoxBot(modalWidth, theme.borderGold)}`);

  for (let i = 0; i < modalLines.length; i++) {
    const r = startRow + i;
    if (r >= 1 && r < screenLines.length - 1) {
      screenLines[r] = modalLines[i];
    }
  }
}

function renderSidebarLines(state, sidebarWidth, bodyHeight) {
  const inner = Math.max(sidebarWidth - 2, 10);
  const bg = theme.bgCard;
  const rows = [];

  const pushRow = (text = "") => {
    rows.push(padVisible(` ${text}`, sidebarWidth, bg));
  };
  const pushSep = () => {
    rows.push(padVisible(` ${theme.border}${"─".repeat(inner)}`, sidebarWidth, bg));
  };

  // Section 1: Session Telemetry
  pushRow(`${theme.bold}${theme.gold}■ SESSION${theme.reset}`);
  const modelShort = truncateVisible(state.config.model || "-", inner - 8);
  pushRow(`${theme.muted}Model  ${theme.reset}${bg}${theme.cyan}${modelShort}${theme.reset}`);
  const modeTxt = state.config.autoApprove
    ? `${theme.bold}${theme.goldBright}AUTO${theme.reset}`
    : `${theme.bold}${theme.emerald}SAFE${theme.reset}`;
  const vTxt = state.config.verbose ? ` ${theme.gold}· VERBOSE${theme.reset}` : "";
  pushRow(`${theme.muted}Mode   ${theme.reset}${bg}${modeTxt}${bg}${vTxt}`);
  pushRow(
    `${theme.muted}Tokens ${theme.reset}${bg}${theme.platinum}${formatTokens(state.usageTotals.total)}${theme.reset}${bg}${theme.muted} (${formatTokens(state.usageTotals.prompt)}/${formatTokens(state.usageTotals.completion)})${theme.reset}`
  );

  // Context usage meter (1M context window rough gauge + message count)
  const usedPct = Math.min(Math.round(((state.usageTotals.total || 0) / 200000) * 100), 100);
  const barTotal = 10;
  const filled = Math.min(Math.max(Math.round((usedPct / 100) * barTotal), state.timeline.length > 0 ? 1 : 0), barTotal);
  const barColor = usedPct >= 75 ? theme.rose : usedPct >= 45 ? theme.gold : theme.emerald;
  const bar = `${barColor}${"█".repeat(filled)}${theme.muted}${"░".repeat(barTotal - filled)}${theme.reset}`;
  pushRow(`${theme.muted}Ctx    ${theme.reset}${bg}${bar}${bg} ${theme.muted}${usedPct}%${theme.reset}`);

  pushSep();

  // Section 2: Workspace
  pushRow(`${theme.bold}${theme.gold}■ WORKSPACE${theme.reset}`);
  pushRow(`${theme.muted}Dir    ${theme.reset}${bg}${theme.platinum}${truncateVisible(state.workspaceName || "-", inner - 8)}${theme.reset}`);
  pushRow(
    `${theme.muted}Branch ${theme.reset}${bg}${state.gitBranch ? theme.emerald + truncateVisible(state.gitBranch, inner - 8) : theme.muted + "(no git)"}${theme.reset}`
  );
  const fileCount = Array.isArray(state.workspaceFiles) ? state.workspaceFiles.length : 0;
  pushRow(`${theme.muted}Index  ${theme.reset}${bg}${theme.silver}${fileCount} file${theme.reset}${bg}${theme.muted} (@file)${theme.reset}`);

  pushSep();

  // Section 3: Modified Files (live git status + undo)
  const changed = Array.isArray(state.gitChangedFiles) ? state.gitChangedFiles : [];
  pushRow(
    `${theme.bold}${theme.gold}■ MODIFIED${theme.reset}${bg}${theme.muted} (${changed.length})${theme.reset}`
  );
  if (changed.length === 0) {
    pushRow(`${theme.muted}(clean working tree)${theme.reset}`);
  } else {
    for (const item of changed.slice(0, 5)) {
      const codeColor =
        item.code.includes("D")
          ? theme.rose
          : item.code.includes("?") || item.code.includes("A")
            ? theme.emerald
            : theme.goldBright;
      const codePad = item.code.slice(0, 2).padEnd(2);
      pushRow(
        `${codeColor}${codePad}${theme.reset}${bg} ${theme.silver}${truncateVisible(item.file, inner - 4)}${theme.reset}`
      );
    }
    if (changed.length > 5) {
      pushRow(`${theme.muted}+${changed.length - 5} file lainnya (/diff)${theme.reset}`);
    }
  }
  if (state.undoCount > 0) {
    pushRow(`${theme.emerald}↺ Undo siap: ${state.undoCount} (/undo)${theme.reset}`);
  }

  // Section 4: Quick Keys (only if vertical room remains)
  if (rows.length + 6 <= bodyHeight) {
    pushSep();
    pushRow(`${theme.bold}${theme.gold}■ SHORTCUTS${theme.reset}`);
    pushRow(`${theme.goldBright}Ctrl+P${theme.reset}${bg} ${theme.muted}Model Picker${theme.reset}`);
    pushRow(`${theme.goldBright}Ctrl+O${theme.reset}${bg} ${theme.muted}Workspace${theme.reset}`);
    pushRow(`${theme.goldBright}Ctrl+B${theme.reset}${bg} ${theme.muted}Toggle Sidebar${theme.reset}`);
    pushRow(`${theme.cyan}/undo ${theme.reset}${bg} ${theme.muted}Batal edit${theme.reset}`);
  }

  while (rows.length < bodyHeight) {
    pushRow("");
  }

  return rows.slice(0, bodyHeight);
}

/**
 * Pure full-screen frame builder — returns { frame, cursor, maxScroll }.
 * Styled with AGENTIK Executive Command Center visual language + OpenCode-style Right Sidebar.
 */
export function renderTuiFrame(state, cols = 100, rows = 30) {
  const width = Math.max(cols, 40);
  const height = Math.max(rows, 14);
  const showSidebar = state.sidebarOpen !== false && width >= 104;
  const sidebarWidth = showSidebar ? 30 : 0;
  const mainWidth = showSidebar ? width - sidebarWidth - 1 : width;

  // 1. Top Executive Header Bar with Command Center Pill Badges
  const dirInfo = state.gitBranch
    ? `${state.workspaceName} (${state.gitBranch})`
    : state.workspaceName;
  const leftHeader =
    ` ${theme.bold}${theme.goldBright}■ AGENTIK CODE${theme.reset}${theme.bgBar} ` +
    `${theme.muted}v${VERSION}  ·  ${theme.silver}${dirInfo}${theme.reset}`;

  const modelPill = `${theme.pillBlue} ${state.config.model} ${theme.reset}`;
  const modePill = state.config.autoApprove
    ? `${theme.pillGold} ■ AUTO ${theme.reset}`
    : `${theme.pillOk} ■ SAFE ${theme.reset}`;
  const verbosePill = state.config.verbose
    ? `${theme.bgBar} ${theme.pillGold} VERBOSE ${theme.reset}`
    : "";
  const updatePill = state.updateInfo
    ? `${theme.bgBar} ${theme.pillGold} ↑ v${state.updateInfo.latestVersion} ${theme.reset}`
    : "";
  const tokPill = `${theme.pillDark} ${formatTokens(state.usageTotals.total)} tok ${theme.reset}`;
  const rightHeader = `${modelPill}${theme.bgBar} ${modePill}${verbosePill}${updatePill}${theme.bgBar} ${tokPill}${theme.bgBar} ${theme.reset}`;

  const leftW = visibleWidth(leftHeader);
  const rightW = visibleWidth(rightHeader);
  const gap = Math.max(width - leftW - rightW, 1);
  const headerLine =
    leftW + rightW + 1 <= width
      ? `${theme.bgBar}${leftHeader}${theme.bgBar}${" ".repeat(gap)}${rightHeader}${theme.reset}`
      : padVisible(leftHeader, width, theme.bgBar);

  // 2. Bottom Footer Status Bar
  let footerText;
  if (state.toast) {
    footerText = ` ${theme.goldBright}■ ${state.toast}${theme.reset}`;
  } else if (state.pendingConfirm) {
    footerText = ` ${theme.goldBright}■ KONFIRMASI:${theme.reset} ${theme.silver}↑/↓ atau ←/→ pilih · Enter konfirmasi · Shortcut Y/N/A/Esc · PgUp/Dn scroll${theme.reset}`;
  } else if (state.busy) {
    footerText = ` ${theme.gold}■ AGENT BEKERJA...${theme.reset} ${theme.muted}· Ketik & Enter untuk antrikan pesan · Ctrl+C batalkan · PgUp/Dn scroll${theme.reset}`;
  } else {
    footerText = ` ${theme.muted}Enter kirim · Ctrl+P model · Ctrl+O workspace · Ctrl+B sidebar · PgUp/Dn scroll · /help${theme.reset}`;
  }
  const footerLine = padVisible(footerText, width, theme.bgBar);

  // 3. Bottom Composer OR Inline Approval Panel (sized to mainWidth!)
  const bottomBlock = [];
  let cursor = null;

  if (state.pendingConfirm) {
    const { toolName, summary, args } = state.pendingConfirm;
    const selectedIdx =
      ((state.pendingConfirm.selectedIdx ?? 0) % CONFIRM_OPTIONS.length + CONFIRM_OPTIONS.length) %
      CONFIRM_OPTIONS.length;
    const detail = toolName === "run_command" ? args.command : args.path || summary;
    bottomBlock.push(
      makeBoxTop(`KONFIRMASI: ${toolName.toUpperCase()}`, "↑↓/←→ PILIH · ENTER", mainWidth, theme.borderGold)
    );
    bottomBlock.push(makeBoxRow(`${theme.platinum}${detail}`, mainWidth, theme.borderGold));
    bottomBlock.push(makeBoxSep(mainWidth, theme.borderGold));
    CONFIRM_OPTIONS.forEach((opt, idx) => {
      const active = idx === selectedIdx;
      const bgColor = active ? theme.bgSelected : "";
      const pointer = active ? `${theme.bold}${theme.goldBright}»${theme.reset}${bgColor}` : " ";
      const labelPart = active
        ? `${opt.pill()} ${opt.label} ${theme.reset}${bgColor}`
        : `${opt.color()} ${opt.label.padEnd(18)}${theme.reset}`;
      const padAfterLabel = active ? " ".repeat(Math.max(18 - opt.label.length, 1)) : " ";
      const descColor = active ? theme.platinum : theme.muted;
      const row = `${pointer} ${labelPart}${padAfterLabel}${descColor}${opt.desc}${theme.reset}`;
      bottomBlock.push(makeBoxRow(row, mainWidth, theme.borderGold, bgColor));
    });
    bottomBlock.push(makeBoxBot(mainWidth, theme.borderGold));
  } else {
    const suggestions = !state.modal ? getSlashSuggestions(state.input) : [];
    const filePopup = suggestions.length === 0 ? getFileSuggestions(state) : { ctx: null, items: [] };
    if (suggestions.length > 0) {
      const shown = suggestions.slice(0, 6);
      const popWidth = Math.min(mainWidth - 2, 72);
      bottomBlock.push(` ${makeBoxTop("SLASH COMMANDS", "TAB / ENTER", popWidth, theme.borderGold)}`);
      shown.forEach((item, idx) => {
        const selected = idx === state.slashIdx % shown.length;
        const bgColor = selected ? theme.bgSelected : theme.bgCard;
        const marker = selected ? `${theme.goldBright}»${theme.reset}${bgColor}` : " ";
        const row = `${marker} ${theme.bold}${theme.goldBright}${item.cmd.padEnd(11)}${theme.reset}${bgColor}${theme.silver}${item.desc}${theme.reset}`;
        bottomBlock.push(` ${makeBoxRow(row, popWidth, theme.borderGold, bgColor)}`);
      });
      bottomBlock.push(` ${makeBoxBot(popWidth, theme.borderGold)}`);
    } else if (filePopup.items.length > 0) {
      const popWidth = Math.min(mainWidth - 2, 72);
      bottomBlock.push(` ${makeBoxTop("LAMPIRKAN FILE (@file)", "TAB / ENTER", popWidth, theme.borderGold)}`);
      filePopup.items.forEach((filePath, idx) => {
        const selected = idx === state.fileIdx % filePopup.items.length;
        const bgColor = selected ? theme.bgSelected : theme.bgCard;
        const marker = selected ? `${theme.goldBright}»${theme.reset}${bgColor}` : " ";
        const row = `${marker} ${theme.cyan}@${filePath}${theme.reset}`;
        bottomBlock.push(` ${makeBoxRow(row, popWidth, theme.borderGold, bgColor)}`);
      });
      bottomBlock.push(` ${makeBoxBot(popWidth, theme.borderGold)}`);
    }

    const queued = Array.isArray(state.queuedPrompts) ? state.queuedPrompts : [];
    if (queued.length > 0) {
      const firstPreview = truncateVisible(queued[0].replace(/\s+/g, " ").trim(), Math.max(mainWidth - 28, 12));
      const extra = queued.length > 1 ? ` ${theme.muted}(+${queued.length - 1} lagi)${theme.reset}` : "";
      const qLine = ` ${theme.goldBright}⏳ ANTRIAN (${queued.length}):${theme.reset} ${theme.silver}${firstPreview}${theme.reset}${extra}`;
      bottomBlock.push(padVisible(qLine, mainWidth));
    }

    const composerInner = Math.max(mainWidth - 6, 12);
    const visual = buildComposerVisual(state.input, state.cursor, composerInner, 5);
    const borderColor = theme.borderGold;
    const leftTitle =
      queued.length > 0
        ? `PROMPT · ANTRIAN (${queued.length})`
        : state.busy
          ? "PROMPT · ANTRIAN SIAP"
          : "PROMPT";
    const rightTag =
      state.scrollOffset > 0
        ? `↑ SCROLLED +${state.scrollOffset}`
        : state.config.autoApprove
          ? "AUTO MODE"
          : "SAFE MODE";

    bottomBlock.push(makeBoxTop(leftTitle, rightTag, mainWidth, borderColor));

    const composerStartRowInBottom = bottomBlock.length;
    const placeholder = state.busy
      ? "Agent sedang bekerja — ketik pesan lanjutan (Enter untuk antrikan) atau /help…"
      : "Ketik tugas coding, @file untuk lampirkan kode, atau /help…";
    visual.visibleLines.forEach((line, idx) => {
      const promptPrefix = idx === 0 ? `${theme.bold}${theme.goldBright}❯${theme.reset} ` : "  ";
      const display =
        !state.input && idx === 0
          ? `${theme.muted}${placeholder}${theme.reset}`
          : `${theme.platinum}${line}${theme.reset}`;
      bottomBlock.push(
        `${borderColor}│${theme.reset} ${promptPrefix}${padVisible(display, composerInner)} ${borderColor}│${theme.reset}`
      );
    });

    bottomBlock.push(makeBoxBot(mainWidth, borderColor));

    if (!state.modal) {
      const viewportHeight = Math.max(height - 2 - bottomBlock.length, 3);
      const boxTopScreenRow = 1 + viewportHeight + composerStartRowInBottom;
      cursor = {
        row: boxTopScreenRow + visual.cursorRowOffset + 1,
        col: 5 + visual.cursorCol,
      };
    }
  }

  // 4. Middle Scrollable Viewport (sized to mainWidth)
  const bodyHeight = Math.max(height - 2, 6);
  const viewportHeight = Math.max(bodyHeight - bottomBlock.length, 3);
  const contentLines =
    state.timeline.length === 0
      ? renderWelcomeLines(state, mainWidth, viewportHeight)
      : renderTimelineLines(state, mainWidth);

  const maxScroll = Math.max(contentLines.length - viewportHeight, 0);
  const clampedScroll = Math.min(Math.max(state.scrollOffset, 0), maxScroll);
  const endIdx = contentLines.length - clampedScroll;
  const startIdx = Math.max(endIdx - viewportHeight, 0);
  const visibleViewport = contentLines.slice(startIdx, endIdx);

  while (visibleViewport.length < viewportHeight) {
    visibleViewport.push("");
  }

  // 5. Merge Left Main Pane + Right OpenCode-Style Sidebar
  const leftBodyLines = [
    ...visibleViewport.map((l) => padVisible(l, mainWidth)),
    ...bottomBlock.map((l) => padVisible(l, mainWidth)),
  ].slice(0, bodyHeight);
  while (leftBodyLines.length < bodyHeight) {
    leftBodyLines.push(" ".repeat(mainWidth));
  }

  let mergedBody;
  if (showSidebar) {
    const sidebarLines = renderSidebarLines(state, sidebarWidth, bodyHeight);
    mergedBody = leftBodyLines.map(
      (leftLine, idx) => `${leftLine}${theme.border}│${theme.reset}${sidebarLines[idx]}`
    );
  } else {
    mergedBody = leftBodyLines;
  }

  const screenLines = [headerLine, ...mergedBody, footerLine].slice(0, height);

  // 6. Optional Modal Overlay (Model Picker / Help)
  if (state.modal === "models") {
    const body = VERIFIED_MODELS.map((m, idx) => {
      const selected = idx === state.modalIdx;
      const active = m.id === state.config.model;
      const bgColor = selected ? theme.bgSelected : theme.bgCard;
      const pointer = selected ? `${theme.goldBright}»${theme.reset}${bgColor}` : " ";
      const dot = active
        ? `${theme.emerald}■${theme.reset}${bgColor}`
        : `${theme.muted}·${theme.reset}${bgColor}`;
      return (
        `${pointer} ${dot} ${theme.bold}${theme.goldBright}${m.alias.padEnd(11)}${theme.reset}${bgColor}` +
        `${theme.cyan}${m.id.padEnd(28)}${theme.reset}${bgColor}${theme.silver}${m.role}${theme.reset}`
      );
    });
    overlayModal(
      screenLines,
      width,
      height,
      "MODEL PICKER · 8 MODEL AI AGENTIK",
      body,
      "↑/↓ pilih · Enter aktifkan · Esc tutup"
    );
  } else if (state.modal === "workspace") {
    const entries = state.workspaceBrowser || [];
    const maxVisible = 10;
    const sel = Math.min(Math.max(state.modalIdx, 0), Math.max(entries.length - 1, 0));
    const winStart = Math.max(0, Math.min(sel - Math.floor(maxVisible / 2), Math.max(entries.length - maxVisible, 0)));
    const visible = entries.slice(winStart, winStart + maxVisible);
    const browseLabel = truncateVisible(state.browseDir || state.workspaceRoot || "", 54);
    const body = [
      `${theme.muted}Folder:${theme.reset} ${theme.platinum}${browseLabel}${theme.reset}`,
      "",
      ...(visible.length
        ? visible.map((item, i) => {
            const realIdx = winStart + i;
            const selected = realIdx === sel;
            const bgColor = selected ? theme.bgSelected : theme.bgCard;
            const pointer = selected ? `${theme.goldBright}»${theme.reset}${bgColor}` : " ";
            const tagColor =
              item.tag === "AKTIF"
                ? theme.emerald
                : item.tag === "PILIH"
                  ? theme.goldBright
                  : item.tag === "TERAKHIR"
                    ? theme.violet
                    : theme.cyan;
            const tagText = `[${item.tag}]`.padEnd(11);
            return `${pointer} ${tagColor}${tagText}${theme.reset}${bgColor}${selected ? theme.bold + theme.platinum : theme.silver}${truncateVisible(item.label, 58)}${theme.reset}`;
          })
        : [`${theme.muted}(tidak ada subfolder di direktori ini)${theme.reset}`]),
    ];
    overlayModal(
      screenLines,
      width,
      height,
      "PINDAH WORKSPACE · /cd <path>",
      body,
      "↑/↓ pilih · → buka folder · ← naik · Enter aktifkan · Esc tutup"
    );
  } else if (state.modal === "sessions") {
    const items = state.sessionList || [];
    const body = items.length
      ? items.slice(0, 10).map((s, idx) => {
          const selected = idx === state.modalIdx;
          const bgColor = selected ? theme.bgSelected : theme.bgCard;
          const pointer = selected ? `${theme.goldBright}»${theme.reset}${bgColor}` : " ";
          const dateLabel = s.updatedAt ? s.updatedAt.slice(0, 16).replace("T", " ") : "";
          return (
            `${pointer} ${theme.bold}${theme.goldBright}${truncateVisible(s.title, 34).padEnd(35)}${theme.reset}${bgColor}` +
            `${theme.cyan}${truncateVisible(s.model || "-", 18).padEnd(19)}${theme.reset}${bgColor}` +
            `${theme.muted}${dateLabel}${theme.reset}`
          );
        })
      : [`${theme.muted}Belum ada sesi tersimpan. Sesi tersimpan otomatis setelah 1 percakapan.${theme.reset}`];
    overlayModal(
      screenLines,
      width,
      height,
      "SESI TERSIMPAN · PILIH UNTUK LANJUTKAN",
      body,
      "↑/↓ pilih · Enter buka sesi · Esc tutup"
    );
  } else if (state.modal === "help") {
    const body = [
      `${theme.bold}${theme.gold}» NAVIGASI & INPUT${theme.reset}`,
      `  ${theme.goldBright}Enter${theme.reset}          ${theme.silver}Kirim prompt ke agent${theme.reset}`,
      `  ${theme.goldBright}Ctrl+J${theme.reset}         ${theme.silver}Sisipkan baris baru (multiline)${theme.reset}`,
      `  ${theme.goldBright}Ctrl+P${theme.reset}         ${theme.silver}Buka interactive Model Picker${theme.reset}`,
      `  ${theme.goldBright}Ctrl+O${theme.reset}         ${theme.silver}Buka interactive Workspace Picker (/cd)${theme.reset}`,
      `  ${theme.goldBright}Ctrl+B${theme.reset}         ${theme.silver}Tampilkan / sembunyikan Sidebar kanan (/sidebar)${theme.reset}`,
      `  ${theme.goldBright}PgUp / PgDn${theme.reset}    ${theme.silver}Scroll riwayat chat (atau mouse wheel)${theme.reset}`,
      `  ${theme.goldBright}↑ / ↓${theme.reset}          ${theme.silver}Riwayat prompt sebelumnya${theme.reset}`,
      `  ${theme.goldBright}Ctrl+C${theme.reset}         ${theme.silver}Batalkan giliran aktif / bersihkan input / keluar (2x)${theme.reset}`,
      "",
      `${theme.bold}${theme.cyan}» SLASH COMMANDS${theme.reset}`,
      ...SLASH_COMMANDS.map(
        (s) => `  ${theme.cyan}${s.cmd.padEnd(13)}${theme.reset}${theme.silver}${s.desc}${theme.reset}`
      ),
    ];
    overlayModal(screenLines, width, height, "PANDUAN AGENTIK CODE", body, "Esc atau Enter untuk tutup");
  }

  let frame = "\x1b[?2026h\x1b[?25l\x1b[H";
  for (let i = 0; i < screenLines.length; i++) {
    frame += screenLines[i] + "\x1b[K" + (i < screenLines.length - 1 ? "\r\n" : "");
  }
  if (cursor) {
    frame += `\x1b[${cursor.row};${cursor.col}H\x1b[?25h`;
  }
  frame += "\x1b[?2026l";

  return { frame, cursor, maxScroll };
}

/**
 * Run the full-screen OpenCode-style TUI with AGENTIK Executive Command Center theme.
 */
export async function runTuiApp({ workspaceRoot, config, usageTotals, initialSession = null }) {
  const stdin = process.stdin;
  const stdout = process.stdout;
  const parseInput = createInputParser();
  let undoManager = createUndoManager(workspaceRoot);

  let sessionId = initialSession?.id || createSessionId();
  let sessionTitle = initialSession?.title || "";
  const messages = initialSession?.messages?.length
    ? initialSession.messages
    : [{ role: "system", content: buildSystemPrompt(workspaceRoot) }];

  if (initialSession?.usageTotals) {
    usageTotals.prompt += initialSession.usageTotals.prompt || 0;
    usageTotals.completion += initialSession.usageTotals.completion || 0;
    usageTotals.total += initialSession.usageTotals.total || 0;
  }

  const state = {
    workspaceRoot,
    workspaceName: basename(workspaceRoot) || workspaceRoot,
    gitBranch: readGitBranch(workspaceRoot),
    gitChangedFiles: readGitChangedFiles(workspaceRoot),
    workspaceFiles: collectWorkspaceFiles(workspaceRoot),
    undoCount: 0,
    sidebarOpen: true,
    browseDir: workspaceRoot,
    workspaceBrowser: [],
    config,
    usageTotals,
    timeline: Array.isArray(initialSession?.timeline) ? [...initialSession.timeline] : [],
    input: "",
    cursor: 0,
    history: loadPromptHistory(),
    historyIdx: -1,
    draftInput: "",
    scrollOffset: 0,
    maxScroll: 0,
    busy: false,
    busyStartedAt: 0,
    queuedPrompts: [],
    statusText: "",
    spinnerFrame: 0,
    modal: null,
    modalIdx: Math.max(
      VERIFIED_MODELS.findIndex((m) => m.id === config.model),
      0
    ),
    sessionList: [],
    slashIdx: 0,
    fileIdx: 0,
    pendingConfirm: null,
    updateInfo: null,
    toast: initialSession ? `Melanjutkan sesi: ${initialSession.title || initialSession.id}` : "",
  };

  let activeController = null;
  let toastTimer = null;
  let spinnerTimer = null;
  let renderScheduled = false;
  let lastIdleSigintAt = 0;
  let cleanedUp = false;
  let resolveExit;

  const exitPromise = new Promise((resolve) => {
    resolveExit = resolve;
  });

  const showToast = (msg, durationMs = 2600) => {
    state.toast = msg;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      state.toast = "";
      scheduleRender();
    }, durationMs);
    toastTimer.unref?.();
    scheduleRender();
  };

  const renderNow = () => {
    renderScheduled = false;
    if (cleanedUp) return;
    const cols = stdout.columns || 100;
    const rows = stdout.rows || 30;
    const { frame, maxScroll } = renderTuiFrame(state, cols, rows);
    state.maxScroll = maxScroll;
    if (state.scrollOffset > maxScroll) state.scrollOffset = maxScroll;
    stdout.write(frame);
  };

  const scheduleRender = () => {
    if (renderScheduled || cleanedUp) return;
    renderScheduled = true;
    setImmediate(renderNow);
  };

  const startSpinnerTicker = () => {
    if (spinnerTimer) return;
    spinnerTimer = setInterval(() => {
      state.spinnerFrame++;
      scheduleRender();
    }, 100);
    spinnerTimer.unref?.();
  };

  const stopSpinnerTicker = () => {
    if (!spinnerTimer) return;
    clearInterval(spinnerTimer);
    spinnerTimer = null;
  };

  const restoreTerminal = () => {
    try {
      if (stdin.isTTY && stdin.setRawMode) stdin.setRawMode(false);
    } catch {
      // ignore
    }
    try {
      // Restore mouse, bracketed paste, cursor, OSC 11/10 default colors, and exit alternate screen
      stdout.write("\x1b[?1000l\x1b[?1006l\x1b[?2004l\x1b[?25h\x1b]111\x07\x1b]110\x07\x1b[?1049l");
    } catch {
      // ignore
    }
  };

  const cleanup = () => {
    if (cleanedUp) return;
    cleanedUp = true;
    stopSpinnerTicker();
    clearTimeout(toastTimer);
    stdin.off("data", onData);
    stdout.off("resize", onResize);
    process.off("SIGINT", onSigint);
    process.off("exit", restoreTerminal);
    restoreTerminal();
  };

  const quit = (code = 0) => {
    if (activeController && !activeController.signal.aborted) {
      activeController.abort();
    }
    cleanup();
    resolveExit(code);
  };

  const pushSystem = (text, level = "info") => {
    state.timeline.push({ kind: "system", text, level });
    state.scrollOffset = 0;
    scheduleRender();
  };

  const openWorkspaceModal = (startDir = workspaceRoot) => {
    state.browseDir = startDir;
    state.workspaceBrowser = listWorkspaceBrowserEntries(
      startDir,
      workspaceRoot,
      loadRecentWorkspaces()
    );
    state.modal = "workspace";
    state.modalIdx = 0;
    scheduleRender();
  };

  const switchWorkspace = (rawTarget) => {
    let nextRoot;
    try {
      nextRoot = resolveWorkspaceTarget(workspaceRoot, rawTarget);
    } catch (err) {
      showToast(err.message, 3200);
      return false;
    }
    if (!nextRoot) return false;

    // Auto-save current session before switching if there was conversation
    if (messages.length > 1) {
      try {
        saveSession({
          id: sessionId,
          workspaceRoot,
          model: config.model,
          title: sessionTitle || basename(workspaceRoot),
          usageTotals,
          messages,
          timeline: state.timeline,
        });
      } catch {
        // ignore save errors
      }
    }

    workspaceRoot = nextRoot;
    try {
      recordRecentWorkspace(workspaceRoot);
    } catch {
      // ignore disk errors
    }

    undoManager = createUndoManager(workspaceRoot);
    sessionId = createSessionId();
    sessionTitle = "";
    messages.length = 0;
    messages.push({ role: "system", content: buildSystemPrompt(workspaceRoot) });

    state.workspaceRoot = workspaceRoot;
    state.workspaceName = basename(workspaceRoot) || workspaceRoot;
    state.gitBranch = readGitBranch(workspaceRoot);
    state.gitChangedFiles = readGitChangedFiles(workspaceRoot);
    state.workspaceFiles = collectWorkspaceFiles(workspaceRoot);
    state.undoCount = 0;
    state.timeline = [];
    state.scrollOffset = 0;
    state.modal = null;
    showToast(`Workspace pindah ke: ${workspaceRoot}`, 3200);
    scheduleRender();
    return true;
  };

  const handleSlashCommand = (rawInput) => {
    const [cmd, ...rest] = rawInput.trim().split(/\s+/);
    const arg = rest.join(" ").trim();
    const normalizedCmd = cmd.toLowerCase();
    if (state.busy && ["/cd", "/workspace", "/ws", "/sessions", "/undo", "/compact", "/clear"].includes(normalizedCmd)) {
      showToast(`Tunggu agent selesai (atau Ctrl+C) sebelum menjalankan ${normalizedCmd}`, 3000);
      return;
    }
    switch (normalizedCmd) {
      case "/exit":
      case "/quit":
        quit(0);
        return;
      case "/help":
        state.modal = "help";
        scheduleRender();
        return;
      case "/models":
        state.modal = "models";
        state.modalIdx = Math.max(
          VERIFIED_MODELS.findIndex((m) => m.id === config.model),
          0
        );
        scheduleRender();
        return;
      case "/model":
        if (!arg) {
          state.modal = "models";
          state.modalIdx = Math.max(
            VERIFIED_MODELS.findIndex((m) => m.id === config.model),
            0
          );
          scheduleRender();
        } else {
          config.model = resolveModelAlias(arg);
          if (state.timeline.length > 0) {
            pushSystem(`Model aktif diganti ke: ${config.model}`, "success");
          }
          showToast(`Model aktif: ${config.model}`);
        }
        return;
      case "/cd":
      case "/workspace":
      case "/ws":
        if (!arg) {
          openWorkspaceModal(workspaceRoot);
        } else {
          switchWorkspace(arg);
        }
        return;
      case "/sessions":
        state.sessionList = listSessions(undefined, 15);
        state.modal = "sessions";
        state.modalIdx = 0;
        scheduleRender();
        return;
      case "/undo": {
        const undone = undoManager.undoLast();
        state.undoCount = undoManager.count();
        state.gitChangedFiles = readGitChangedFiles(workspaceRoot);
        pushSystem(undone.message, undone.ok ? "success" : "warn");
        return;
      }
      case "/sidebar":
        state.sidebarOpen = !state.sidebarOpen;
        showToast(state.sidebarOpen ? "Sidebar kanan AKTIF (Ctrl+B)" : "Sidebar kanan DISEMBUNYIKAN (Ctrl+B)");
        return;
      case "/compact": {
        const res = compactConversation(messages);
        pushSystem(
          res.compacted
            ? `Riwayat diringkas (${res.removedCount} pesan lama di-compact, hemat ~${res.savedChars} karakter).`
            : "Riwayat percakapan masih singkat, belum perlu di-compact.",
          res.compacted ? "success" : "info"
        );
        return;
      }
      case "/verbose":
        config.verbose = !config.verbose;
        if (state.timeline.length > 0) {
          pushSystem(
            config.verbose
              ? "Mode VERBOSE aktif — menampilkan latency ms, token per step, argumen & output tool lengkap."
              : "Mode VERBOSE dimatikan — kembali ke tampilan ringkas.",
            "info"
          );
        }
        showToast(config.verbose ? "Mode VERBOSE AKTIF" : "Mode VERBOSE dimatikan");
        return;
      case "/auto":
        config.autoApprove = !config.autoApprove;
        pushSystem(
          config.autoApprove
            ? "Mode AUTO-APPROVE aktif — edit & command berjalan otomatis."
            : "Mode SAFE aktif — meminta konfirmasi sebelum edit & command.",
          config.autoApprove ? "warn" : "success"
        );
        return;
      case "/thinking":
        config.showThinking = !config.showThinking;
        pushSystem(
          config.showThinking
            ? "Tampilan thinking/reasoning model AKTIF."
            : "Tampilan thinking/reasoning model DISEMBUNYIKAN.",
          "info"
        );
        return;
      case "/tokens":
        pushSystem(
          `Pemakaian token sesi: prompt=${usageTotals.prompt}, completion=${usageTotals.completion}, total=${usageTotals.total}`,
          "info"
        );
        return;
      case "/diff":
        try {
          const diff = execSync("git diff --stat", { cwd: workspaceRoot, encoding: "utf8" }).trim();
          pushSystem(diff || "(belum ada perubahan git)", "info");
        } catch {
          pushSystem("(bukan repositori git atau git tidak tersedia)", "warn");
        }
        return;
      case "/clear":
        messages.length = 1;
        sessionId = createSessionId();
        sessionTitle = "";
        state.timeline = [];
        state.scrollOffset = 0;
        state.workspaceFiles = collectWorkspaceFiles(workspaceRoot);
        showToast("Riwayat percakapan di-reset (sesi baru dimulai).");
        return;
      case "/update":
        showToast("Mengecek versi terbaru di npm...", 3000);
        checkForUpdates({ force: true })
          .then((info) => {
            if (cleanedUp) return;
            if (info) {
              state.updateInfo = info;
              pushSystem(formatUpdateNotice(info), "warn");
              showToast(`Update tersedia: v${info.latestVersion}`, 4500);
            } else {
              state.updateInfo = null;
              pushSystem(
                `Agentik Code v${VERSION} sudah versi terbaru (atau registry npm tidak terjangkau).`,
                "success"
              );
              showToast("Sudah versi terbaru.", 2500);
            }
          })
          .catch(() => {
            if (!cleanedUp) showToast("Gagal mengecek update.", 2500);
          });
        return;
      default:
        showToast(`Slash command tidak dikenal: ${cmd} (ketik /help)`);
    }
  };

  const confirmAction = (toolName, args, opts = {}) => {
    return new Promise((resolve, reject) => {
      const toolEntry = state.timeline.find((e) => e.kind === "tool" && e.id === opts.id);
      if (toolEntry) toolEntry.status = "confirm";
      state.scrollOffset = 0;

      const onAbort = () => {
        state.pendingConfirm = null;
        scheduleRender();
        const err = new Error("Dibatalkan oleh user.");
        err.name = "AbortError";
        reject(err);
      };

      if (opts.signal?.aborted) {
        onAbort();
        return;
      }
      opts.signal?.addEventListener("abort", onAbort, { once: true });

      state.pendingConfirm = {
        toolName,
        args,
        summary: opts.summary || toolName,
        selectedIdx: 0,
        resolve: (decision) => {
          opts.signal?.removeEventListener("abort", onAbort);
          state.pendingConfirm = null;
          if (toolEntry && (decision === true || decision === "always")) {
            toolEntry.status = "running";
          }
          scheduleRender();
          resolve(decision);
        },
        cancel: () => {
          opts.signal?.removeEventListener("abort", onAbort);
          state.pendingConfirm = null;
          if (activeController && !activeController.signal.aborted) {
            activeController.abort();
          }
          scheduleRender();
          const err = new Error("Dibatalkan oleh user.");
          err.name = "AbortError";
          reject(err);
        },
      };
      scheduleRender();
    });
  };

  const submitPrompt = async (text) => {
    const trimmed = text.trim();
    if (!trimmed) return;

    state.history.push(text);
    try {
      appendPromptHistory(trimmed);
    } catch {
      // ignore disk write issues
    }
    state.historyIdx = -1;
    state.draftInput = "";
    state.input = "";
    state.cursor = 0;
    state.slashIdx = 0;
    state.fileIdx = 0;

    if (trimmed.startsWith("/")) {
      handleSlashCommand(trimmed);
      return;
    }

    if (state.busy) {
      state.queuedPrompts.push(trimmed);
      showToast(
        `Masuk antrian (#${state.queuedPrompts.length}) — otomatis dikirim setelah giliran selesai · Esc tarik kembali`,
        3200
      );
      scheduleRender();
      return;
    }

    const expanded = expandFileMentions(trimmed, workspaceRoot);
    if (!sessionTitle) {
      sessionTitle = trimmed.split(/\r?\n/)[0].slice(0, 60);
    }

    state.timeline.push({ kind: "user", text: trimmed, attached: expanded.attached });
    state.scrollOffset = 0;
    state.busy = true;
    state.busyStartedAt = Date.now();
    state.statusText = `Menghubungi ${config.model}...`;
    startSpinnerTicker();
    scheduleRender();

    messages.push({ role: "user", content: expanded.content });
    activeController = new AbortController();

    let currentAssistant = null;
    const toolEntries = new Map();
    let wasAborted = false;

    try {
      await runAgentTurn({
        workspaceRoot,
        messages,
        config,
        usageTotals,
        confirmAction,
        undoManager,
        signal: activeController.signal,
        io: { log: () => {}, error: () => {}, write: () => {} },
        onEvent: (ev) => {
          switch (ev.type) {
            case "step_start":
              currentAssistant = { kind: "assistant", reasoning: "", text: "" };
              state.statusText = `Menunggu ${ev.model}...`;
              break;
            case "retry":
              state.statusText = `Koneksi/limit (${ev.reason}), coba ulang ${ev.attempt}/${ev.maxRetries}...`;
              break;
            case "reasoning_delta":
              if (currentAssistant) {
                if (!state.timeline.includes(currentAssistant)) {
                  state.timeline.push(currentAssistant);
                }
                currentAssistant.reasoning += ev.chunk;
                state.statusText = `${config.model} sedang berpikir...`;
              }
              break;
            case "text_delta":
              if (currentAssistant) {
                if (!state.timeline.includes(currentAssistant)) {
                  state.timeline.push(currentAssistant);
                }
                currentAssistant.text += ev.chunk;
                state.statusText = `${config.model} menulis jawaban...`;
              }
              break;
            case "assistant_done":
              if (currentAssistant) {
                currentAssistant.telemetry = {
                  step: ev.step,
                  model: ev.model,
                  durationMs: ev.durationMs,
                  usage: ev.usage,
                };
                if (!state.timeline.includes(currentAssistant) && config.verbose) {
                  state.timeline.push(currentAssistant);
                }
              }
              currentAssistant = null;
              break;
            case "tool_start": {
              const entry = {
                kind: "tool",
                id: ev.id,
                name: ev.name,
                args: ev.args,
                summary: ev.summary,
                previousContent: ev.previousContent ?? null,
                status: "running",
                preview: "",
                fullPreview: "",
                durationMs: undefined,
              };
              toolEntries.set(ev.id, entry);
              state.timeline.push(entry);
              state.statusText = `Menjalankan ${ev.name}...`;
              break;
            }
            case "tool_end": {
              const entry = toolEntries.get(ev.id);
              if (entry) {
                entry.durationMs = ev.durationMs;
                if (ev.ok) {
                  entry.status = "ok";
                  const fullText = String(ev.result || "");
                  entry.fullPreview = fullText.slice(0, 3000);
                  entry.preview = fullText
                    .split(/\r?\n/)
                    .slice(0, 5)
                    .join("\n")
                    .slice(0, 400);
                } else if (ev.declined) {
                  entry.status = "declined";
                } else if (ev.aborted) {
                  entry.status = "aborted";
                } else {
                  entry.status = "error";
                  entry.preview = ev.error || "Tool error";
                }
              }
              break;
            }
            case "turn_aborted":
              wasAborted = true;
              pushSystem("⏹ Giliran dibatalkan (Ctrl+C).", "warn");
              break;
            case "max_steps":
              pushSystem(`Mencapai batas maksimum ${ev.maxSteps} langkah pada giliran ini.`, "warn");
              break;
          }
          scheduleRender();
        },
      });
    } catch (err) {
      pushSystem(`Error: ${err.message}`, "error");
    } finally {
      const aborted = wasAborted || Boolean(activeController?.signal?.aborted);
      activeController = null;
      state.busy = false;
      state.statusText = "";
      state.gitBranch = readGitBranch(workspaceRoot);
      state.gitChangedFiles = readGitChangedFiles(workspaceRoot);
      state.workspaceFiles = collectWorkspaceFiles(workspaceRoot);
      state.undoCount = undoManager.count();
      try {
        saveSession({
          id: sessionId,
          workspaceRoot,
          model: config.model,
          title: sessionTitle,
          usageTotals,
          messages,
          timeline: state.timeline,
        });
      } catch {
        // ignore auto-save errors
      }
      stopSpinnerTicker();
      scheduleRender();

      if (!cleanedUp && state.queuedPrompts.length > 0) {
        if (aborted) {
          if (!state.input) {
            const restored = state.queuedPrompts.shift();
            state.input = restored;
            state.cursor = restored.length;
          }
          const dropped = state.queuedPrompts.length;
          state.queuedPrompts.length = 0;
          showToast(
            dropped > 0
              ? `Giliran dibatalkan — 1 antrian dikembalikan ke chat box, ${dropped} lainnya dibersihkan.`
              : "Giliran dibatalkan — pesan antrian dikembalikan ke chat box.",
            3200
          );
        } else {
          const nextPrompt = state.queuedPrompts.shift();
          setImmediate(() => {
            if (!cleanedUp && !state.busy && nextPrompt) {
              void submitPrompt(nextPrompt);
            }
          });
        }
      }
    }
  };

  const handleSigintKey = () => {
    if (state.modal) {
      state.modal = null;
      scheduleRender();
      return;
    }
    if (state.pendingConfirm) {
      state.pendingConfirm.cancel();
      return;
    }
    if (activeController && !activeController.signal.aborted) {
      activeController.abort();
      return;
    }
    if (state.input.length > 0) {
      state.input = "";
      state.cursor = 0;
      showToast("Input dibersihkan.");
      return;
    }
    const now = Date.now();
    if (now - lastIdleSigintAt < 2000) {
      quit(0);
      return;
    }
    lastIdleSigintAt = now;
    showToast("Tekan Ctrl+C lagi dalam 2 detik atau ketik /exit untuk keluar", 2000);
  };

  const onSigint = () => handleSigintKey();
  const onResize = () => scheduleRender();

  const onData = (chunk) => {
    const events = parseInput(chunk);
    for (const ev of events) {
      if (ev.type === "mouse") {
        if (ev.action === "wheel_up") {
          state.scrollOffset = Math.min(state.scrollOffset + 3, state.maxScroll);
          scheduleRender();
        } else if (ev.action === "wheel_down") {
          state.scrollOffset = Math.max(state.scrollOffset - 3, 0);
          scheduleRender();
        }
        continue;
      }

      if (ev.type === "paste") {
        if (state.modal || state.pendingConfirm) continue;
        state.input = state.input.slice(0, state.cursor) + ev.text + state.input.slice(state.cursor);
        state.cursor += ev.text.length;
        scheduleRender();
        continue;
      }

      if (ev.ctrl && ev.name === "c") {
        handleSigintKey();
        continue;
      }

      if (ev.name === "pageup" || (ev.shift && ev.name === "up")) {
        state.scrollOffset = Math.min(state.scrollOffset + 8, state.maxScroll);
        scheduleRender();
        continue;
      }
      if (ev.name === "pagedown" || (ev.shift && ev.name === "down")) {
        state.scrollOffset = Math.max(state.scrollOffset - 8, 0);
        scheduleRender();
        continue;
      }

      if (state.modal === "models") {
        if (ev.name === "escape" || (ev.ctrl && ev.name === "p")) {
          state.modal = null;
        } else if (ev.name === "up") {
          state.modalIdx = (state.modalIdx - 1 + VERIFIED_MODELS.length) % VERIFIED_MODELS.length;
        } else if (ev.name === "down") {
          state.modalIdx = (state.modalIdx + 1) % VERIFIED_MODELS.length;
        } else if (ev.name === "enter") {
          const picked = VERIFIED_MODELS[state.modalIdx];
          if (picked) {
            config.model = picked.id;
            showToast(`Model aktif: ${picked.id}`);
          }
          state.modal = null;
        }
        scheduleRender();
        continue;
      }

      if (state.modal === "workspace") {
        const entries = state.workspaceBrowser || [];
        if (ev.name === "escape" || (ev.ctrl && ev.name === "o")) {
          state.modal = null;
        } else if (ev.name === "up" && entries.length > 0) {
          state.modalIdx = (state.modalIdx - 1 + entries.length) % entries.length;
        } else if (ev.name === "down" && entries.length > 0) {
          state.modalIdx = (state.modalIdx + 1) % entries.length;
        } else if (ev.name === "left" || ev.name === "backspace") {
          const parent = dirname(state.browseDir || workspaceRoot);
          if (parent && parent !== state.browseDir) {
            openWorkspaceModal(parent);
            continue;
          }
        } else if (ev.name === "right" && entries.length > 0) {
          const picked = entries[state.modalIdx];
          if (picked && picked.path) {
            openWorkspaceModal(picked.path);
            continue;
          }
        } else if (ev.name === "enter" && entries.length > 0) {
          const picked = entries[state.modalIdx];
          if (picked) {
            if (picked.kind === "parent") {
              openWorkspaceModal(picked.path);
              continue;
            }
            switchWorkspace(picked.path);
            continue;
          }
        }
        scheduleRender();
        continue;
      }

      if (state.modal === "sessions") {
        const list = state.sessionList || [];
        if (ev.name === "escape") {
          state.modal = null;
        } else if (ev.name === "up" && list.length > 0) {
          const cap = Math.min(list.length, 10);
          state.modalIdx = (state.modalIdx - 1 + cap) % cap;
        } else if (ev.name === "down" && list.length > 0) {
          const cap = Math.min(list.length, 10);
          state.modalIdx = (state.modalIdx + 1) % cap;
        } else if (ev.name === "enter") {
          const picked = list[state.modalIdx];
          if (picked) {
            const loaded = loadSession(picked.id);
            if (loaded && Array.isArray(loaded.messages) && loaded.messages.length > 0) {
              sessionId = loaded.id;
              sessionTitle = loaded.title || "";
              messages.length = 0;
              messages.push(...loaded.messages);
              state.timeline = Array.isArray(loaded.timeline) ? [...loaded.timeline] : [];
              state.scrollOffset = 0;
              if (loaded.model) config.model = loaded.model;
              showToast(`Melanjutkan sesi: ${loaded.title || loaded.id}`);
            }
          }
          state.modal = null;
        }
        scheduleRender();
        continue;
      }

      if (state.modal === "help") {
        if (ev.name === "escape" || ev.name === "enter" || ev.ch === "q") {
          state.modal = null;
          scheduleRender();
        }
        continue;
      }

      // Inline confirmation active: arrow navigation (↑/↓/←/→/Tab + Enter) + instant Y/N/A/Esc
      if (state.pendingConfirm) {
        const total = CONFIRM_OPTIONS.length;
        const cur = state.pendingConfirm.selectedIdx ?? 0;
        const applyConfirmAction = (action) => {
          if (action === "allow") {
            state.pendingConfirm.resolve(true);
          } else if (action === "deny") {
            state.pendingConfirm.resolve(false);
          } else if (action === "always") {
            state.pendingConfirm.resolve("always");
            showToast("Mode AUTO-APPROVE aktif untuk sesi ini.");
          } else if (action === "cancel") {
            state.pendingConfirm.cancel();
          }
        };

        const lower = (ev.ch || "").toLowerCase();
        if (ev.name === "up" || ev.name === "left" || (ev.name === "tab" && ev.shift)) {
          state.pendingConfirm.selectedIdx = (cur - 1 + total) % total;
          scheduleRender();
        } else if (ev.name === "down" || ev.name === "right" || ev.name === "tab") {
          state.pendingConfirm.selectedIdx = (cur + 1) % total;
          scheduleRender();
        } else if (ev.name === "enter") {
          applyConfirmAction(CONFIRM_OPTIONS[cur % total].action);
        } else if (lower === "y") {
          applyConfirmAction("allow");
        } else if (lower === "n") {
          applyConfirmAction("deny");
        } else if (lower === "a") {
          applyConfirmAction("always");
        } else if (ev.name === "escape") {
          applyConfirmAction("cancel");
        }
        continue;
      }

      if (ev.ctrl && ev.name === "p") {
        state.modal = "models";
        state.modalIdx = Math.max(
          VERIFIED_MODELS.findIndex((m) => m.id === config.model),
          0
        );
        scheduleRender();
        continue;
      }
      if (ev.ctrl && ev.name === "o" && !state.busy) {
        openWorkspaceModal(workspaceRoot);
        continue;
      }
      if (ev.ctrl && ev.name === "b") {
        state.sidebarOpen = !state.sidebarOpen;
        showToast(state.sidebarOpen ? "Sidebar kanan AKTIF" : "Sidebar kanan DISEMBUNYIKAN");
        continue;
      }
      if (ev.ctrl && ev.name === "l") {
        scheduleRender();
        continue;
      }
      if (ev.ctrl && ev.name === "d" && !state.busy && state.input.length === 0) {
        quit(0);
        return;
      }

      const suggestions = getSlashSuggestions(state.input);
      if (suggestions.length > 0) {
        const shownCount = Math.min(suggestions.length, 6);
        if (ev.name === "tab") {
          const pick = suggestions[state.slashIdx % shownCount];
          state.input = pick.args ? `${pick.cmd} ` : pick.cmd;
          state.cursor = state.input.length;
          state.slashIdx = 0;
          scheduleRender();
          continue;
        }
        if (ev.name === "up") {
          state.slashIdx = (state.slashIdx - 1 + shownCount) % shownCount;
          scheduleRender();
          continue;
        }
        if (ev.name === "down") {
          state.slashIdx = (state.slashIdx + 1) % shownCount;
          scheduleRender();
          continue;
        }
        if (ev.name === "enter" && !ev.shift && !ev.alt) {
          const resolved = resolveSlashEnter(state.input, state.slashIdx);
          state.input = resolved;
          state.cursor = state.input.length;
          state.slashIdx = 0;
          submitPrompt(state.input);
          continue;
        }
      }

      const filePopup = getFileSuggestions(state);
      if (filePopup.items.length > 0 && filePopup.ctx) {
        const count = filePopup.items.length;
        if (ev.name === "up") {
          state.fileIdx = (state.fileIdx - 1 + count) % count;
          scheduleRender();
          continue;
        }
        if (ev.name === "down") {
          state.fileIdx = (state.fileIdx + 1) % count;
          scheduleRender();
          continue;
        }
        if (ev.name === "tab" || (ev.name === "enter" && !ev.shift && !ev.alt)) {
          const chosen = filePopup.items[state.fileIdx % count];
          const insertion = `@${chosen} `;
          state.input =
            state.input.slice(0, filePopup.ctx.start) +
            insertion +
            state.input.slice(filePopup.ctx.end);
          state.cursor = filePopup.ctx.start + insertion.length;
          state.fileIdx = 0;
          scheduleRender();
          continue;
        }
      }

      if ((ev.name === "enter" && (ev.shift || ev.alt)) || (ev.ctrl && ev.name === "j")) {
        state.input = state.input.slice(0, state.cursor) + "\n" + state.input.slice(state.cursor);
        state.cursor++;
        scheduleRender();
      } else if (ev.name === "enter") {
        submitPrompt(state.input);
      } else if (ev.name === "escape" && !state.input && state.queuedPrompts.length > 0) {
        const popped = state.queuedPrompts.pop();
        state.input = popped;
        state.cursor = popped.length;
        showToast("Pesan antrian dikembalikan ke chat box.");
        scheduleRender();
      } else if (ev.name === "backspace") {
        if (state.cursor > 0) {
          state.input = state.input.slice(0, state.cursor - 1) + state.input.slice(state.cursor);
          state.cursor--;
          state.slashIdx = 0;
          scheduleRender();
        }
      } else if (ev.name === "delete") {
        if (state.cursor < state.input.length) {
          state.input = state.input.slice(0, state.cursor) + state.input.slice(state.cursor + 1);
          scheduleRender();
        }
      } else if (ev.name === "left") {
        if (state.cursor > 0) {
          state.cursor--;
          scheduleRender();
        }
      } else if (ev.name === "right") {
        if (state.cursor < state.input.length) {
          state.cursor++;
          scheduleRender();
        }
      } else if (ev.name === "home" || (ev.ctrl && ev.name === "a")) {
        state.cursor = 0;
        scheduleRender();
      } else if (ev.name === "end" || (ev.ctrl && ev.name === "e")) {
        state.cursor = state.input.length;
        state.scrollOffset = 0;
        scheduleRender();
      } else if (ev.ctrl && ev.name === "u") {
        state.input = state.input.slice(state.cursor);
        state.cursor = 0;
        scheduleRender();
      } else if (ev.ctrl && ev.name === "w") {
        const before = state.input.slice(0, state.cursor).replace(/\S+\s*$/, "");
        state.input = before + state.input.slice(state.cursor);
        state.cursor = before.length;
        scheduleRender();
      } else if (ev.name === "up") {
        if (state.history.length > 0) {
          if (state.historyIdx === -1) {
            state.draftInput = state.input;
            state.historyIdx = state.history.length - 1;
          } else if (state.historyIdx > 0) {
            state.historyIdx--;
          }
          state.input = state.history[state.historyIdx];
          state.cursor = state.input.length;
          scheduleRender();
        }
      } else if (ev.name === "down") {
        if (state.historyIdx !== -1) {
          if (state.historyIdx < state.history.length - 1) {
            state.historyIdx++;
            state.input = state.history[state.historyIdx];
          } else {
            state.historyIdx = -1;
            state.input = state.draftInput;
          }
          state.cursor = state.input.length;
          scheduleRender();
        }
      } else if (ev.name === "char" && ev.ch) {
        state.input = state.input.slice(0, state.cursor) + ev.ch + state.input.slice(state.cursor);
        state.cursor += ev.ch.length;
        state.slashIdx = 0;
        scheduleRender();
      }
    }
  };

  // Apply classic Windows console font (Consolas 20 + UTF-8) if not inside Windows Terminal / VS Code
  applyClassicWindowsConsoleFont();

  // Enter alternate screen + Deep Obsidian background (#0B0F19) & crisp foreground (#E2E8F0)
  // + window title + bracketed paste + SGR mouse wheel
  stdout.write(
    "\x1b[?1049h\x1b]0;AGENTIK CODE — Autonomous AI Coding Agent\x07\x1b]11;#0B0F19\x07\x1b]10;#E2E8F0\x07\x1b[?2004h\x1b[?1000h\x1b[?1006h\x1b[2J\x1b[H"
  );
  if (stdin.isTTY && stdin.setRawMode) stdin.setRawMode(true);
  stdin.resume();

  stdin.on("data", onData);
  stdout.on("resize", onResize);
  process.on("SIGINT", onSigint);
  process.on("exit", restoreTerminal);

  renderNow();

  checkForUpdates()
    .then((info) => {
      if (cleanedUp || !info) return;
      state.updateInfo = info;
      showToast(formatUpdateNotice(info), 6500);
    })
    .catch(() => {
      // ignore update check errors
    });

  return exitPromise;
}

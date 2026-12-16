import { VERIFIED_MODELS, VERSION } from "../config.js";
import {
  CREST_BOT,
  CREST_TOP,
  SLASH_COMMANDS,
  SPINNER_FRAMES,
  buildTrajectoryItems,
  formatTokens,
  getConfirmOptions,
  getFileSuggestions,
  getModelContextLimit,
  getSlashSuggestions,
} from "./constants.js";
import {
  padVisible,
  renderMarkdownLines,
  theme,
  truncateVisible,
  visibleWidth,
  wrapPlainText,
} from "./text.js";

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
        `${theme.bold}${theme.cyan}[Ctrl+Y]${theme.reset}  ${theme.platinum}Salin (/copy)${theme.reset} ${theme.muted}· Shift+Drag${theme.reset}`,
      ],
      [
        `${theme.bold}${theme.goldBright}[Ctrl+O]${theme.reset} ${theme.platinum}Workspace${theme.reset}    ${theme.muted}· /cd <path>${theme.reset}`,
        `${theme.bold}${theme.cyan}[/undo]${theme.reset}   ${theme.platinum}Batal edit${theme.reset} ${theme.muted}· /sessions${theme.reset}`,
      ],
      [
        `${theme.bold}${theme.goldBright}[Ctrl+B]${theme.reset} ${theme.platinum}Sidebar${theme.reset}      ${theme.muted}· End ke bawah${theme.reset}`,
        `${theme.bold}${theme.cyan}[@file]${theme.reset}   ${theme.platinum}Lampirkan${theme.reset} ${theme.muted}· Ctrl+J newline${theme.reset}`,
      ],
      [
        `${theme.bold}${theme.goldBright}[Ctrl+C]${theme.reset} ${theme.platinum}Batalkan${theme.reset}     ${theme.muted}· 2x Keluar${theme.reset}`,
        `${theme.bold}${theme.violet}[/help]${theme.reset}   ${theme.platinum}Panduan${theme.reset} ${theme.muted}· /compact · /auto${theme.reset}`,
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
        `${theme.bold}${theme.goldBright}[Ctrl+P]${theme.reset} ${theme.muted}Model · ${theme.bold}${theme.goldBright}[Ctrl+O]${theme.reset} ${theme.muted}Dir · ${theme.bold}${theme.goldBright}[Ctrl+B]${theme.reset} ${theme.muted}Sidebar · ${theme.bold}${theme.cyan}[@file]${theme.reset} · ${theme.bold}${theme.cyan}[Ctrl+Y]${theme.reset} ${theme.muted}Salin${theme.reset}`,
        boxWidth,
        theme.border
      )}`
    );
    lines.push(
      `${leftPad}${makeBoxRow(
        `${theme.muted}Tips: Shift+Drag seleksi teks · Shift+Enter/Ctrl+J baris baru · [/help] panduan${theme.reset}`,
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
  const entryLineOffsets = new Map();
  const contentWidth = Math.max(width - 4, 20);
  const collapsed = Boolean(state.collapsedBlocks);

  for (let entryIdx = 0; entryIdx < state.timeline.length; entryIdx++) {
    const entry = state.timeline[entryIdx];
    entryLineOffsets.set(entryIdx, lines.length);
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
      if (entry.reasoning || entry.text) {
        const modelLabel = entry.model || entry.telemetry?.model || state.config.model || "assistant";
        const asstHeader = `${theme.bold}${theme.cyan}■ ASSISTANT${theme.reset} ${theme.muted}· ${modelLabel}${theme.reset} `;
        const ruleLen = Math.max(contentWidth - visibleWidth(asstHeader), 2);
        lines.push(`  ${asstHeader}${theme.border}${"─".repeat(ruleLen)}${theme.reset}`);
      }
      if (entry.reasoning && state.config.showThinking !== false) {
        const thinkLines = wrapPlainText(entry.reasoning, Math.max(contentWidth - 4, 12));
        if (collapsed) {
          lines.push(
            `  ${theme.bold}${theme.violet}▸ THINKING${theme.reset} ${theme.muted}(${thinkLines.length} baris diringkas · /collapse untuk buka)${theme.reset}`
          );
        } else {
          lines.push(`  ${theme.bold}${theme.violet}■ THINKING${theme.reset}`);
          for (const tl of thinkLines) {
            lines.push(`  ${theme.border}│${theme.reset} ${theme.muted}${theme.italic}${tl}${theme.reset}`);
          }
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
        badge = `${theme.gold}⊘${theme.reset}`;
      } else {
        badge = `${theme.rose}✗${theme.reset}`;
      }

      const durTag =
        (verbose || collapsed) && typeof entry.durationMs === "number"
          ? ` ${theme.muted}(${entry.durationMs} ms)${theme.reset}`
          : "";
      if (collapsed && entry.status !== "confirm" && entry.status !== "running") {
        lines.push(
          `  ${badge} ${theme.bold}${theme.platinum}${truncateVisible(entry.summary, Math.max(contentWidth - 18, 12))}${theme.reset}${durTag} ${theme.muted}· ringkas${theme.reset}`
        );
        lines.push("");
        continue;
      }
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
        const expandDiff = Boolean(
          entry.showFullDiff || (state.pendingConfirm?.toolId === entry.id && state.pendingConfirm?.showFullDiff)
        );
        const maxDiff = expandDiff ? Number.POSITIVE_INFINITY : verbose ? 40 : showEditDiff ? 12 : 6;
        for (const l of oldLines.slice(0, maxDiff)) {
          lines.push(
            `  ${frameBorder}│${theme.reset} ${theme.rose}- ${truncateVisible(l, Math.max(contentWidth - 6, 10))}${theme.reset}`
          );
        }
        if (oldLines.length > maxDiff) {
          const hint = entry.status === "confirm" ? " · tekan [D] untuk diff penuh" : "";
          lines.push(`  ${frameBorder}│${theme.reset} ${theme.muted}  … (${oldLines.length - maxDiff} baris lama lainnya${hint})${theme.reset}`);
        }
        for (const l of newLines.slice(0, maxDiff)) {
          lines.push(
            `  ${frameBorder}│${theme.reset} ${theme.emerald}+ ${truncateVisible(l, Math.max(contentWidth - 6, 10))}${theme.reset}`
          );
        }
        if (newLines.length > maxDiff) {
          const hint = entry.status === "confirm" ? " · tekan [D] untuk diff penuh" : "";
          lines.push(`  ${frameBorder}│${theme.reset} ${theme.muted}  … (${newLines.length - maxDiff} baris baru lainnya${hint})${theme.reset}`);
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
        const diffHint = showEditDiff || showWriteDiff ? " · [D] Diff Penuh" : "";
        lines.push(`  ${frameBorder}│${theme.reset} ${theme.goldBright}Menunggu konfirmasi [Y] Izinkan · [N] Tolak · [A] Always${diffHint}…${theme.reset}`);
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

  return { lines, entryLineOffsets };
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
    `${theme.muted}Tokens ${theme.reset}${bg}${theme.platinum}${formatTokens(state.usageTotals.total)}${theme.reset}${bg}${theme.muted} (↑${formatTokens(state.usageTotals.prompt)} ↓${formatTokens(state.usageTotals.completion)})${theme.reset}`
  );

  // Active context usage meter (uses latest request prompt_tokens / active model context limit)
  let activePromptTokens = Number(state.lastPromptTokens) || 0;
  if (activePromptTokens <= 0 && Array.isArray(state.timeline)) {
    for (let i = state.timeline.length - 1; i >= 0; i--) {
      const pt = state.timeline[i]?.telemetry?.usage?.prompt_tokens;
      if (typeof pt === "number" && pt > 0) {
        activePromptTokens = pt;
        break;
      }
    }
  }
  const ctxLimit = getModelContextLimit(state.config.model);
  const usedPct = activePromptTokens > 0 ? Math.min(Math.round((activePromptTokens / ctxLimit) * 100), 100) : 0;
  const pctLabel = activePromptTokens > 0 && usedPct === 0 ? "<1%" : `${usedPct}%`;
  const barTotal = 10;
  const filled = Math.min(
    Math.max(Math.round((usedPct / 100) * barTotal), activePromptTokens > 0 ? 1 : 0),
    barTotal
  );
  const barColor = usedPct >= 80 ? theme.rose : usedPct >= 50 ? theme.gold : theme.emerald;
  const bar = `${barColor}${"█".repeat(filled)}${theme.muted}${"░".repeat(barTotal - filled)}${theme.reset}`;
  pushRow(`${theme.muted}Ctx    ${theme.reset}${bg}${bar}${bg} ${theme.muted}${pctLabel}${theme.reset}`);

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

  // Section 4: Live Mini-Trajectory (5-7 latest steps)
  const trajItems = buildTrajectoryItems(state.timeline);
  if (trajItems.length > 0 && rows.length + 3 <= bodyHeight) {
    pushSep();
    pushRow(
      `${theme.bold}${theme.gold}■ TRAJECTORY${theme.reset}${bg}${theme.muted} (${trajItems.length} · Ctrl+T)${theme.reset}`
    );
    const availTraj = Math.min(Math.max(bodyHeight - rows.length - 1, 1), 6);
    const recent = trajItems.slice(-availTraj);
    for (const item of recent) {
      const iconColor =
        item.status === "error"
          ? theme.rose
          : item.status === "running" || item.status === "confirm"
            ? theme.goldBright
            : item.kind === "turn"
              ? theme.gold
              : item.kind === "thinking"
                ? theme.violet
                : item.kind === "assistant"
                  ? theme.cyan
                  : theme.emerald;
      const dur = typeof item.durationMs === "number" ? ` ${item.durationMs}ms` : "";
      const maxLabel = Math.max(inner - 3 - dur.length, 6);
      pushRow(
        `${iconColor}${item.icon}${theme.reset}${bg} ${theme.silver}${truncateVisible(item.label, maxLabel)}${theme.reset}${bg}${theme.muted}${dur}${theme.reset}`
      );
    }
  }

  // Section 5: Quick Keys (only if vertical room remains)
  if (rows.length + 6 <= bodyHeight) {
    pushSep();
    pushRow(`${theme.bold}${theme.gold}■ SHORTCUTS${theme.reset}`);
    pushRow(`${theme.goldBright}Ctrl+P${theme.reset}${bg} ${theme.muted}Model Picker${theme.reset}`);
    pushRow(`${theme.goldBright}Ctrl+O${theme.reset}${bg} ${theme.muted}Workspace${theme.reset}`);
    pushRow(`${theme.goldBright}Ctrl+B${theme.reset}${bg} ${theme.muted}Toggle Sidebar${theme.reset}`);
    pushRow(`${theme.goldBright}Ctrl+T${theme.reset}${bg} ${theme.muted}Trajectory${theme.reset}`);
    pushRow(`${theme.goldBright}Ctrl+Y${theme.reset}${bg} ${theme.muted}Salin jawaban${theme.reset}`);
    if (rows.length + 1 <= bodyHeight) {
      pushRow(`${theme.cyan}/undo ${theme.reset}${bg} ${theme.muted}Batal edit${theme.reset}`);
    }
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
  const sidebarAutoHidden = state.sidebarOpen !== false && width < 104;
  const sidebarWidth = showSidebar ? 32 : 0;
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
    const hasDiffOpt =
      state.pendingConfirm.toolName === "edit_file" || state.pendingConfirm.toolName === "write_file";
    footerText = ` ${theme.goldBright}■ KONFIRMASI:${theme.reset} ${theme.silver}↑/↓ pilih · Enter konfirmasi · Shortcut Y/N/A${hasDiffOpt ? "/D" : ""}/Esc · PgUp/Dn/End scroll${theme.reset}`;
  } else if (state.busy) {
    footerText = ` ${theme.gold}■ AGENT BEKERJA...${theme.reset} ${theme.muted}· Ketik & Enter antrikan pesan · Ctrl+C batalkan · PgUp/Dn/End scroll${theme.reset}`;
  } else if (sidebarAutoHidden) {
    footerText = ` ${theme.muted}Enter kirim · Ctrl+Y salin · Ctrl+P model · End bawah · /help ${theme.gold}· Sidebar auto-hide (<104 kol)${theme.reset}`;
  } else {
    footerText = ` ${theme.muted}Enter kirim · Shift+Enter/Ctrl+J baris baru · Ctrl+Y salin · Ctrl+P model · Ctrl+B sidebar · /help${theme.reset}`;
  }
  const footerLine = padVisible(footerText, width, theme.bgBar);

  // 3. Bottom Composer OR Inline Approval Panel (sized to mainWidth!)
  const bottomBlock = [];
  let cursor = null;

  if (state.pendingConfirm) {
    const { toolName, summary, args } = state.pendingConfirm;
    const confirmOptions = getConfirmOptions(state.pendingConfirm);
    const selectedIdx =
      ((state.pendingConfirm.selectedIdx ?? 0) % confirmOptions.length + confirmOptions.length) %
      confirmOptions.length;
    const detail = toolName === "run_command" ? args.command : args.path || summary;
    bottomBlock.push(
      makeBoxTop(`KONFIRMASI: ${toolName.toUpperCase()}`, "↑↓/←→ PILIH · ENTER", mainWidth, theme.borderGold)
    );
    bottomBlock.push(makeBoxRow(`${theme.platinum}${detail}`, mainWidth, theme.borderGold));
    bottomBlock.push(makeBoxSep(mainWidth, theme.borderGold));
    confirmOptions.forEach((opt, idx) => {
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
      const qLine = ` ${theme.goldBright}■ ANTRIAN (${queued.length}):${theme.reset} ${theme.silver}${firstPreview}${theme.reset}${extra}`;
      bottomBlock.push(padVisible(qLine, mainWidth));
    }

    if (state.scrollOffset > 0 && state.hasUnreadBelow) {
      const unreadBar = ` ${theme.pillGold} ↓ Ada pesan baru · tekan End / Ctrl+↓ ${theme.reset}`;
      bottomBlock.push(padVisible(unreadBar, mainWidth));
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
        ? `↑ SCROLLED +${state.scrollOffset} · End ke bawah`
        : mainWidth >= 74
          ? "Enter kirim · Shift+Enter / Ctrl+J baris baru"
          : "Enter kirim · Ctrl+J baris baru";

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
  let contentLines;
  let entryLineOffsets = new Map();
  if (state.timeline.length === 0) {
    contentLines = renderWelcomeLines(state, mainWidth, viewportHeight);
  } else {
    const built = renderTimelineLines(state, mainWidth);
    contentLines = built.lines;
    entryLineOffsets = built.entryLineOffsets;
  }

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
  } else if (state.modal === "trajectory") {
    const items = buildTrajectoryItems(state.timeline);
    const sel = Math.min(Math.max(state.modalIdx, 0), Math.max(items.length - 1, 0));
    const peekOpen = Boolean(state.trajectoryPeek && items[sel]);
    const maxList = peekOpen ? 6 : 12;
    const winStart = Math.max(0, Math.min(sel - Math.floor(maxList / 2), Math.max(items.length - maxList, 0)));
    const visible = items.slice(winStart, winStart + maxList);
    const body = items.length
      ? visible.map((item, i) => {
          const realIdx = winStart + i;
          const selected = realIdx === sel;
          const bgColor = selected ? theme.bgSelected : theme.bgCard;
          const pointer = selected ? `${theme.goldBright}»${theme.reset}${bgColor}` : " ";
          const indent = item.kind === "turn" ? "" : "  ";
          const iconColor =
            item.status === "error"
              ? theme.rose
              : item.status === "running" || item.status === "confirm"
                ? theme.goldBright
                : item.kind === "turn"
                  ? theme.goldBright
                  : item.kind === "thinking"
                    ? theme.violet
                    : item.kind === "assistant"
                      ? theme.cyan
                      : theme.emerald;
          const durTag = typeof item.durationMs === "number" ? ` ${theme.muted}(${item.durationMs} ms)${theme.reset}` : "";
          const labelColor = selected ? `${theme.bold}${theme.platinum}` : item.kind === "turn" ? theme.platinum : theme.silver;
          return `${pointer} ${indent}${iconColor}${item.icon}${theme.reset}${bgColor} ${labelColor}${truncateVisible(item.label, 58)}${theme.reset}${bgColor}${durTag}`;
        })
      : [`${theme.muted}Belum ada langkah eksekusi pada sesi ini.${theme.reset}`];

    if (peekOpen) {
      const picked = items[sel];
      body.push(`${theme.border}${"─".repeat(64)}${theme.reset}`);
      body.push(`${theme.bold}${theme.gold}■ DETAIL:${theme.reset} ${theme.platinum}${truncateVisible(picked.label, 60)}${theme.reset}`);
      const detailLines = wrapPlainText(picked.detail || "", 76).slice(0, 5);
      for (const dl of detailLines) {
        body.push(`${theme.silver}${dl}${theme.reset}`);
      }
    }

    overlayModal(
      screenLines,
      width,
      height,
      `TRAJECTORY INSPECTOR · ${items.length} LANGKAH`,
      body,
      "↑/↓ pilih · Enter lompat ke timeline · Space intip detail · Esc tutup"
    );
  } else if (state.modal === "help") {
    const body = [
      `${theme.bold}${theme.gold}» NAVIGASI & INPUT${theme.reset}`,
      `  ${theme.goldBright}Enter${theme.reset}          ${theme.silver}Kirim prompt ke agent${theme.reset}`,
      `  ${theme.goldBright}Shift+Enter / Ctrl+J${theme.reset} ${theme.silver}Sisipkan baris baru (multiline)${theme.reset}`,
      `  ${theme.goldBright}Ctrl+Y${theme.reset}         ${theme.silver}Salin jawaban terakhir ke clipboard (/copy [code])${theme.reset}`,
      `  ${theme.goldBright}Ctrl+T${theme.reset}         ${theme.silver}Buka Trajectory Inspector & lompat langkah (/trajectory)${theme.reset}`,
      `  ${theme.goldBright}Ctrl+E${theme.reset}         ${theme.silver}Ringkas/buka blok thinking & tool saat input kosong (/collapse)${theme.reset}`,
      `  ${theme.goldBright}Shift + Drag${theme.reset}   ${theme.silver}Seleksi teks manual di terminal saat mouse aktif${theme.reset}`,
      `  ${theme.goldBright}Ctrl+P${theme.reset}         ${theme.silver}Buka interactive Model Picker${theme.reset}`,
      `  ${theme.goldBright}Ctrl+O${theme.reset}         ${theme.silver}Buka interactive Workspace Picker (/cd)${theme.reset}`,
      `  ${theme.goldBright}Ctrl+B${theme.reset}         ${theme.silver}Tampilkan / sembunyikan Sidebar kanan (/sidebar)${theme.reset}`,
      `  ${theme.goldBright}PgUp / PgDn${theme.reset}    ${theme.silver}Scroll riwayat chat (atau mouse wheel / Shift+↑↓)${theme.reset}`,
      `  ${theme.goldBright}End / Ctrl+↓${theme.reset}   ${theme.silver}Lompat langsung ke pesan paling bawah${theme.reset}`,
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

  return {
    frame,
    cursor,
    maxScroll,
    entryLineOffsets,
    totalContentLines: contentLines.length,
    viewportHeight,
  };
}

/**
 * Zero-dependency ANSI-aware text utilities & lightweight Markdown renderer.
 * Styled with the official AGENTIK Executive Command Center 24-bit TrueColor palette:
 * Deep Obsidian (#0B0F19) + Champagne Gold (#FDE68A / #F5C56B / #D99B38) + Platinum & Jewel Tones.
 */

const ANSI_RE = /\x1b\[[0-9;?]*[ -/]*[@-~]/g;

const fg = (r, g, b) => `\x1b[38;2;${r};${g};${b}m`;
const bg = (r, g, b) => `\x1b[48;2;${r};${g};${b}m`;

export function detectColorMode(env = process.env) {
  if (env.NO_COLOR !== undefined && env.NO_COLOR !== "") return "none";
  const forced = String(env.AGENTIK_COLOR_MODE || "").toLowerCase();
  if (forced === "basic" || forced === "16") return "basic";
  if (forced === "truecolor" || forced === "24bit") return "truecolor";
  const colorterm = String(env.COLORTERM || "").toLowerCase();
  if (colorterm.includes("truecolor") || colorterm.includes("24bit")) return "truecolor";
  if (env.WT_SESSION || env.TERM_PROGRAM || env.ConEmuANSI === "ON") return "truecolor";
  const term = String(env.TERM || "").toLowerCase();
  if (term === "dumb" || term === "linux" || term === "vt100") return "basic";
  return "truecolor";
}

export function createTheme(mode = detectColorMode()) {
  if (mode === "none") {
    return {
      reset: "",
      bold: "",
      dim: "",
      italic: "",
      goldBright: "",
      gold: "",
      amber: "",
      platinum: "",
      silver: "",
      muted: "",
      border: "",
      borderGold: "",
      emerald: "",
      cyan: "",
      violet: "",
      rose: "",
      fg: "",
      subtle: "",
      borderFocus: "",
      accent: "",
      accentAlt: "",
      green: "",
      yellow: "",
      red: "",
      bgObsidian: "",
      bgBar: "",
      bgCard: "",
      bgUser: "",
      bgSelected: "",
      bgCode: "",
      pillOk: "",
      pillDown: "",
      pillGold: "",
      pillBlue: "",
      pillDark: "",
    };
  }
  if (mode === "basic") {
    return {
      reset: "\x1b[0m",
      bold: "\x1b[1m",
      dim: "\x1b[2m",
      italic: "\x1b[3m",
      goldBright: "\x1b[93m",
      gold: "\x1b[33m",
      amber: "\x1b[33m",
      platinum: "\x1b[97m",
      silver: "\x1b[37m",
      muted: "\x1b[90m",
      border: "\x1b[37m",
      borderGold: "\x1b[93m",
      emerald: "\x1b[92m",
      cyan: "\x1b[96m",
      violet: "\x1b[95m",
      rose: "\x1b[91m",
      fg: "\x1b[37m",
      subtle: "\x1b[90m",
      borderFocus: "\x1b[93m",
      accent: "\x1b[93m",
      accentAlt: "\x1b[95m",
      green: "\x1b[92m",
      yellow: "\x1b[93m",
      red: "\x1b[91m",
      bgObsidian: "\x1b[40m",
      bgBar: "\x1b[40m",
      bgCard: "\x1b[40m",
      bgUser: "\x1b[100m",
      bgSelected: "\x1b[43m",
      bgCode: "\x1b[40m",
      pillOk: "\x1b[42m\x1b[30m\x1b[1m",
      pillDown: "\x1b[41m\x1b[97m\x1b[1m",
      pillGold: "\x1b[43m\x1b[30m\x1b[1m",
      pillBlue: "\x1b[44m\x1b[97m\x1b[1m",
      pillDark: "\x1b[100m\x1b[97m",
    };
  }
  return {
    reset: "\x1b[0m",
    bold: "\x1b[1m",
    dim: "\x1b[2m",
    italic: "\x1b[3m",

    // Official Agentik Executive Command Center Palette (agentik_cli.py)
    goldBright: fg(253, 230, 138), // #FDE68A
    gold: fg(245, 197, 107), // #F5C56B
    amber: fg(217, 155, 56), // #D99B38
    platinum: fg(248, 250, 252), // #F8FAFC
    silver: fg(203, 213, 225), // #CBD5E1
    muted: fg(128, 144, 168), // #8090A8 (enhanced legibility)
    border: fg(92, 112, 142), // #5C708E (crisp frame contrast)
    borderGold: fg(188, 148, 76), // #BC944C

    emerald: fg(52, 211, 153), // #34D399
    cyan: fg(56, 189, 248), // #38BDF8
    violet: fg(167, 139, 250), // #A78BFA
    rose: fg(251, 113, 133), // #FB7185

    // Semantic aliases
    fg: fg(226, 232, 240), // #E2E8F0
    subtle: fg(128, 144, 168), // #8090A8
    borderFocus: fg(188, 148, 76), // #BC944C (Gold frame)
    accent: fg(245, 197, 107), // #F5C56B (Gold accent)
    accentAlt: fg(167, 139, 250), // #A78BFA (Violet)
    green: fg(52, 211, 153), // #34D399 (Emerald)
    yellow: fg(253, 230, 138), // #FDE68A (Gold Bright)
    red: fg(251, 113, 133), // #FB7185 (Rose)

    // Deep Obsidian Surfaces
    bgObsidian: bg(11, 15, 25), // #0B0F19
    bgBar: bg(15, 21, 35), // #0F1523
    bgCard: bg(18, 25, 40), // #121928
    bgUser: bg(24, 32, 48), // #182030
    bgSelected: bg(52, 40, 18), // Warm dark gold highlight
    bgCode: bg(14, 19, 31), // #0E131F

    // Official Command Center Pill Badges
    pillOk: bg(6, 62, 46) + fg(110, 231, 183) + "\x1b[1m",
    pillDown: bg(76, 18, 30) + fg(253, 164, 175) + "\x1b[1m",
    pillGold: bg(66, 48, 16) + fg(253, 230, 138) + "\x1b[1m",
    pillBlue: bg(15, 42, 74) + fg(125, 211, 252) + "\x1b[1m",
    pillDark: bg(24, 32, 48) + fg(203, 213, 225),
  };
}

export const theme = createTheme();

export function paint(color, text) {
  return `${color}${text}${theme.reset}`;
}

export function stripAnsi(str) {
  return String(str).replace(ANSI_RE, "");
}

export function expandTabs(str, tabSize = 2) {
  return String(str ?? "").replace(/\t/g, " ".repeat(tabSize));
}

function isWideCodePoint(cp) {
  if (cp < 0x1100) return false;
  return (
    (cp >= 0x1100 && cp <= 0x115f) ||
    (cp >= 0x2329 && cp <= 0x232a) ||
    (cp >= 0x23e9 && cp <= 0x23fa) ||
    (cp >= 0x2e80 && cp <= 0x303e) ||
    (cp >= 0x3040 && cp <= 0xa4cf) ||
    (cp >= 0xac00 && cp <= 0xd7a3) ||
    (cp >= 0xf900 && cp <= 0xfaff) ||
    (cp >= 0xfe10 && cp <= 0xfe19) ||
    (cp >= 0xfe30 && cp <= 0xfe6f) ||
    (cp >= 0xff00 && cp <= 0xff60) ||
    (cp >= 0xffe0 && cp <= 0xffe6) ||
    (cp >= 0x1f300 && cp <= 0x1faff) ||
    (cp >= 0x20000 && cp <= 0x2fffd) ||
    (cp >= 0x30000 && cp <= 0x3fffd) ||
    cp === 0x26a1 // ⚡
  );
}

function isCombiningCodePoint(cp) {
  return (
    (cp >= 0x0300 && cp <= 0x036f) ||
    (cp >= 0x1ab0 && cp <= 0x1aff) ||
    (cp >= 0x1dc0 && cp <= 0x1dff) ||
    (cp >= 0x20d0 && cp <= 0x20ff) ||
    (cp >= 0xfe00 && cp <= 0xfe0f) ||
    cp === 0x200d
  );
}

export function charWidth(ch) {
  if (ch === "\t") return 2;
  const cp = ch.codePointAt(0);
  if (cp === undefined || cp < 32 || (cp >= 0x7f && cp < 0xa0)) return 0;
  if (isCombiningCodePoint(cp)) return 0;
  return isWideCodePoint(cp) ? 2 : 1;
}

export function visibleWidth(str) {
  const plain = expandTabs(stripAnsi(str));
  let width = 0;
  for (const ch of plain) {
    width += charWidth(ch);
  }
  return width;
}

export function truncateVisible(str, maxWidth) {
  if (maxWidth <= 0) return "";
  const normalized = expandTabs(str);
  if (visibleWidth(normalized) <= maxWidth) return normalized;

  let out = "";
  let width = 0;
  const s = normalized;
  const limit = Math.max(maxWidth - 1, 0);
  let i = 0;

  while (i < s.length) {
    if (s[i] === "\x1b") {
      ANSI_RE.lastIndex = i;
      const m = ANSI_RE.exec(s);
      if (m && m.index === i) {
        out += m[0];
        i += m[0].length;
        continue;
      }
    }
    const cp = s.codePointAt(i);
    const ch = String.fromCodePoint(cp);
    const w = charWidth(ch);
    if (width + w > limit) break;
    out += ch;
    width += w;
    i += ch.length;
  }

  return `${out}…${theme.reset}`;
}

export function padVisible(str, targetWidth, bgColor = "") {
  const truncated = truncateVisible(expandTabs(str), targetWidth);
  const w = visibleWidth(truncated);
  const pad = Math.max(targetWidth - w, 0);
  if (bgColor) {
    return `${bgColor}${truncated}${bgColor}${" ".repeat(pad)}${theme.reset}`;
  }
  return `${truncated}${" ".repeat(pad)}`;
}

/**
 * Wrap a plain text string (may contain newlines) into lines of at most `maxWidth` terminal columns.
 */
export function wrapPlainText(text, maxWidth) {
  const width = Math.max(maxWidth, 4);
  const rawLines = expandTabs(String(text ?? "").replace(/\r\n/g, "\n")).split("\n");
  const result = [];

  for (const raw of rawLines) {
    if (raw.length === 0) {
      result.push("");
      continue;
    }

    let current = "";
    let currentWidth = 0;

    for (const ch of raw) {
      const w = charWidth(ch);
      if (currentWidth + w > width) {
        const lastSpace = current.lastIndexOf(" ");
        if (lastSpace > Math.floor(current.length * 0.4) && ch !== " ") {
          result.push(current.slice(0, lastSpace));
          const remainder = current.slice(lastSpace + 1) + ch;
          current = remainder;
          currentWidth = visibleWidth(remainder);
        } else {
          result.push(current);
          current = ch === " " ? "" : ch;
          currentWidth = current ? w : 0;
        }
      } else {
        current += ch;
        currentWidth += w;
      }
    }
    result.push(current);
  }

  return result;
}

/**
 * Render inline markdown (**bold**, *italic*, `code`, [label](url)) into styled ANSI text.
 */
export function renderInlineMarkdown(line, baseColor = theme.silver) {
  let out = "";
  let i = 0;
  const s = expandTabs(line);

  while (i < s.length) {
    if (s[i] === "`") {
      const end = s.indexOf("`", i + 1);
      if (end !== -1) {
        const code = s.slice(i + 1, end);
        out += `${theme.bgCode}${theme.cyan} ${code} ${theme.reset}${baseColor}`;
        i = end + 1;
        continue;
      }
    }
    if (s[i] === "[") {
      const closeBracket = s.indexOf("](", i + 1);
      if (closeBracket !== -1) {
        const closeParen = s.indexOf(")", closeBracket + 2);
        if (closeParen !== -1) {
          const label = s.slice(i + 1, closeBracket);
          const url = s.slice(closeBracket + 2, closeParen);
          if (label && url && !label.includes("\n") && !url.includes("\n")) {
            if (label === url) {
              out += `${theme.cyan}${url}${theme.reset}${baseColor}`;
            } else {
              out += `${theme.cyan}${label}${theme.reset}${theme.muted} (${url})${theme.reset}${baseColor}`;
            }
            i = closeParen + 1;
            continue;
          }
        }
      }
    }
    if (s[i] === "*" && s[i + 1] === "*") {
      const end = s.indexOf("**", i + 2);
      if (end !== -1) {
        const boldText = s.slice(i + 2, end);
        out += `${theme.bold}${theme.platinum}${boldText}${theme.reset}${baseColor}`;
        i = end + 2;
        continue;
      }
    }
    if (s[i] === "*" && s[i + 1] !== "*" && s[i + 1] !== " ") {
      const end = s.indexOf("*", i + 1);
      if (end > i + 1 && s[end - 1] !== " ") {
        const italicText = s.slice(i + 1, end);
        out += `${theme.italic}${theme.platinum}${italicText}${theme.reset}${baseColor}`;
        i = end + 1;
        continue;
      }
    }
    out += s[i];
    i++;
  }

  return `${baseColor}${out}${theme.reset}`;
}

function parseTableCells(row) {
  const trimmed = row.trim();
  const inner = trimmed.replace(/^\|/, "").replace(/\|$/, "");
  return inner.split("|").map((cell) => cell.trim());
}

function isTableSeparatorRow(row) {
  const trimmed = row.trim();
  if (!trimmed.includes("|") || !trimmed.includes("-")) return false;
  const cells = parseTableCells(trimmed);
  return cells.length >= 2 && cells.every((c) => /^:?-{2,}:?$/.test(c));
}

function renderMarkdownTable(tableLines, maxWidth) {
  const headers = parseTableCells(tableLines[0]);
  const alignments = parseTableCells(tableLines[1]).map((c) => {
    if (c.startsWith(":") && c.endsWith(":")) return "center";
    if (c.endsWith(":")) return "right";
    return "left";
  });
  const colCount = headers.length;
  const bodyRows = tableLines.slice(2).map((line) => {
    const cells = parseTableCells(line);
    while (cells.length < colCount) cells.push("");
    return cells.slice(0, colCount);
  });

  const allRows = [headers, ...bodyRows];
  const naturalWidths = Array.from({ length: colCount }, (_, colIdx) =>
    Math.max(
      3,
      ...allRows.map((r) => visibleWidth(stripAnsi(renderInlineMarkdown(r[colIdx] || ""))))
    )
  );

  // Frame overhead: "│ " + (colCount - 1) * " │ " + " │" = colCount * 3 + 1
  const overhead = colCount * 3 + 1;
  const available = Math.max(maxWidth - overhead, colCount * 3);
  const totalNatural = naturalWidths.reduce((a, b) => a + b, 0);
  const colWidths = [...naturalWidths];

  if (totalNatural > available) {
    let remaining = available;
    for (let i = 0; i < colCount; i++) {
      const share = Math.max(3, Math.floor((naturalWidths[i] / totalNatural) * available));
      colWidths[i] = share;
      remaining -= share;
    }
    let idx = 0;
    while (remaining > 0) {
      colWidths[idx % colCount]++;
      remaining--;
      idx++;
    }
    while (remaining < 0) {
      let shrunk = false;
      for (let i = 0; i < colCount && remaining < 0; i++) {
        if (colWidths[i] > 3) {
          colWidths[i]--;
          remaining++;
          shrunk = true;
        }
      }
      if (!shrunk) break;
    }
  }

  const alignCell = (rendered, colWidth, align) => {
    const clipped = truncateVisible(rendered, colWidth);
    const w = visibleWidth(clipped);
    const pad = Math.max(colWidth - w, 0);
    if (align === "right") return `${" ".repeat(pad)}${clipped}`;
    if (align === "center") {
      const left = Math.floor(pad / 2);
      return `${" ".repeat(left)}${clipped}${" ".repeat(pad - left)}`;
    }
    return `${clipped}${" ".repeat(pad)}`;
  };

  const makeRule = (left, mid, right) =>
    `${theme.border}${left}${colWidths.map((w) => "─".repeat(w + 2)).join(mid)}${right}${theme.reset}`;

  const renderRow = (cells, isHeader) => {
    const baseColor = isHeader ? `${theme.bold}${theme.goldBright}` : theme.silver;
    const parts = cells.map((cell, idx) => {
      const styled = isHeader
        ? `${baseColor}${expandTabs(cell)}${theme.reset}`
        : renderInlineMarkdown(cell, theme.silver);
      return ` ${alignCell(styled, colWidths[idx], alignments[idx] || "left")} `;
    });
    return `${theme.border}│${theme.reset}${parts.join(`${theme.border}│${theme.reset}`)}${theme.border}│${theme.reset}`;
  };

  const out = [makeRule("┌", "┬", "┐"), renderRow(headers, true), makeRule("├", "┼", "┤")];
  for (const r of bodyRows) {
    out.push(renderRow(r, false));
  }
  out.push(makeRule("└", "┴", "┘"));
  return out;
}

/**
 * Render markdown text into wrapped ANSI lines fitting within `maxWidth`.
 * Uses crisp Command Center sharp box frames (┌─ ■ lang ──┐).
 */
export function renderMarkdownLines(text, maxWidth) {
  const width = Math.max(maxWidth, 12);
  const rawLines = expandTabs(String(text ?? "").replace(/\r\n/g, "\n")).split("\n");
  const out = [];
  let inCode = false;

  for (let i = 0; i < rawLines.length; i++) {
    const raw = rawLines[i];
    const fence = raw.match(/^\s*```(\S*)/);
    if (fence) {
      if (!inCode) {
        inCode = true;
        const codeLang = fence[1] || "code";
        const label = ` ■ ${codeLang} `;
        const barLen = Math.max(width - visibleWidth(label) - 2, 2);
        out.push(
          `${theme.border}┌─${theme.bold}${theme.gold}${label}${theme.reset}${theme.border}${"─".repeat(barLen)}${theme.reset}`
        );
      } else {
        inCode = false;
        out.push(`${theme.border}└${"─".repeat(Math.max(width - 1, 2))}${theme.reset}`);
      }
      continue;
    }

    if (inCode) {
      const wrapped = wrapPlainText(raw, Math.max(width - 4, 8));
      for (const wl of wrapped) {
        out.push(
          `${theme.border}│ ${theme.bgCode}${theme.platinum}${padVisible(wl, Math.max(width - 3, 6), theme.bgCode)}${theme.reset}`
        );
      }
      continue;
    }

    // Markdown table block
    if (raw.includes("|") && i + 1 < rawLines.length && isTableSeparatorRow(rawLines[i + 1])) {
      const tableLines = [raw, rawLines[i + 1]];
      let j = i + 2;
      while (j < rawLines.length && rawLines[j].trim() !== "" && rawLines[j].includes("|")) {
        tableLines.push(rawLines[j]);
        j++;
      }
      out.push(...renderMarkdownTable(tableLines, width));
      i = j - 1;
      continue;
    }

    // Horizontal rule (---, ***, ___)
    if (/^\s*(?:[-*_]\s*){3,}$/.test(raw)) {
      out.push(`${theme.border}${"─".repeat(width)}${theme.reset}`);
      continue;
    }

    // Blockquote (> text)
    const quote = raw.match(/^\s*>\s?(.*)$/);
    if (quote) {
      const wrapped = wrapPlainText(quote[1], Math.max(width - 3, 8));
      for (const wl of wrapped) {
        out.push(`${theme.borderGold}│${theme.reset} ${theme.italic}${renderInlineMarkdown(wl, theme.muted)}`);
      }
      continue;
    }

    const heading = raw.match(/^(#{1,6})\s+(.*)$/);
    if (heading) {
      const wrapped = wrapPlainText(heading[2], width);
      for (const wl of wrapped) {
        out.push(`${theme.bold}${theme.goldBright}${wl}${theme.reset}`);
      }
      continue;
    }

    const bullet = raw.match(/^(\s*)[-*]\s+(.*)$/);
    if (bullet) {
      const indent = " ".repeat(Math.min(bullet[1].length, 4));
      const wrapped = wrapPlainText(bullet[2], Math.max(width - indent.length - 2, 8));
      wrapped.forEach((wl, idx) => {
        const prefix = idx === 0 ? `${indent}${theme.gold}■${theme.reset} ` : `${indent}  `;
        out.push(`${prefix}${renderInlineMarkdown(wl)}`);
      });
      continue;
    }

    const numbered = raw.match(/^(\s*)(\d+\.)\s+(.*)$/);
    if (numbered) {
      const indent = " ".repeat(Math.min(numbered[1].length, 4));
      const numLabel = numbered[2];
      const hangPad = " ".repeat(numLabel.length + 1);
      const wrapped = wrapPlainText(numbered[3], Math.max(width - indent.length - numLabel.length - 1, 8));
      wrapped.forEach((wl, idx) => {
        const prefix = idx === 0 ? `${indent}${theme.gold}${numLabel}${theme.reset} ` : `${indent}${hangPad}`;
        out.push(`${prefix}${renderInlineMarkdown(wl)}`);
      });
      continue;
    }

    if (raw.trim() === "") {
      out.push("");
      continue;
    }

    const wrapped = wrapPlainText(raw, width);
    for (const wl of wrapped) {
      out.push(renderInlineMarkdown(wl));
    }
  }

  if (inCode) {
    out.push(`${theme.border}└${"─".repeat(Math.max(width - 1, 2))}${theme.reset}`);
  }

  return out;
}

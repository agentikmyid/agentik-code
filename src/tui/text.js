/**
 * Zero-dependency ANSI-aware text utilities & lightweight Markdown renderer.
 * Styled with the official AGENTIK Executive Command Center 24-bit TrueColor palette:
 * Deep Obsidian (#0B0F19) + Champagne Gold (#FDE68A / #F5C56B / #D99B38) + Platinum & Jewel Tones.
 */

const ANSI_RE = /\x1b\[[0-9;?]*[ -/]*[@-~]/g;

const fg = (r, g, b) => `\x1b[38;2;${r};${g};${b}m`;
const bg = (r, g, b) => `\x1b[48;2;${r};${g};${b}m`;

export const theme = {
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
  muted: fg(116, 132, 156), // #74849C
  border: fg(71, 88, 114), // #475872
  borderGold: fg(168, 132, 68), // #A88444

  emerald: fg(52, 211, 153), // #34D399
  cyan: fg(56, 189, 248), // #38BDF8
  violet: fg(167, 139, 250), // #A78BFA
  rose: fg(251, 113, 133), // #FB7185

  // Semantic aliases
  fg: fg(226, 232, 240), // #E2E8F0
  subtle: fg(116, 132, 156), // #74849C
  borderFocus: fg(168, 132, 68), // #A88444 (Gold frame)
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

export function paint(color, text) {
  return `${color}${text}${theme.reset}`;
}

export function stripAnsi(str) {
  return String(str).replace(ANSI_RE, "");
}

function isWideCodePoint(cp) {
  if (cp < 0x1100) return false;
  return (
    (cp >= 0x1100 && cp <= 0x115f) ||
    (cp >= 0x2329 && cp <= 0x232a) ||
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
  const cp = ch.codePointAt(0);
  if (cp === undefined || cp < 32 || (cp >= 0x7f && cp < 0xa0)) return 0;
  if (isCombiningCodePoint(cp)) return 0;
  return isWideCodePoint(cp) ? 2 : 1;
}

export function visibleWidth(str) {
  const plain = stripAnsi(str);
  let width = 0;
  for (const ch of plain) {
    width += charWidth(ch);
  }
  return width;
}

export function truncateVisible(str, maxWidth) {
  if (maxWidth <= 0) return "";
  if (visibleWidth(str) <= maxWidth) return String(str);

  let out = "";
  let width = 0;
  const s = String(str);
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
  const truncated = truncateVisible(str, targetWidth);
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
  const rawLines = String(text ?? "").replace(/\r\n/g, "\n").split("\n");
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
 * Render inline markdown (**bold**, `code`) into styled ANSI text.
 */
export function renderInlineMarkdown(line, baseColor = theme.silver) {
  let out = "";
  let i = 0;
  const s = String(line);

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
    if (s[i] === "*" && s[i + 1] === "*") {
      const end = s.indexOf("**", i + 2);
      if (end !== -1) {
        const boldText = s.slice(i + 2, end);
        out += `${theme.bold}${theme.platinum}${boldText}${theme.reset}${baseColor}`;
        i = end + 2;
        continue;
      }
    }
    out += s[i];
    i++;
  }

  return `${baseColor}${out}${theme.reset}`;
}

/**
 * Render markdown text into wrapped ANSI lines fitting within `maxWidth`.
 * Uses crisp Command Center sharp box frames (┌─ ■ lang ──┐).
 */
export function renderMarkdownLines(text, maxWidth) {
  const width = Math.max(maxWidth, 12);
  const rawLines = String(text ?? "").replace(/\r\n/g, "\n").split("\n");
  const out = [];
  let inCode = false;

  for (const raw of rawLines) {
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

    const heading = raw.match(/^(#{1,3})\s+(.*)$/);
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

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
      underline: "",
      strikethrough: "",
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
      underline: "\x1b[4m",
      strikethrough: "\x1b[9m",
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
    underline: "\x1b[4m",
    strikethrough: "\x1b[9m",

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

function updateAnsiState(state, seq) {
  if (!seq) return state;
  ANSI_RE.lastIndex = 0;
  let next = state;
  let m;
  while ((m = ANSI_RE.exec(seq)) !== null) {
    const code = m[0];
    if (code === "\x1b[0m" || code === "\x1b[m") {
      next = "";
    } else {
      next += code;
    }
  }
  return next;
}

/**
 * ANSI-aware word wrapper. Preserves active SGR styles across wrapped lines
 * and guarantees every returned line has visibleWidth(line) <= maxWidth.
 */
export function wrapAnsiText(ansiStr, maxWidth) {
  const width = Math.max(maxWidth, 4);
  const raw = expandTabs(String(ansiStr ?? "").replace(/\r\n/g, "\n"));
  const inputLines = raw.split("\n");
  const output = [];

  for (const line of inputLines) {
    // Tokenize into printable cells with attached leading ANSI sequences
    const cells = [];
    let pendingAnsi = "";
    let i = 0;
    while (i < line.length) {
      if (line[i] === "\x1b") {
        ANSI_RE.lastIndex = i;
        const m = ANSI_RE.exec(line);
        if (m && m.index === i) {
          pendingAnsi += m[0];
          i += m[0].length;
          continue;
        }
      }
      const cp = line.codePointAt(i);
      const ch = String.fromCodePoint(cp);
      cells.push({ ch, w: charWidth(ch), preAnsi: pendingAnsi });
      pendingAnsi = "";
      i += ch.length;
    }
    const trailingAnsi = pendingAnsi;

    if (cells.length === 0) {
      output.push("");
      continue;
    }

    // Group cells into space and non-space tokens
    const tokens = [];
    let idx = 0;
    while (idx < cells.length) {
      const isSpace = cells[idx].ch === " ";
      const start = idx;
      if (isSpace) {
        idx++;
      } else {
        while (idx < cells.length && cells[idx].ch !== " ") idx++;
      }
      const slice = cells.slice(start, idx);
      const tokWidth = slice.reduce((acc, c) => acc + c.w, 0);
      tokens.push({ isSpace, cells: slice, width: tokWidth });
    }

    let current = "";
    let currentWidth = 0;
    let activeAnsi = "";

    const flushLine = () => {
      const closed = activeAnsi ? `${current}${theme.reset}` : current;
      output.push(closed);
      current = activeAnsi;
      currentWidth = 0;
    };

    for (let t = 0; t < tokens.length; t++) {
      const tok = tokens[t];
      if (tok.isSpace) {
        const cell = tok.cells[0];
        if (currentWidth === 0 && output.length > 0 && t > 0) {
          // Skip leading break space on wrapped continuation lines, but keep ANSI state
          activeAnsi = updateAnsiState(activeAnsi, cell.preAnsi);
          current = activeAnsi;
          continue;
        }
        if (currentWidth + cell.w > width) {
          activeAnsi = updateAnsiState(activeAnsi, cell.preAnsi);
          flushLine();
          continue;
        }
        current += cell.preAnsi + cell.ch;
        activeAnsi = updateAnsiState(activeAnsi, cell.preAnsi);
        currentWidth += cell.w;
        continue;
      }

      if (currentWidth > 0 && currentWidth + tok.width > width) {
        flushLine();
      }

      if (tok.width <= width) {
        for (const c of tok.cells) {
          current += c.preAnsi + c.ch;
          activeAnsi = updateAnsiState(activeAnsi, c.preAnsi);
          currentWidth += c.w;
        }
      } else {
        // Hard-wrap single ultra-long token (e.g. URL/hash) cleanly
        for (const c of tok.cells) {
          if (currentWidth + c.w > width && currentWidth > 0) {
            flushLine();
          }
          current += c.preAnsi + c.ch;
          activeAnsi = updateAnsiState(activeAnsi, c.preAnsi);
          currentWidth += c.w;
        }
      }
    }

    if (trailingAnsi) {
      current += trailingAnsi;
      activeAnsi = updateAnsiState(activeAnsi, trailingAnsi);
    }
    const finalLine = activeAnsi ? `${current}${theme.reset}` : current;
    output.push(finalLine);
  }

  return output;
}

function repairStreamingLine(line) {
  let s = String(line ?? "");
  // Close unclosed inline backtick
  const backticks = (s.match(/`/g) || []).length;
  if (backticks % 2 === 1) s += "`";
  // Close unclosed **bold**
  const bolds = (s.match(/\*\*/g) || []).length;
  if (bolds % 2 === 1) s += "**";
  // Close unclosed ~~strike~~
  const strikes = (s.match(/~~/g) || []).length;
  if (strikes % 2 === 1) s += "~~";
  return s;
}

function stripMarkdownLinkUrl(rawUrl) {
  let u = String(rawUrl || "").trim();
  u = u.replace(/\s+(?:"[^"]*"|'[^']*')\s*$/, "").trim();
  u = u.replace(/^<(.+)>$/, "$1").trim();
  return u;
}

function unescapeMarkdown(value) {
  return String(value || "").replace(/\\([\\`*_{}[\]()#+\-.!~])/g, "$1");
}

function normalizeLinkTarget(value) {
  let v = unescapeMarkdown(stripMarkdownLinkUrl(value))
    .replace(/[`*_~]+/g, "")
    .trim()
    .replace(/^<(.+)>$/, "$1")
    .replace(/^(?:https?:\/\/|mailto:)/i, "")
    .replace(/^www\./i, "")
    .replace(/[.,;:!?]+$/, "")
    .replace(/\/+$/, "")
    .toLowerCase();
  try {
    v = decodeURI(v);
  } catch {
    // ignore malformed percent-encoding
  }
  return v;
}

function skipDuplicateParenUrl(str, startIdx, normTarget) {
  if (!normTarget) return startIdx;
  const rest = str.slice(startIdx);
  const m = /^(\s*\(([^)\n]+)\))/.exec(rest);
  if (m && normalizeLinkTarget(m[2]) === normTarget) {
    return startIdx + m[1].length;
  }
  return startIdx;
}

/**
 * Render inline markdown (**bold**, __bold__, *italic*, _italic_, ~~strike~~, `code`, [label](url))
 * into styled ANSI text.
 */
export function renderInlineMarkdown(line, baseColor = theme.silver) {
  let out = "";
  let i = 0;
  const s = expandTabs(line);

  while (i < s.length) {
    // Escaped markdown characters
    if (s[i] === "\\" && i + 1 < s.length && "*`_~[]\\".includes(s[i + 1])) {
      out += s[i + 1];
      i += 2;
      continue;
    }
    if (s[i] === "`") {
      const end = s.indexOf("`", i + 1);
      if (end !== -1) {
        const code = s.slice(i + 1, end);
        out += `${theme.cyan}${code}${theme.reset}${baseColor}`;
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
          const rawUrl = s.slice(closeBracket + 2, closeParen).trim();
          const url = stripMarkdownLinkUrl(rawUrl);
          if (label && url && !label.includes("\n") && !label.includes("]") && !url.includes("\n")) {
            const normLabel = normalizeLinkTarget(label);
            const normUrl = normalizeLinkTarget(url);
            const cleanLabel = unescapeMarkdown(label).replace(/[`*_~]+/g, "").trim();
            const isSameTarget = Boolean(normLabel && normUrl && normLabel === normUrl);
            const labelAlreadyHasUrl = Boolean(
              normUrl &&
                (cleanLabel.toLowerCase().includes(url.toLowerCase()) ||
                  (normUrl.length >= 4 && normLabel.includes(normUrl)))
            );
            if (isSameTarget) {
              const display = /^mailto:/i.test(url) ? cleanLabel : url;
              out += `${theme.underline}${theme.cyan}${display}${theme.reset}${baseColor}`;
            } else if (labelAlreadyHasUrl) {
              out += `${theme.underline}${theme.cyan}${cleanLabel}${theme.reset}${baseColor}`;
            } else {
              out += `${theme.underline}${theme.cyan}${unescapeMarkdown(label)}${theme.reset}${theme.muted} (${url})${theme.reset}${baseColor}`;
            }
            i = skipDuplicateParenUrl(s, closeParen + 1, normUrl);
            continue;
          }
        }
      }
    }
    // Deduplicate bare URL immediately followed by identical parenthetical URL, e.g. https://a.id (https://a.id)
    if ((s[i] === "h" || s[i] === "H") && /^https?:\/\//i.test(s.slice(i, i + 8))) {
      const urlMatch = /^(https?:\/\/[^\s<>()"']+)/.exec(s.slice(i));
      if (urlMatch) {
        const rawBare = urlMatch[1];
        const bareUrl = rawBare.replace(/[.,;:!?]+$/, "");
        const trailing = rawBare.slice(bareUrl.length);
        const nextIdx = skipDuplicateParenUrl(s, i + rawBare.length, normalizeLinkTarget(bareUrl));
        if (nextIdx > i + rawBare.length) {
          out += `${bareUrl}${trailing}`;
          i = nextIdx;
          continue;
        }
      }
    }
    if ((s[i] === "*" && s[i + 1] === "*") || (s[i] === "_" && s[i + 1] === "_")) {
      const marker = s.slice(i, i + 2);
      const end = s.indexOf(marker, i + 2);
      if (end > i + 2) {
        const inner = s.slice(i + 2, end);
        const styledInner = renderInlineMarkdown(inner, `${theme.bold}${theme.platinum}`);
        out += `${styledInner}${baseColor}`;
        i = end + 2;
        continue;
      }
    }
    if (s[i] === "~" && s[i + 1] === "~") {
      const end = s.indexOf("~~", i + 2);
      if (end > i + 2) {
        const strikeText = s.slice(i + 2, end);
        out += `${theme.strikethrough}${theme.muted}${strikeText}${theme.reset}${baseColor}`;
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
    if (s[i] === "_" && s[i + 1] !== "_" && s[i + 1] !== " ") {
      const prev = i > 0 ? s[i - 1] : " ";
      if (!/[A-Za-z0-9]/.test(prev)) {
        const end = s.indexOf("_", i + 1);
        const after = end !== -1 && end + 1 < s.length ? s[end + 1] : " ";
        if (end > i + 1 && s[end - 1] !== " " && !/[A-Za-z0-9]/.test(after)) {
          const italicText = s.slice(i + 1, end);
          out += `${theme.italic}${theme.platinum}${italicText}${theme.reset}${baseColor}`;
          i = end + 1;
          continue;
        }
      }
    }
    out += s[i];
    i++;
  }

  return `${baseColor}${out}${theme.reset}`;
}

const CODE_KEYWORDS = new Set([
  "const", "let", "var", "function", "return", "import", "export", "from", "default",
  "async", "await", "if", "else", "for", "while", "do", "switch", "case", "break",
  "continue", "class", "extends", "new", "try", "catch", "finally", "throw", "typeof",
  "instanceof", "in", "of", "true", "false", "null", "undefined", "void", "this",
  "interface", "type", "enum", "implements", "public", "private", "readonly",
  "def", "elif", "pass", "lambda", "with", "as", "yield", "None", "True", "False",
  "and", "or", "not", "is", "raise", "except", "struct", "fn", "pub", "mut", "impl",
  "match", "use", "mod", "package", "func", "go", "defer", "chan", "select", "range",
  "SELECT", "FROM", "WHERE", "INSERT", "INTO", "UPDATE", "DELETE", "CREATE", "TABLE",
  "JOIN", "LEFT", "RIGHT", "INNER", "ON", "GROUP", "ORDER", "BY", "LIMIT", "AS",
  "echo", "cd", "export", "fi", "then", "done", "esac",
]);

/**
 * Zero-dependency lightweight syntax highlighter for fenced code blocks.
 */
export function highlightCodeLine(line, lang = "") {
  const s = expandTabs(String(line ?? ""));
  if (!s) return "";
  const l = String(lang || "").toLowerCase();
  const isHashComment = ["py", "python", "sh", "bash", "shell", "zsh", "yaml", "yml", "toml", "ruby", "rb"].includes(l);
  const isSql = l === "sql";
  const isJson = l === "json" || l === "jsonc";

  let out = "";
  let i = 0;
  while (i < s.length) {
    // Line comments
    if (
      (s[i] === "/" && s[i + 1] === "/") ||
      (isHashComment && s[i] === "#") ||
      (isSql && s[i] === "-" && s[i + 1] === "-")
    ) {
      out += `${theme.muted}${theme.italic}${s.slice(i)}${theme.reset}`;
      break;
    }
    // Strings
    if (s[i] === '"' || s[i] === "'" || s[i] === "`") {
      const quote = s[i];
      let j = i + 1;
      while (j < s.length) {
        if (s[j] === "\\" && j + 1 < s.length) {
          j += 2;
          continue;
        }
        if (s[j] === quote) {
          j++;
          break;
        }
        j++;
      }
      const strLit = s.slice(i, j);
      const restTrimmed = s.slice(j).trimStart();
      const isJsonKey = isJson && quote === '"' && restTrimmed.startsWith(":");
      const col = isJsonKey ? theme.cyan : theme.emerald;
      out += `${col}${strLit}${theme.reset}`;
      i = j;
      continue;
    }
    // Numbers
    if (/[0-9]/.test(s[i]) && (i === 0 || !/[A-Za-z0-9_$]/.test(s[i - 1]))) {
      let j = i;
      while (j < s.length && /[0-9._xXa-fA-F]/.test(s[j])) j++;
      out += `${theme.amber}${s.slice(i, j)}${theme.reset}`;
      i = j;
      continue;
    }
    // Identifiers / keywords
    if (/[A-Za-z_$]/.test(s[i])) {
      let j = i;
      while (j < s.length && /[A-Za-z0-9_$]/.test(s[j])) j++;
      const word = s.slice(i, j);
      if (CODE_KEYWORDS.has(word)) {
        out += `${theme.violet}${theme.bold}${word}${theme.reset}`;
      } else if (s[j] === "(") {
        out += `${theme.cyan}${word}${theme.reset}`;
      } else {
        out += `${theme.platinum}${word}${theme.reset}`;
      }
      i = j;
      continue;
    }
    out += `${theme.silver}${s[i]}${theme.reset}`;
    i++;
  }
  return out;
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

  const alignCellLine = (rendered, colWidth, align) => {
    const clipped = visibleWidth(rendered) > colWidth ? truncateVisible(rendered, colWidth) : rendered;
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
    const wrappedCols = cells.map((cell, idx) => {
      const styled = renderInlineMarkdown(cell || "", baseColor);
      return wrapAnsiText(styled, colWidths[idx]);
    });
    const rowHeight = Math.max(1, ...wrappedCols.map((c) => c.length));
    const rowOut = [];
    for (let r = 0; r < rowHeight; r++) {
      const parts = wrappedCols.map((linesCol, idx) => {
        const seg = linesCol[r] || "";
        return ` ${alignCellLine(seg, colWidths[idx], alignments[idx] || "left")} `;
      });
      rowOut.push(
        `${theme.border}│${theme.reset}${parts.join(`${theme.border}│${theme.reset}`)}${theme.border}│${theme.reset}`
      );
    }
    return rowOut;
  };

  const out = [makeRule("┌", "┬", "┐"), ...renderRow(headers, true), makeRule("├", "┼", "┤")];
  for (const r of bodyRows) {
    out.push(...renderRow(r, false));
  }
  out.push(makeRule("└", "┴", "┘"));
  return out;
}

/**
 * Render markdown text into ANSI-wrapped lines fitting strictly within `maxWidth`.
 * Supports ANSI-aware word wrapping, streaming syntax repair, multi-line tables,
 * heading hierarchy, nested lists, task checkboxes, and lightweight code highlighting.
 */
export function renderMarkdownLines(text, maxWidth, options = {}) {
  const width = Math.max(maxWidth, 12);
  const streaming = Boolean(options?.streaming);
  const codeBlocksOut = Array.isArray(options?.codeBlocksOut) ? options.codeBlocksOut : null;
  const showCopyHint = Boolean(options?.showCopyHint) && !streaming;
  const rawLines = expandTabs(String(text ?? "").replace(/\r\n/g, "\n")).split("\n");
  const out = [];
  let inCode = false;
  let codeLang = "";
  let activeCodeBlock = null;

  const pushBlankIfNeeded = () => {
    if (out.length > 0 && out[out.length - 1] !== "") {
      out.push("");
    }
  };

  for (let i = 0; i < rawLines.length; i++) {
    const isLastLine = i === rawLines.length - 1;
    const raw = rawLines[i];
    const fence = raw.match(/^\s*```(\S*)/);
    if (fence) {
      if (!inCode) {
        pushBlankIfNeeded();
        inCode = true;
        codeLang = fence[1] || "code";
        const headerLineIndex = out.length;
        const label = ` ${codeLang} `;
        const copyBadge = showCopyHint ? " [salin] " : "";
        const canFitBadge = showCopyHint && width >= visibleWidth(label) + visibleWidth(copyBadge) + 6;
        if (canFitBadge) {
          const barLen = Math.max(width - visibleWidth(label) - visibleWidth(copyBadge) - 3, 2);
          out.push(
            `${theme.border}┌─${theme.bold}${theme.gold}${label}${theme.reset}${theme.border}${"─".repeat(barLen)}${theme.cyan}${copyBadge}${theme.border}─${theme.reset}`
          );
        } else {
          const barLen = Math.max(width - visibleWidth(label) - 2, 2);
          out.push(
            `${theme.border}┌─${theme.bold}${theme.gold}${label}${theme.reset}${theme.border}${"─".repeat(barLen)}${theme.reset}`
          );
        }
        if (codeBlocksOut) {
          activeCodeBlock = { headerLineIndex, lang: codeLang, rawLines: [] };
        }
      } else {
        inCode = false;
        codeLang = "";
        if (activeCodeBlock && codeBlocksOut) {
          codeBlocksOut.push({
            headerLineIndex: activeCodeBlock.headerLineIndex,
            lang: activeCodeBlock.lang,
            code: activeCodeBlock.rawLines.join("\n"),
          });
          activeCodeBlock = null;
        }
        out.push(`${theme.border}└${"─".repeat(Math.max(width - 1, 2))}${theme.reset}`);
      }
      continue;
    }

    if (inCode) {
      if (activeCodeBlock) activeCodeBlock.rawLines.push(raw);
      const highlighted = highlightCodeLine(raw, codeLang);
      const wrapped = wrapAnsiText(highlighted, Math.max(width - 2, 8));
      for (const wl of wrapped) {
        out.push(`${theme.border}│${theme.reset} ${wl}`);
      }
      continue;
    }

    const effectiveRaw = streaming && isLastLine ? repairStreamingLine(raw) : raw;

    // Markdown table block
    if (effectiveRaw.includes("|") && i + 1 < rawLines.length && isTableSeparatorRow(rawLines[i + 1])) {
      pushBlankIfNeeded();
      const tableLines = [effectiveRaw, rawLines[i + 1]];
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
    if (/^\s*(?:[-*_]\s*){3,}$/.test(effectiveRaw)) {
      out.push(`${theme.border}${"─".repeat(width)}${theme.reset}`);
      continue;
    }

    // Blockquote (> text)
    const quote = effectiveRaw.match(/^\s*>\s?(.*)$/);
    if (quote) {
      const styledQuote = renderInlineMarkdown(quote[1], `${theme.italic}${theme.muted}`);
      const wrapped = wrapAnsiText(styledQuote, Math.max(width - 2, 8));
      for (const wl of wrapped) {
        out.push(`${theme.borderGold}│${theme.reset} ${wl}`);
      }
      continue;
    }

    // Headings (#, ##, ###, ...)
    const heading = effectiveRaw.match(/^(#{1,6})\s+(.*)$/);
    if (heading) {
      pushBlankIfNeeded();
      const level = heading[1].length;
      const hColor =
        level === 1
          ? `${theme.bold}${theme.goldBright}`
          : level === 2
            ? `${theme.bold}${theme.gold}`
            : level === 3
              ? `${theme.bold}${theme.cyan}`
              : `${theme.bold}${theme.platinum}`;
      const styledHeading = renderInlineMarkdown(heading[2], hColor);
      const wrapped = wrapAnsiText(styledHeading, width);
      let maxW = 0;
      for (const wl of wrapped) {
        maxW = Math.max(maxW, visibleWidth(wl));
        out.push(wl);
      }
      if (level === 1 && maxW > 0) {
        out.push(`${theme.borderGold}${"─".repeat(Math.min(width, maxW))}${theme.reset}`);
      }
      continue;
    }

    // Task list & unordered bullets (-, *, +)
    const bullet = effectiveRaw.match(/^(\s*)[-*+]\s+(.*)$/);
    if (bullet) {
      const depth = Math.min(Math.floor(bullet[1].length / 2), 2);
      const indent = "  ".repeat(depth);
      let body = bullet[2];
      let marker = depth === 0 ? `${theme.gold}•${theme.reset} ` : depth === 1 ? `${theme.cyan}◦${theme.reset} ` : `${theme.muted}▪${theme.reset} `;
      const taskMatch = body.match(/^\[([ xX])\]\s+(.*)$/);
      if (taskMatch) {
        const checked = taskMatch[1].toLowerCase() === "x";
        marker = checked ? `${theme.emerald}✓${theme.reset} ` : `${theme.muted}☐${theme.reset} `;
        body = taskMatch[2];
      }
      const styled = renderInlineMarkdown(body, theme.silver);
      const wrapped = wrapAnsiText(styled, Math.max(width - indent.length - 2, 8));
      wrapped.forEach((wl, idx) => {
        const prefix = idx === 0 ? `${indent}${marker}` : `${indent}  `;
        out.push(`${prefix}${wl}`);
      });
      continue;
    }

    // Numbered list (1., 2., ...)
    const numbered = effectiveRaw.match(/^(\s*)(\d+\.)\s+(.*)$/);
    if (numbered) {
      const depth = Math.min(Math.floor(numbered[1].length / 2), 2);
      const indent = "  ".repeat(depth);
      const numLabel = numbered[2];
      const hangPad = " ".repeat(numLabel.length + 1);
      const styled = renderInlineMarkdown(numbered[3], theme.silver);
      const wrapped = wrapAnsiText(styled, Math.max(width - indent.length - numLabel.length - 1, 8));
      wrapped.forEach((wl, idx) => {
        const prefix = idx === 0 ? `${indent}${theme.gold}${numLabel}${theme.reset} ` : `${indent}${hangPad}`;
        out.push(`${prefix}${wl}`);
      });
      continue;
    }

    // Collapse consecutive blank lines
    if (effectiveRaw.trim() === "") {
      pushBlankIfNeeded();
      continue;
    }

    const styledPara = renderInlineMarkdown(effectiveRaw, theme.silver);
    const wrapped = wrapAnsiText(styledPara, width);
    for (const wl of wrapped) {
      out.push(wl);
    }
  }

  if (inCode) {
    if (activeCodeBlock && codeBlocksOut) {
      codeBlocksOut.push({
        headerLineIndex: activeCodeBlock.headerLineIndex,
        lang: activeCodeBlock.lang,
        code: activeCodeBlock.rawLines.join("\n"),
      });
      activeCodeBlock = null;
    }
    out.push(`${theme.border}└${"─".repeat(Math.max(width - 1, 2))}${theme.reset}`);
  }

  return out;
}

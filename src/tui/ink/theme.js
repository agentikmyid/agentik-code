import { detectColorMode } from "../text.js";

/**
 * AGENTIK Executive Command Center color tokens & built-in GitHub/dev theme presets.
 * Zero runtime overhead: every palette object is pre-allocated and cached by mode + theme.
 */
export const DEFAULT_THEME = "obsidian-gold";
export const DEFAULT_ICON_MODE = "unicode";
export const ICON_MODES = Object.freeze(["unicode", "nerd"]);

const ICON_SETS = Object.freeze({
  unicode: Object.freeze({
    mode: "unicode",
    brand: "■",
    session: "■",
    workspace: "■",
    modified: "■",
    folder: "",
    branch: "",
    model: "",
    check: "✓",
    cross: "✗",
    toolEdit: "✎",
    toolExec: "$",
    toolRead: "◇",
    toolOther: "▪",
  }),
  nerd: Object.freeze({
    mode: "nerd",
    brand: "\uf489",
    session: "\uf0e7",
    workspace: "\uf07b",
    modified: "\uf440",
    folder: "\uf07b ",
    branch: "\ue725 ",
    model: "\uf2db ",
    check: "\uf00c",
    cross: "\uf00d",
    toolEdit: "\uf044",
    toolExec: "\uf489",
    toolRead: "\uf002",
    toolOther: "\uf0ad",
  }),
});

export function resolveIconMode(input) {
  if (!input) return DEFAULT_ICON_MODE;
  const cleaned = String(input).trim().toLowerCase().replace(/[\s_]+/g, "-");
  if (["unicode", "default", "standard", "off", "false", "0"].includes(cleaned)) return "unicode";
  if (["nerd", "nerdfont", "nerdfonts", "nerd-font", "nerd-fonts", "nf", "on", "true", "1"].includes(cleaned)) {
    return "nerd";
  }
  return null;
}

export function getInkIcons(mode = DEFAULT_ICON_MODE) {
  const resolved = resolveIconMode(mode) || DEFAULT_ICON_MODE;
  return ICON_SETS[resolved] || ICON_SETS.unicode;
}

export const THEME_PRESETS = Object.freeze([
  {
    id: "obsidian-gold",
    label: "Obsidian Gold",
    desc: "Default AGENTIK Executive Command Center",
    tokens: {
      bg: "#08090A",
      surface: "#0F1011",
      border: "#27272A",
      borderActive: "#EAB308",
      gold: "#EAB308",
      goldBright: "#FACC15",
      indigo: "#6366F1",
      emerald: "#10B981",
      rose: "#F43F5E",
      cyan: "#38BDF8",
      amber: "#F59E0B",
      text: "#E2E8F0",
      muted: "#828FA3",
      subtle: "#47505E",
      diffAddBg: "#0D281E",
      diffDelBg: "#2E1219",
    },
  },
  {
    id: "opencode",
    label: "OpenCode Dark",
    desc: "Arang pekat minimalis & aksen peach ala OpenCode",
    tokens: {
      bg: "#0A0A0A",
      surface: "#141414",
      border: "#262626",
      borderActive: "#FAB283",
      gold: "#FAB283",
      goldBright: "#FAB283",
      indigo: "#9D7CD8",
      emerald: "#7FD88F",
      rose: "#E06C75",
      cyan: "#5C9CF5",
      amber: "#F5A742",
      text: "#EEEEEE",
      muted: "#8C8C8C",
      subtle: "#4F4F4F",
      diffAddBg: "#11281A",
      diffDelBg: "#2D1519",
    },
  },
  {
    id: "vesper",
    label: "Vesper",
    desc: "Hitam bersih dengan aksen amber hangat & mint",
    tokens: {
      bg: "#101010",
      surface: "#161616",
      border: "#282828",
      borderActive: "#FFC799",
      gold: "#FFC799",
      goldBright: "#FFC799",
      indigo: "#A0A0A0",
      emerald: "#99FFE4",
      rose: "#FF8080",
      cyan: "#99FFE4",
      amber: "#FFC799",
      text: "#FFFFFF",
      muted: "#8E8E8E",
      subtle: "#525252",
      diffAddBg: "#122B24",
      diffDelBg: "#2E1616",
    },
  },
  {
    id: "github-dark",
    label: "GitHub Dark",
    desc: "Kontras tinggi ala GitHub Primer Dark",
    tokens: {
      bg: "#0D1117",
      surface: "#161B22",
      border: "#30363D",
      borderActive: "#58A6FF",
      gold: "#D29922",
      goldBright: "#E3B341",
      indigo: "#8957E5",
      emerald: "#3FB950",
      rose: "#F85149",
      cyan: "#58A6FF",
      amber: "#D29922",
      text: "#E6EDF3",
      muted: "#8B949E",
      subtle: "#4E5660",
      diffAddBg: "#12261E",
      diffDelBg: "#2D1619",
    },
  },
  {
    id: "github-dimmed",
    label: "GitHub Dimmed",
    desc: "Lembut & nyaman lama ala GitHub Dimmed",
    tokens: {
      bg: "#22272E",
      surface: "#2D333B",
      border: "#444C56",
      borderActive: "#539BF5",
      gold: "#C69026",
      goldBright: "#E09B13",
      indigo: "#986EE2",
      emerald: "#57AB5A",
      rose: "#F47067",
      cyan: "#539BF5",
      amber: "#C69026",
      text: "#C5D1DE",
      muted: "#909DAB",
      subtle: "#5C6673",
      diffAddBg: "#1B3126",
      diffDelBg: "#382124",
    },
  },
  {
    id: "tokyo-night",
    label: "Tokyo Night",
    desc: "Nuansa biru malam modern populer di GitHub",
    tokens: {
      bg: "#1A1B26",
      surface: "#24283B",
      border: "#414868",
      borderActive: "#7AA2F7",
      gold: "#E0AF68",
      goldBright: "#F7C679",
      indigo: "#BB9AF7",
      emerald: "#9ECE6A",
      rose: "#F7768E",
      cyan: "#7DCFFF",
      amber: "#FF9E64",
      text: "#C0CAF5",
      muted: "#8691BD",
      subtle: "#525A7B",
      diffAddBg: "#1D2C26",
      diffDelBg: "#331E29",
    },
  },
  {
    id: "catppuccin-mocha",
    label: "Catppuccin Mocha",
    desc: "Pastel hangat modern dengan kontras halus",
    tokens: {
      bg: "#1E1E2E",
      surface: "#181825",
      border: "#45475A",
      borderActive: "#CBA6F7",
      gold: "#F9E2AF",
      goldBright: "#F9E2AF",
      indigo: "#CBA6F7",
      emerald: "#A6E3A1",
      rose: "#F38BA8",
      cyan: "#89DCEB",
      amber: "#FAB387",
      text: "#CDD6F4",
      muted: "#939AB7",
      subtle: "#585D73",
      diffAddBg: "#1F3028",
      diffDelBg: "#341F2B",
    },
  },
  {
    id: "dracula",
    label: "Dracula",
    desc: "Ungu klasik & neon pastel tajam",
    tokens: {
      bg: "#282A36",
      surface: "#21222C",
      border: "#44475A",
      borderActive: "#BD93F9",
      gold: "#F1FA8C",
      goldBright: "#F1FA8C",
      indigo: "#BD93F9",
      emerald: "#50FA7B",
      rose: "#FF5555",
      cyan: "#8BE9FD",
      amber: "#FFB86C",
      text: "#F8F8F2",
      muted: "#8E9ED4",
      subtle: "#5A6794",
      diffAddBg: "#1E3629",
      diffDelBg: "#3B2028",
    },
  },
  {
    id: "one-dark",
    label: "One Dark Pro",
    desc: "Klasik Atom/VS Code gelap seimbang",
    tokens: {
      bg: "#282C34",
      surface: "#21252B",
      border: "#3E4451",
      borderActive: "#61AFEF",
      gold: "#E5C07B",
      goldBright: "#E5C07B",
      indigo: "#C678DD",
      emerald: "#98C379",
      rose: "#E06C75",
      cyan: "#56B6C2",
      amber: "#D19A66",
      text: "#D2D8E4",
      muted: "#929BAA",
      subtle: "#5D6573",
      diffAddBg: "#233329",
      diffDelBg: "#3A2429",
    },
  },
  {
    id: "rose-pine",
    label: "Rosé Pine",
    desc: "Ungu gelap elegan dengan aksen rose & gold",
    tokens: {
      bg: "#191724",
      surface: "#1F1D2E",
      border: "#403D52",
      borderActive: "#EBBCBA",
      gold: "#F6C177",
      goldBright: "#F6C177",
      indigo: "#C4A7E7",
      emerald: "#9CCFD8",
      rose: "#EB6F92",
      cyan: "#9CCFD8",
      amber: "#F6C177",
      text: "#E0DEF4",
      muted: "#908CAA",
      subtle: "#58546E",
      diffAddBg: "#1E2E35",
      diffDelBg: "#351E2C",
    },
  },
  {
    id: "kanagawa",
    label: "Kanagawa",
    desc: "Nuansa tinta Jepang hangat & kalem",
    tokens: {
      bg: "#1F1F28",
      surface: "#2A2A37",
      border: "#363646",
      borderActive: "#DCA561",
      gold: "#DCA561",
      goldBright: "#E6C384",
      indigo: "#957FB8",
      emerald: "#98BB6C",
      rose: "#E46876",
      cyan: "#7E9CD8",
      amber: "#FFA066",
      text: "#DCD7BA",
      muted: "#9B998F",
      subtle: "#605F58",
      diffAddBg: "#232E24",
      diffDelBg: "#362127",
    },
  },
  {
    id: "nord",
    label: "Nord",
    desc: "Palet arktik biru-abu kalem & minimalis",
    tokens: {
      bg: "#2E3440",
      surface: "#3B4252",
      border: "#4C566A",
      borderActive: "#88C0D0",
      gold: "#EBCB8B",
      goldBright: "#EBCB8B",
      indigo: "#B48EAD",
      emerald: "#A3BE8C",
      rose: "#BF616A",
      cyan: "#88C0D0",
      amber: "#D08770",
      text: "#ECEFF4",
      muted: "#95AFCB",
      subtle: "#5E738C",
      diffAddBg: "#2A3B36",
      diffDelBg: "#3F2B34",
    },
  },
  {
    id: "gruvbox-dark",
    label: "Gruvbox Dark",
    desc: "Retro hangat dengan aksen amber & hijau",
    tokens: {
      bg: "#282828",
      surface: "#32302F",
      border: "#504945",
      borderActive: "#FABD2F",
      gold: "#D79921",
      goldBright: "#FABD2F",
      indigo: "#D3869B",
      emerald: "#B8BB26",
      rose: "#FB4934",
      cyan: "#83A598",
      amber: "#FE8019",
      text: "#EBDBB2",
      muted: "#A89984",
      subtle: "#6E6258",
      diffAddBg: "#2C3320",
      diffDelBg: "#3D221F",
    },
  },
]);

const BASE_PALETTES = {
  none: {
    mode: "none",
    bg: undefined,
    surface: undefined,
    border: undefined,
    borderActive: undefined,
    gold: undefined,
    goldBright: undefined,
    indigo: undefined,
    emerald: undefined,
    rose: undefined,
    cyan: undefined,
    amber: undefined,
    text: undefined,
    muted: undefined,
    subtle: undefined,
    diffAddBg: undefined,
    diffDelBg: undefined,
    dim: true,
  },
  basic: {
    mode: "basic",
    bg: undefined,
    surface: undefined,
    border: "gray",
    borderActive: "yellow",
    gold: "yellow",
    goldBright: "yellowBright",
    indigo: "blueBright",
    emerald: "green",
    rose: "red",
    cyan: "cyan",
    amber: "yellow",
    text: "white",
    muted: "gray",
    subtle: "gray",
    diffAddBg: undefined,
    diffDelBg: undefined,
    dim: true,
  },
};

const TRUECOLOR_CACHE = new Map(
  THEME_PRESETS.map((preset) => [
    preset.id,
    Object.freeze({ mode: "truecolor", theme: preset.id, ...preset.tokens, dim: true }),
  ])
);

export function resolveThemeName(input) {
  if (!input) return DEFAULT_THEME;
  const cleaned = String(input).trim().toLowerCase().replace(/[\s_]+/g, "-");
  const exact = THEME_PRESETS.find((t) => t.id === cleaned || t.label.toLowerCase().replace(/[\s_]+/g, "-") === cleaned);
  if (exact) return exact.id;
  if (cleaned === "obsidian" || cleaned === "default" || cleaned === "gold") return "obsidian-gold";
  if (cleaned === "oc" || cleaned === "open-code" || cleaned === "opencode-dark") return "opencode";
  if (cleaned === "github" || cleaned === "gh") return "github-dark";
  if (cleaned === "catppuccin" || cleaned === "mocha") return "catppuccin-mocha";
  if (cleaned === "tokyo") return "tokyo-night";
  if (cleaned === "onedark" || cleaned === "one-dark-pro") return "one-dark";
  if (cleaned === "rose" || cleaned === "rosepine" || cleaned === "rosé-pine") return "rose-pine";
  if (cleaned === "gruvbox") return "gruvbox-dark";
  return null;
}

export function getInkPalette(themeNameOrEnv = DEFAULT_THEME, env = process.env) {
  let themeName = DEFAULT_THEME;
  let resolvedEnv = env;
  if (themeNameOrEnv && typeof themeNameOrEnv === "object") {
    resolvedEnv = themeNameOrEnv;
  } else if (themeNameOrEnv) {
    themeName = resolveThemeName(themeNameOrEnv) || DEFAULT_THEME;
  }
  const mode = detectColorMode(resolvedEnv);
  if (mode === "none") return BASE_PALETTES.none;
  if (mode === "basic") return BASE_PALETTES.basic;
  return TRUECOLOR_CACHE.get(themeName) || TRUECOLOR_CACHE.get(DEFAULT_THEME);
}

/**
 * Converts a #RRGGBB hex color into an ANSI truecolor background escape (SGR 48;2).
 * Returns an empty string for invalid or non-hex values.
 */
export function hexToBgAnsi(hex) {
  const m = /^#([0-9a-fA-F]{6})$/.exec(String(hex || "").trim());
  if (!m) return "";
  const n = parseInt(m[1], 16);
  const r = (n >> 16) & 255;
  const g = (n >> 8) & 255;
  const b = n & 255;
  return `\x1b[48;2;${r};${g};${b}m`;
}

/**
 * Paints spare bottom row(s) left unpainted on Windows (rawRows > renderRows)
 * using the exact SGR background color of the active theme, without moving Ink's
 * cursor or scrolling the terminal buffer.
 */
export function buildBottomRowFillEscape(rawRows, renderRows, bgHex) {
  const total = Math.max(0, Math.floor(Number(rawRows) || 0));
  const rendered = Math.max(0, Math.floor(Number(renderRows) || 0));
  if (total <= rendered) return "";
  const sgrBg = hexToBgAnsi(bgHex);
  if (!sgrBg) return "";
  let seq = "\x1b7";
  for (let r = rendered + 1; r <= total; r++) {
    seq += `\x1b[${r};1H${sgrBg}\x1b[2K`;
  }
  seq += "\x1b[0m\x1b8";
  return seq;
}

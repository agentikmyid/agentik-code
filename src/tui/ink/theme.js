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
      muted: "#94A3B8",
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
      text: "#ADBAC7",
      muted: "#768390",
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
      muted: "#565F89",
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
      muted: "#6272A4",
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
      muted: "#6C7086",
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
      muted: "#81A1C1",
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
      muted: "#928374",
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
  if (cleaned === "github" || cleaned === "gh") return "github-dark";
  if (cleaned === "catppuccin" || cleaned === "mocha") return "catppuccin-mocha";
  if (cleaned === "tokyo") return "tokyo-night";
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

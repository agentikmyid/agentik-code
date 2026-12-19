import { detectColorMode } from "../text.js";

/**
 * AGENTIK Executive Command Center color tokens for Ink components.
 * Aligned with Google DESIGN.md (Obsidian #08090A, Surface #0F1011,
 * Indigo #6366F1, Emerald #10B981) + Champagne Gold accents.
 */
export function getInkPalette(env = process.env) {
  const mode = detectColorMode(env);
  if (mode === "none") {
    return {
      mode,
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
    };
  }
  if (mode === "basic") {
    return {
      mode,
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
    };
  }
  return {
    mode,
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
    dim: true,
  };
}

import React from "react";
import { render, renderToString } from "ink";
import { applyClassicWindowsConsoleFont } from "./console.js";
import {
  buildTrajectoryItems,
  extractCopyTarget,
  getAtMentionContext,
  getModelContextLimit,
  getSlashSuggestions,
  resolveSlashEnter,
} from "./constants.js";
import { AgentikTuiApp, AgentikTuiView } from "./ink/App.js";

export {
  AgentikTuiApp,
  AgentikTuiView,
  buildTrajectoryItems,
  extractCopyTarget,
  getAtMentionContext,
  getModelContextLimit,
  getSlashSuggestions,
  resolveSlashEnter,
};

/**
 * Render a single TUI frame to an ANSI string using Ink's renderToString.
 * Returns { frame, maxScroll, entryLineOffsets, totalContentLines, viewportHeight, cursor }.
 */
export function renderTuiFrame(state, cols = 100, rows = 30) {
  let layout = {
    entryLineOffsets: new Map(),
    totalContentLines: 0,
    viewportHeight: Math.max(5, rows - 8),
    maxScroll: 0,
  };
  const frame = renderToString(
    React.createElement(AgentikTuiView, {
      state,
      cols,
      rows,
      onLayout: (next) => {
        layout = next;
      },
    }),
    { columns: cols }
  );
  const isFocused = !state.modal && !state.pendingConfirm;
  return {
    frame,
    maxScroll: layout.maxScroll,
    entryLineOffsets: layout.entryLineOffsets,
    totalContentLines: layout.totalContentLines,
    viewportHeight: layout.viewportHeight,
    cursor: isFocused ? { row: Math.max(1, rows - 2), col: 5 } : null,
  };
}

/**
 * Run the full-screen Ink TUI with AGENTIK Executive Command Center theme.
 */
export async function runTuiApp({ workspaceRoot, config, usageTotals, initialSession = null }) {
  const stdout = process.stdout;
  let exitCode = 0;
  let restored = false;

  const restoreTerminal = () => {
    if (restored) return;
    restored = true;
    try {
      // Restore bracketed paste, cursor, OSC 11/10 default colors, and exit alternate screen
      stdout.write("\x1b[?2004l\x1b[?25h\x1b]111\x07\x1b]110\x07\x1b[?1049l");
    } catch {
      // ignore
    }
  };

  // Apply classic Windows console font (Consolas 20 + UTF-8) if not inside Windows Terminal / VS Code
  applyClassicWindowsConsoleFont();

  // Enter alternate screen + Obsidian Dark (#08090A) & crisp foreground (#E2E8F0) + window title
  stdout.write(
    "\x1b[?1049h\x1b]0;AgentikCode\x07\x1b]11;#08090A\x07\x1b]10;#E2E8F0\x07\x1b[2J\x1b[H"
  );
  process.on("exit", restoreTerminal);

  try {
    const instance = render(
      React.createElement(AgentikTuiApp, {
        workspaceRoot,
        config,
        usageTotals,
        initialSession,
        onExitCode: (code) => {
          exitCode = code;
        },
      }),
      {
        exitOnCtrlC: false,
        patchConsole: false,
      }
    );
    await instance.waitUntilExit();
  } finally {
    process.off("exit", restoreTerminal);
    restoreTerminal();
  }

  return exitCode;
}

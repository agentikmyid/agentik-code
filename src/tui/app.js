import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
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
import { getInkPalette, hexToBgAnsi } from "./ink/theme.js";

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
    visibleClickTargets: layout.visibleClickTargets || [],
    cursor: isFocused ? { row: Math.max(1, rows - 2), col: 5 } : null,
  };
}

/**
 * Filters SGR mouse escape sequences (\x1b[<btn;x;yM/m) from a raw stdin stream,
 * forwarding wheel up/down events to `onMouseWheel` and passing all keyboard/paste
 * bytes cleanly through to Ink.
 */
export function createMouseFilteringStdin(realStdin, onMouseWheel, onMousePointer) {
  const proxy = new PassThrough();
  let pending = "";
  const sgrMouseRe = /\x1b\[<(\d+);(\d+);(\d+)([Mm])/g;

  Object.defineProperty(proxy, "isTTY", {
    get: () => Boolean(realStdin.isTTY),
  });
  Object.defineProperty(proxy, "isRaw", {
    get: () => Boolean(realStdin.isRaw),
  });
  let attached = false;
  const onData = (chunk) => {
    const str = pending + (typeof chunk === "string" ? chunk : chunk.toString("utf8"));
    pending = "";

    // Hold an incomplete SGR mouse sequence at the tail (e.g. "\x1b[<64;12")
    const partialIdx = str.lastIndexOf("\x1b[<");
    let body = str;
    if (partialIdx !== -1) {
      const tail = str.slice(partialIdx);
      if (!/^\x1b\[<\d+;\d+;\d+[Mm]/.test(tail) && /^\x1b\[<[\d;]*$/.test(tail)) {
        body = str.slice(0, partialIdx);
        pending = tail;
      }
    }

    let filtered = "";
    let lastIdx = 0;
    sgrMouseRe.lastIndex = 0;
    let match;
    while ((match = sgrMouseRe.exec(body)) !== null) {
      if (match.index > lastIdx) {
        filtered += body.slice(lastIdx, match.index);
      }
      const btn = Number(match[1]);
      const x = Number(match[2]);
      const y = Number(match[3]);
      const action = match[4];
      if (action === "M" && (btn & 64) !== 0 && typeof onMouseWheel === "function") {
        onMouseWheel((btn & 1) === 0 ? "up" : "down");
      } else if (typeof onMousePointer === "function" && (btn & 64) === 0) {
        const baseBtn = btn & 3;
        const isDrag = (btn & 32) !== 0;
        if (action === "M" && baseBtn === 0) {
          onMousePointer({ action: isDrag ? "drag" : "down", x, y });
        } else if (action === "m" && baseBtn === 0) {
          onMousePointer({ action: "up", x, y });
        }
      }
      lastIdx = sgrMouseRe.lastIndex;
    }
    if (lastIdx < body.length) {
      filtered += body.slice(lastIdx);
    }
    if (filtered.length > 0) {
      proxy.write(filtered);
    }
  };

  const attach = () => {
    if (attached) return;
    attached = true;
    realStdin.on("data", onData);
    realStdin.resume?.();
  };
  const detach = () => {
    if (!attached) return;
    attached = false;
    realStdin.off("data", onData);
    // Pause BEFORE leaving raw mode so Windows libuv stops reading cleanly
    // instead of starting a blocking cooked-mode ReadConsoleW thread.
    realStdin.pause?.();
  };

  proxy.setRawMode = (mode) => {
    if (mode) {
      // Enable raw mode BEFORE attaching data listener so Windows conhost/cmd.exe
      // does not start a blocking cooked-mode ReadConsoleW call first.
      const res = typeof realStdin.setRawMode === "function" ? realStdin.setRawMode(true) : proxy;
      attach();
      return res;
    }
    detach();
    if (typeof realStdin.setRawMode === "function") {
      return realStdin.setRawMode(false);
    }
    return proxy;
  };
  proxy.ref = () => {
    if (typeof realStdin.ref === "function") realStdin.ref();
    return proxy;
  };
  proxy.unref = () => {
    if (typeof realStdin.unref === "function") realStdin.unref();
    return proxy;
  };

  if (!realStdin.isTTY) {
    attach();
  }
  const cleanup = () => {
    detach();
    if (realStdin.isTTY && realStdin.isRaw && typeof realStdin.setRawMode === "function") {
      try {
        realStdin.setRawMode(false);
      } catch {
        // ignore
      }
    }
    proxy.end();
  };
  return { stdin: proxy, cleanup };
}

export const SYNC_OUTPUT_START = "\x1b[?2026h";
export const SYNC_OUTPUT_END = "\x1b[?2026l";

/**
 * Wrap a TTY stdout stream so every non-empty string write is bracketed with
 * DEC 2026 Synchronized Output markers (\x1b[?2026h ... \x1b[?2026l).
 * Supported terminals (Windows Terminal, Kitty, Ghostty, iTerm2, WezTerm) buffer
 * the frame and paint it atomically with zero tearing/flicker; unsupported
 * terminals ignore the CSI sequence per ECMA-48.
 */
export function createSynchronizedStdout(targetStdout) {
  if (!targetStdout || !targetStdout.isTTY || typeof targetStdout.write !== "function") {
    return targetStdout;
  }
  const boundMethods = new Map();
  const writeSync = (chunk, ...rest) => {
    if (typeof chunk === "string" && chunk.length > 0 && !chunk.includes(SYNC_OUTPUT_START)) {
      return targetStdout.write(`${SYNC_OUTPUT_START}${chunk}${SYNC_OUTPUT_END}`, ...rest);
    }
    return targetStdout.write(chunk, ...rest);
  };
  return new Proxy(targetStdout, {
    get(target, prop) {
      if (prop === "write") return writeSync;
      const val = Reflect.get(target, prop, target);
      if (typeof val === "function") {
        if (!boundMethods.has(prop)) {
          boundMethods.set(prop, val.bind(target));
        }
        return boundMethods.get(prop);
      }
      return val;
    },
  });
}

/**
 * Run the full-screen Ink TUI with AGENTIK Executive Command Center theme.
 */
export async function runTuiApp({ workspaceRoot, config, usageTotals, initialSession = null }) {
  const stdout = process.stdout;
  const syncedStdout = createSynchronizedStdout(stdout);
  let exitCode = 0;
  let restored = false;

  const setMouseTracking = (enabled) => {
    try {
      stdout.write(enabled ? "\x1b[?1000h\x1b[?1002h\x1b[?1006h" : "\x1b[?1006l\x1b[?1002l\x1b[?1000l");
    } catch {
      // ignore
    }
  };

  const restoreTerminal = () => {
    if (restored) return;
    restored = true;
    try {
      // Restore synchronized output, mouse tracking, bracketed paste, cursor, OSC 11/10 default colors, and exit alternate screen
      stdout.write("\x1b[?2026l\x1b[?1006l\x1b[?1002l\x1b[?1000l\x1b[?2004l\x1b[?25h\x1b]111\x07\x1b]110\x07\x1b[?1049l");
    } catch {
      // ignore
    }
  };

  // Apply classic Windows console font (Consolas 20 + UTF-8) if not inside Windows Terminal / VS Code
  applyClassicWindowsConsoleFont();

  // Enter alternate screen + active theme background/foreground via OSC 11/10.
  // Mouse tracking starts ON by default for scroll wheel + draggable scrollbar;
  // users can hold Shift for native select/paste or toggle OFF anytime with /mouse.
  const initialPalette = getInkPalette(config?.theme);
  const oscBg = initialPalette.bg ? `\x1b]11;${initialPalette.bg}\x07` : "";
  const oscFg = initialPalette.text ? `\x1b]10;${initialPalette.text}\x07` : "";
  const sgrBg = hexToBgAnsi(initialPalette.bg);
  stdout.write(`\x1b[?1049h\x1b]0;AgentikCode\x07${oscBg}${oscFg}${sgrBg}\x1b[2J\x1b[0m\x1b[H`);
  if (process.stdin.isTTY) {
    setMouseTracking(true);
  }
  process.on("exit", restoreTerminal);

  const mouseEmitter = new EventEmitter();
  const mouseProxy = process.stdin.isTTY
    ? createMouseFilteringStdin(
        process.stdin,
        (dir) => mouseEmitter.emit("wheel", dir),
        (ev) => mouseEmitter.emit("pointer", ev)
      )
    : null;

  try {
    const instance = render(
      React.createElement(AgentikTuiApp, {
        workspaceRoot,
        config,
        usageTotals,
        initialSession,
        mouseEmitter,
        onToggleMouseMode: setMouseTracking,
        onExitCode: (code) => {
          exitCode = code;
        },
      }),
      {
        ...(mouseProxy ? { stdin: mouseProxy.stdin } : {}),
        stdout: syncedStdout,
        exitOnCtrlC: false,
        patchConsole: false,
        incrementalRendering: true,
        maxFps: 60,
      }
    );
    await instance.waitUntilExit();
  } finally {
    mouseProxy?.cleanup();
    process.off("exit", restoreTerminal);
    restoreTerminal();
  }

  return exitCode;
}

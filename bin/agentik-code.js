#!/usr/bin/env node

// Ensure chalk (used internally by Ink v8) enables 24-bit TrueColor on Linux/POSIX
// terminals where COLORTERM is not exported (e.g. SSH, tmux, xterm-256color).
// Must run before importing src/cli.js because chalk evaluates FORCE_COLOR at module load.
if (
  process.platform !== "win32" &&
  process.stdout.isTTY &&
  !process.env.NO_COLOR &&
  process.env.FORCE_COLOR === undefined
) {
  const forced = String(process.env.AGENTIK_COLOR_MODE || "").toLowerCase();
  const term = String(process.env.TERM || "").toLowerCase();
  if (
    forced !== "basic" &&
    forced !== "16" &&
    term !== "dumb" &&
    term !== "linux" &&
    term !== "vt100" &&
    term !== "vt220"
  ) {
    process.env.FORCE_COLOR = "3";
  }
}

const { runCli } = await import("../src/cli.js");

const exitCode = await runCli(process.argv.slice(2));
process.exit(exitCode);

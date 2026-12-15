const useColor =
  !process.env.NO_COLOR &&
  (process.stdout.isTTY || process.env.FORCE_COLOR === "1");

const wrap = (code) => (text) => (useColor ? `\x1b[${code}m${text}\x1b[0m` : String(text));

export const style = {
  bold: wrap("1"),
  dim: wrap("2"),
  cyan: wrap("36"),
  green: wrap("32"),
  yellow: wrap("33"),
  red: wrap("31"),
  magenta: wrap("35"),
  gray: wrap("90"),
};

export function renderBanner({ version, model, cwd, autoApprove }) {
  const modeLabel = autoApprove ? style.yellow("AUTO-APPROVE") : style.green("SAFE (confirm writes/cmds)");
  return [
    "",
    `${style.bold(style.cyan("⚡ AGENTIK CODE"))} ${style.dim(`v${version}`)} ${style.gray("— AI Coding Agent CLI (agentik.my.id)")}`,
    `${style.gray("Model:")} ${style.bold(model)}  ${style.gray("|")}  ${style.gray("Mode:")} ${modeLabel}`,
    `${style.gray("Dir  :")} ${cwd}`,
    `${style.dim("Ketik tugas coding, atau /help untuk slash commands (/model, /diff, /tokens, /auto, /exit).")}`,
    "",
  ].join("\n");
}

export function createSpinner(initialLabel = "Memproses...", stream = process.stderr) {
  const isTty = Boolean(stream && stream.isTTY && !process.env.NO_COLOR);
  const frames = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];
  let label = initialLabel;
  let frameIdx = 0;
  let timer = null;
  let startedAt = 0;

  const render = () => {
    const secs = ((Date.now() - startedAt) / 1000).toFixed(1);
    const frame = style.cyan(frames[frameIdx % frames.length]);
    frameIdx++;
    stream.write(`\r\x1b[2K${frame} ${style.dim(`${label} (${secs}s)`)}`);
  };

  return {
    start(nextLabel) {
      if (nextLabel) label = nextLabel;
      if (!isTty || timer) return;
      startedAt = Date.now();
      frameIdx = 0;
      render();
      timer = setInterval(render, 90);
      timer.unref?.();
    },
    update(nextLabel) {
      label = nextLabel;
      if (timer) render();
    },
    stop() {
      if (!timer) return;
      clearInterval(timer);
      timer = null;
      stream.write("\r\x1b[2K");
    },
  };
}

export function renderSimpleDiff(oldText, newText) {
  const oldLines = String(oldText).split(/\r?\n/);
  const newLines = String(newText).split(/\r?\n/);
  const lines = [];
  for (const line of oldLines.slice(0, 20)) {
    lines.push(style.red(`- ${line}`));
  }
  if (oldLines.length > 20) lines.push(style.dim(`  ... (${oldLines.length - 20} baris lama lainnya)`));
  for (const line of newLines.slice(0, 20)) {
    lines.push(style.green(`+ ${line}`));
  }
  if (newLines.length > 20) lines.push(style.dim(`  ... (${newLines.length - 20} baris baru lainnya)`));
  return lines.join("\n");
}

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

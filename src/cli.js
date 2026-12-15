import { execSync } from "node:child_process";
import { performance } from "node:perf_hooks";
import { createInterface } from "node:readline/promises";
import { buildSystemPrompt, runAgentTurn } from "./agent.js";
import {
  DEFAULT_MODEL,
  ENDPOINTS,
  resolveModelAlias,
  resolveRuntimeConfig,
  saveConfig,
  VERIFIED_MODELS,
  VERSION,
} from "./config.js";
import { renderBanner, style } from "./ui.js";

export function parseCliArgs(argv) {
  const positionals = [];
  const flags = {};

  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (token === "-p" || token === "--prompt") {
      flags.prompt = argv[++i] || "";
    } else if (token === "-m" || token === "--model") {
      flags.model = argv[++i] || "";
    } else if (token === "-y" || token === "--yes" || token === "--auto") {
      flags.auto = true;
    } else if (token === "-h" || token === "--help") {
      flags.help = true;
    } else if (token === "-v" || token === "--version") {
      flags.version = true;
    } else if (token.startsWith("--")) {
      const [key, inlineVal] = token.slice(2).split("=");
      if (inlineVal !== undefined) {
        flags[key] = inlineVal;
      } else if (i + 1 < argv.length && !argv[i + 1].startsWith("-")) {
        flags[key] = argv[++i];
      } else {
        flags[key] = true;
      }
    } else {
      positionals.push(token);
    }
  }

  return { command: positionals[0] || "", positionals, flags };
}

export function formatHelp() {
  return `
Agentik Code v${VERSION} — Autonomous AI Coding Agent CLI (Agentik.my.id)

Penggunaan:
  agentik-code [options]                 Mulai sesi coding agent interaktif di folder saat ini
  agentik-code -p "<tugas>" [options]    Mode one-shot (non-interaktif)
  agentik-code login                     Simpan API Key Agentik secara lokal (~/.agentik-code/config.json)
  agentik-code models                    Lihat katalog 8 model AI terverifikasi & alias cepat
  agentik-code doctor                    Cek konektivitas gateway & validitas API Key

Opsi:
  -m, --model <id|alias>    Pilih model (default: ${DEFAULT_MODEL}; alias: fast, think, neon, deep, deepseek, glm)
  -p, --prompt <teks>       Jalankan 1 tugas langsung lalu keluar
  -y, --auto                Auto-approve edit file & eksekusi perintah shell tanpa konfirmasi [y/N]
  --key <agtk_live_...>     API Key Agentik (default: env AGENTIK_API_KEY atau config tersimpan)
  --base-url <url>          Custom OpenAI-compatible Base URL (default: ${ENDPOINTS.openaiBaseUrl})
  --max-steps <n>           Batas langkah tool-calling per giliran (default: 15)
  --no-stream               Matikan streaming SSE

Slash Commands di Dalam Sesi:
  /model <id|alias>   Ganti model on-the-fly (cth: /model neon atau /model deepseek)
  /models             Tampilkan daftar 8 model & alias
  /auto               Toggle auto-approve edit & command
  /tokens             Lihat total token sesi
  /diff               Lihat git diff di workspace
  /clear              Reset percakapan
  /exit               Keluar

Buat API Key QRIS (mulai Rp 10.000): ${ENDPOINTS.dashboard}
`.trim();
}

function printModels(io) {
  io.log(`Katalog 8 Model AI Agentik (${ENDPOINTS.modelsPage})\n`);
  io.log("ALIAS".padEnd(13) + "MODEL ID".padEnd(30) + "KONTEKS".padEnd(10) + "PERAN");
  io.log("-".repeat(90));
  for (const m of VERIFIED_MODELS) {
    io.log(m.alias.padEnd(13) + m.id.padEnd(30) + m.context.padEnd(10) + m.role);
  }
}

async function runDoctor(config, io) {
  io.log("Memeriksa konektivitas Agentik.my.id...\n");
  const t0 = performance.now();
  try {
    const headers = config.apiKey ? { Authorization: `Bearer ${config.apiKey}` } : {};
    const res = await fetch(`${config.baseUrl}/models`, { headers });
    const ms = Math.round(performance.now() - t0);

    if (config.apiKey && res.ok) {
      io.log(style.green(`[OK] API Gateway terautentikasi (${ms} ms) — siap coding dengan model ${config.model}`));
      return 0;
    }
    if (!config.apiKey && res.status === 401) {
      io.log(style.yellow(`[OK] Gateway reachable (${ms} ms), tapi API Key belum diset. Jalankan "agentik-code login".`));
      return 0;
    }
    io.error(style.red(`[WARN] Gateway merespons HTTP ${res.status} (${ms} ms). Cek API Key di ${ENDPOINTS.dashboard}`));
    return 1;
  } catch (err) {
    io.error(style.red(`[FAIL] Gagal menjangkau ${config.baseUrl}: ${err.message}`));
    return 1;
  }
}

async function runLogin(flags, io) {
  let key = typeof flags.key === "string" ? flags.key.trim() : "";
  let model = flags.model ? resolveModelAlias(flags.model) : undefined;

  if (!key) {
    const rl = createInterface({ input: process.stdin, output: process.stdout });
    try {
      io.log(`Dapatkan API Key QRIS Anda di: ${ENDPOINTS.dashboard}`);
      key = (await rl.question("Masukkan Agentik API Key (agtk_live_...): ")).trim();
      if (!model) {
        const chosen = (await rl.question(`Model default [${DEFAULT_MODEL}]: `)).trim();
        model = chosen ? resolveModelAlias(chosen) : DEFAULT_MODEL;
      }
    } finally {
      rl.close();
    }
  }

  if (!key) {
    io.error("API Key tidak boleh kosong.");
    return 1;
  }

  const patch = { apiKey: key };
  if (model) patch.model = model;
  const { filePath } = saveConfig(patch);
  io.log(style.green(`[OK] Konfigurasi tersimpan di ${filePath}`));
  return 0;
}

export async function runCli(
  argv,
  io = {
    log: (m) => console.log(m),
    error: (m) => console.error(m),
    write: (m) => process.stdout.write(m),
  }
) {
  const { command, flags } = parseCliArgs(argv);

  if (flags.version || command === "version") {
    io.log(`agentik-code v${VERSION}`);
    return 0;
  }

  if (flags.help || command === "help") {
    io.log(formatHelp());
    return 0;
  }

  if (command === "models") {
    printModels(io);
    return 0;
  }

  if (command === "login") {
    return runLogin(flags, io);
  }

  const config = resolveRuntimeConfig(flags);

  if (command === "doctor") {
    return runDoctor(config, io);
  }

  if (!config.apiKey) {
    io.error(
      style.red("API Key Agentik belum dikonfigurasi.") +
        `\nJalankan "${style.bold("agentik-code login")}" atau set env ${style.bold("AGENTIK_API_KEY=agtk_live_...")}` +
        `\nDaftar & top-up QRIS mulai Rp 10.000 di: ${ENDPOINTS.dashboard}`
    );
    return 1;
  }

  const workspaceRoot = process.cwd();
  const usageTotals = { prompt: 0, completion: 0, total: 0 };
  const messages = [{ role: "system", content: buildSystemPrompt(workspaceRoot) }];

  // One-shot headless mode (-p "...")
  if (flags.prompt) {
    messages.push({ role: "user", content: flags.prompt });
    try {
      await runAgentTurn({
        workspaceRoot,
        messages,
        config,
        usageTotals,
        confirmAction: async () => {
          io.log(style.yellow("  [!] Mode non-interaktif menolak aksi mutasi tanpa --auto."));
          return false;
        },
        io,
      });
      return 0;
    } catch (err) {
      io.error(style.red(`Error: ${err.message}`));
      return 1;
    }
  }

  // Interactive coding REPL
  io.log(renderBanner({ version: VERSION, model: config.model, cwd: workspaceRoot, autoApprove: config.autoApprove }));
  const rl = createInterface({ input: process.stdin, output: process.stdout });

  const confirmAction = async (toolName, args) => {
    const detail = toolName === "run_command" ? args.command : args.path;
    const ans = (await rl.question(style.yellow(`  Izinkan ${toolName} (${detail})? [y/N]: `))).trim().toLowerCase();
    return ans === "y" || ans === "yes";
  };

  try {
    while (true) {
      let input;
      try {
        input = (await rl.question(`${style.bold(style.cyan("you"))} ${style.dim(`(${config.model})`)}> `)).trim();
      } catch {
        break;
      }

      if (!input) continue;

      if (input.startsWith("/")) {
        const [cmd, ...rest] = input.split(/\s+/);
        const arg = rest.join(" ").trim();
        switch (cmd.toLowerCase()) {
          case "/exit":
          case "/quit":
            io.log(style.dim("Sampai jumpa! Happy coding dengan Agentik.my.id."));
            return 0;
          case "/help":
            io.log(
              "Slash commands: /model <id|alias>, /models, /auto, /tokens, /diff, /clear, /exit"
            );
            continue;
          case "/models":
            printModels(io);
            continue;
          case "/model":
            if (!arg) {
              io.log(`Model aktif: ${style.bold(config.model)} (ketik /models untuk daftar & alias)`);
            } else {
              config.model = resolveModelAlias(arg);
              io.log(style.green(`Model diganti ke: ${config.model}`));
            }
            continue;
          case "/auto":
            config.autoApprove = !config.autoApprove;
            io.log(
              config.autoApprove
                ? style.yellow("Mode AUTO-APPROVE aktif (edit & command jalan otomatis).")
                : style.green("Mode SAFE aktif (konfirmasi [y/N] sebelum edit & command).")
            );
            continue;
          case "/tokens":
            io.log(
              `Pemakaian token sesi: prompt=${usageTotals.prompt}, completion=${usageTotals.completion}, total=${usageTotals.total}`
            );
            continue;
          case "/diff":
            try {
              const diff = execSync("git diff --stat", { cwd: workspaceRoot, encoding: "utf8" });
              io.log(diff.trim() || "(belum ada perubahan git)");
            } catch {
              io.log("(bukan repositori git atau git tidak tersedia)");
            }
            continue;
          case "/clear":
            messages.length = 1;
            io.log(style.dim("Riwayat percakapan di-reset."));
            continue;
          default:
            io.log(style.yellow(`Slash command tidak dikenal: ${cmd}. Ketik /help.`));
            continue;
        }
      }

      messages.push({ role: "user", content: input });
      try {
        await runAgentTurn({
          workspaceRoot,
          messages,
          config,
          usageTotals,
          confirmAction,
          io,
        });
      } catch (err) {
        io.error(style.red(`\nError: ${err.message}\n`));
      }
    }
  } finally {
    rl.close();
  }

  return 0;
}

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { createChatCompletion } from "./client.js";
import { executeTool, listDirTool, MUTATING_TOOLS, TOOL_SCHEMAS } from "./tools.js";
import { renderSimpleDiff, style } from "./ui.js";

export function buildSystemPrompt(workspaceRoot) {
  let tree = "";
  try {
    tree = listDirTool(workspaceRoot, { path: ".", max_depth: 2 });
  } catch {
    tree = "(tidak dapat membaca daftar file)";
  }

  const instructionFiles = ["AGENTS.md", "CLAUDE.md"];
  let projectRules = "";
  for (const name of instructionFiles) {
    const p = join(workspaceRoot, name);
    if (existsSync(p)) {
      projectRules += `\n\n--- ${name} ---\n${readFileSync(p, "utf8").slice(0, 4000)}`;
    }
  }

  return [
    "Kamu adalah Agentik Code, autonomous AI coding agent berbasis terminal yang dijalankan melalui API Gateway Agentik.my.id.",
    "Aturan kerja:",
    "1. Selalu baca file atau cari codebase dengan tools sebelum membuat asumsi tentang kode.",
    "2. Lakukan perubahan minimal, bersih, dan terverifikasi (jalankan test/lint bila relevan).",
    "3. Jawab ringkas, jelas, dan langsung pada inti persoalan dalam bahasa yang sama dengan user.",
    "",
    `Workspace Root: ${workspaceRoot}`,
    `Platform: ${process.platform}`,
    "",
    "Struktur file awal:",
    tree.slice(0, 3000),
    projectRules,
  ].join("\n");
}

function summarizeToolCall(name, args) {
  switch (name) {
    case "read_file":
      return `read_file(${args.path}${args.start_line ? `:${args.start_line}-${args.end_line || ""}` : ""})`;
    case "list_dir":
      return `list_dir(${args.path || "."})`;
    case "search_files":
      return `search_files("${args.query}")`;
    case "write_file":
      return `write_file(${args.path}, ${String(args.content || "").length} chars)`;
    case "edit_file":
      return `edit_file(${args.path})`;
    case "run_command":
      return `run_command("${args.command}")`;
    default:
      return `${name}(${JSON.stringify(args)})`;
  }
}

export async function runAgentTurn({
  workspaceRoot,
  messages,
  config,
  usageTotals,
  confirmAction,
  io,
}) {
  for (let step = 1; step <= config.maxSteps; step++) {
    let streamedAny = false;
    const { message, usage } = await createChatCompletion({
      baseUrl: config.baseUrl,
      apiKey: config.apiKey,
      model: config.model,
      messages,
      tools: TOOL_SCHEMAS,
      stream: config.stream,
      onTextDelta: (chunk) => {
        if (!streamedAny) {
          streamedAny = true;
          io.write("\n");
        }
        io.write(chunk);
      },
    });

    if (streamedAny) io.write("\n");

    if (usage) {
      usageTotals.prompt += usage.prompt_tokens || 0;
      usageTotals.completion += usage.completion_tokens || 0;
      usageTotals.total += usage.total_tokens || 0;
    }

    const assistantMsg = {
      role: "assistant",
      content: message.content || null,
    };
    if (message.tool_calls && message.tool_calls.length > 0) {
      assistantMsg.tool_calls = message.tool_calls;
    }
    messages.push(assistantMsg);

    if (!message.tool_calls || message.tool_calls.length === 0) {
      return { finished: true, steps: step, finalText: message.content || "" };
    }

    for (const tc of message.tool_calls) {
      const toolName = tc.function?.name || "";
      let parsedArgs = {};
      try {
        parsedArgs = tc.function?.arguments ? JSON.parse(tc.function.arguments) : {};
      } catch (err) {
        messages.push({
          role: "tool",
          tool_call_id: tc.id,
          content: `Error parsing JSON arguments: ${err.message}`,
        });
        continue;
      }

      io.log(`\n${style.cyan("▶")} ${style.bold(summarizeToolCall(toolName, parsedArgs))}`);

      if (toolName === "edit_file" && parsedArgs.target && parsedArgs.replacement !== undefined) {
        io.log(renderSimpleDiff(parsedArgs.target, parsedArgs.replacement));
      }

      let approved = true;
      if (MUTATING_TOOLS.has(toolName) && !config.autoApprove) {
        approved = await confirmAction(toolName, parsedArgs);
      }

      if (!approved) {
        io.log(style.yellow("  ⏭ Dibatalkan oleh user."));
        messages.push({
          role: "tool",
          tool_call_id: tc.id,
          content: "User declined this action. Ask the user for another approach or stop.",
        });
        continue;
      }

      try {
        const result = executeTool(workspaceRoot, toolName, parsedArgs);
        const preview = result.split(/\r?\n/).slice(0, 4).join("\n");
        io.log(style.gray(`  ✓ ${preview.slice(0, 240)}`));
        messages.push({
          role: "tool",
          tool_call_id: tc.id,
          content: result,
        });
      } catch (err) {
        io.log(style.red(`  ✗ ${err.message}`));
        messages.push({
          role: "tool",
          tool_call_id: tc.id,
          content: `Tool error: ${err.message}`,
        });
      }
    }
  }

  io.log(style.yellow(`\n[!] Mencapai batas maksimum ${config.maxSteps} langkah pada giliran ini.`));
  return { finished: false, steps: config.maxSteps, finalText: "" };
}

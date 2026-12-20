import { execSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { createChatCompletion } from "./client.js";
import {
  getMatchingPostEditCommands,
  getProjectHooksHash,
  isProjectHooksTrusted,
  runPostEditHooks,
  trustProjectHooks,
} from "./hooks.js";
import { compactConversation, shouldAutoCompact } from "./session.js";
import {
  executeTool,
  getCommandPrefix,
  isDangerousCommand,
  listDirTool,
  MUTATING_TOOLS,
  resolveInsideWorkspace,
  TOOL_SCHEMAS,
} from "./tools.js";
import { createSpinner, renderSimpleDiff, style } from "./ui.js";

export function readGitBranch(workspaceRoot) {
  try {
    return execSync("git rev-parse --abbrev-ref HEAD", {
      cwd: workspaceRoot,
      encoding: "utf8",
      timeout: 2000,
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch {
    return "";
  }
}

export function readGitChangedFiles(workspaceRoot, maxItems = 10) {
  try {
    const raw = execSync("git status --short", {
      cwd: workspaceRoot,
      encoding: "utf8",
      timeout: 2000,
      stdio: ["ignore", "pipe", "ignore"],
    });
    if (!raw.trim()) return [];
    return raw
      .split(/\r?\n/)
      .filter((line) => line.length >= 4)
      .slice(0, maxItems)
      .map((line) => ({
        code: line.slice(0, 2).trim() || "M",
        file: line.slice(3).trim(),
      }));
  } catch {
    return [];
  }
}

function readGitContext(workspaceRoot) {
  try {
    const branch = readGitBranch(workspaceRoot);
    if (!branch) return "";
    const statusRaw = execSync("git status --short", {
      cwd: workspaceRoot,
      encoding: "utf8",
      timeout: 2000,
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    const statusLines = statusRaw ? statusRaw.split(/\r?\n/).slice(0, 15) : [];
    const statusSummary = statusLines.length ? statusLines.join("\n") : "(clean working tree)";
    return `\nGit Branch: ${branch}\nGit Status:\n${statusSummary}`;
  } catch {
    return "";
  }
}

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

  const isWin = process.platform === "win32";
  const shellInfo = isWin
    ? `Windows (${process.env.ComSpec || "cmd.exe"}) — JANGAN pakai utilitas POSIX/bash seperti ls, cat, grep, rm -rf; gunakan tools bawaan (list_dir, search_files, read_file) atau perintah cross-platform/Windows (node, npm, git, dir).`
    : `POSIX (${process.env.SHELL || "/bin/sh"})`;
  const gitContext = readGitContext(workspaceRoot);

  return [
    "Kamu adalah Agentik Code, autonomous AI coding agent berbasis terminal yang dijalankan melalui API Gateway Agentik.my.id.",
    "Aturan kerja:",
    "1. Selalu baca file atau cari codebase dengan tools sebelum membuat asumsi tentang kode.",
    "2. Gunakan SELALU edit_file atau write_file untuk membuat/mengubah file — JANGAN gunakan run_command (seperti node -e, python -c, sed, atau PowerShell) untuk mengedit file agar preview diff, /undo, dan post_edit hooks tetap bekerja.",
    "3. Lakukan perubahan minimal, bersih, dan terverifikasi (jalankan test/lint bila relevan).",
    "4. Jawab ringkas, jelas, dan langsung pada inti persoalan dalam bahasa yang sama dengan user.",
    "",
    `Workspace Root: ${workspaceRoot}`,
    `Platform: ${process.platform}`,
    `Shell run_command: ${shellInfo}`,
    gitContext,
    "",
    "Struktur file awal:",
    tree.slice(0, 3000),
    projectRules,
  ]
    .filter((line) => line !== "")
    .join("\n");
}

export function summarizeToolCall(name, args = {}) {
  const clipText = (val, maxLen = 120) => {
    const single = String(val || "").replace(/\s+/g, " ").trim();
    return single.length > maxLen ? `${single.slice(0, maxLen - 1)}…` : single;
  };
  switch (name) {
    case "read_file":
      return `read_file(${args.path}${args.start_line ? `:${args.start_line}-${args.end_line || ""}` : ""})`;
    case "list_dir":
      return `list_dir(${args.path || "."})`;
    case "search_files":
      return `search_files("${clipText(args.query, 80)}")`;
    case "write_file":
      return `write_file(${args.path}, ${String(args.content || "").length} chars)`;
    case "edit_file":
      return `edit_file(${args.path})`;
    case "run_command":
      return `run_command("${clipText(args.command, 110)}")`;
    default:
      return `${name}(${clipText(JSON.stringify(args), 110)})`;
  }
}

function isAbortError(err, signal) {
  return Boolean(signal?.aborted || err?.name === "AbortError");
}

function fillCancelledToolCalls(messages, toolCalls, startIdx) {
  for (let i = startIdx; i < toolCalls.length; i++) {
    messages.push({
      role: "tool",
      tool_call_id: toolCalls[i].id,
      content: "Action cancelled by user (Ctrl+C).",
    });
  }
}

export function isToolPreApproved(toolName, parsedArgs, config) {
  if (!MUTATING_TOOLS.has(toolName)) return true;
  if (toolName === "run_command" && isDangerousCommand(parsedArgs?.command) && !config?.allowDangerous) {
    return false;
  }
  if (config?.autoApprove) return true;
  const scopes = config?.approvedScopes;
  if (!scopes) return false;
  if ((toolName === "edit_file" || toolName === "write_file") && scopes.fileEdits) {
    return true;
  }
  if (toolName === "run_command" && scopes.commandPrefixes instanceof Set) {
    const prefix = getCommandPrefix(parsedArgs?.command);
    if (prefix && scopes.commandPrefixes.has(prefix)) return true;
  }
  return false;
}

function applyApprovalDecision(decision, toolName, parsedArgs, config) {
  if (decision === "always") {
    config.autoApprove = true;
    return true;
  }
  if (decision === "always_edits") {
    if (!config.approvedScopes) config.approvedScopes = { fileEdits: false, commandPrefixes: new Set() };
    config.approvedScopes.fileEdits = true;
    return true;
  }
  if (decision === "always_prefix") {
    if (!config.approvedScopes) config.approvedScopes = { fileEdits: false, commandPrefixes: new Set() };
    if (!(config.approvedScopes.commandPrefixes instanceof Set)) {
      config.approvedScopes.commandPrefixes = new Set(config.approvedScopes.commandPrefixes || []);
    }
    const prefix = getCommandPrefix(parsedArgs?.command);
    if (prefix) config.approvedScopes.commandPrefixes.add(prefix);
    return true;
  }
  return Boolean(decision);
}

export async function runAgentTurn({
  workspaceRoot,
  messages,
  config,
  usageTotals,
  confirmAction,
  io,
  signal = undefined,
  onEvent = null,
  undoManager = null,
}) {
  const showThinking = config.showThinking !== false;
  const emit = (ev) => {
    if (onEvent) onEvent(ev);
  };
  const quiet = Boolean(onEvent);
  undoManager?.beginTurn?.();

  for (let step = 1; step <= config.maxSteps; step++) {
    if (signal?.aborted) {
      emit({ type: "turn_aborted", steps: step - 1 });
      if (!quiet) io.log(style.yellow("\n  ⏹ Giliran dibatalkan (Ctrl+C)."));
      return { finished: false, aborted: true, steps: step - 1, finalText: "" };
    }

    if (
      config.autoCompact !== false &&
      shouldAutoCompact(messages, config.model, config.autoCompactThreshold, config.autoCompactTokenLimit)
    ) {
      const compacted = compactConversation(messages);
      if (compacted.compacted) {
        emit({ type: "auto_compact", ...compacted });
        if (!quiet) {
          io.log(
            style.dim(
              `\n  ⚡ Auto-compact: meringkas ${compacted.removedCount} pesan lama (hemat ~${Math.round(compacted.savedChars / 4)} token).`
            )
          );
        }
      }
    }

    emit({ type: "step_start", step, model: config.model });

    let streamedAny = false;
    let streamedReasoning = false;
    const spinner = quiet ? null : createSpinner(`Menunggu ${config.model}...`);
    spinner?.start();
    const stepT0 = performance.now();

    let completion;
    try {
      completion = await createChatCompletion({
        baseUrl: config.baseUrl,
        apiKey: config.apiKey,
        model: config.model,
        messages,
        tools: config.planMode
          ? TOOL_SCHEMAS.filter((t) => !MUTATING_TOOLS.has(t.function?.name))
          : TOOL_SCHEMAS,
        stream: config.stream,
        signal,
        onRetry: (info) => {
          emit({ type: "retry", ...info });
          if (!quiet) {
            spinner?.update(`Koneksi/rate limit (${info.reason}), coba ulang ${info.attempt}/${info.maxRetries}...`);
          }
        },
        onReasoningDelta: (chunk) => {
          emit({ type: "reasoning_delta", chunk });
          if (quiet) return;
          if (showThinking) {
            spinner?.stop();
            if (!streamedReasoning) {
              streamedReasoning = true;
              io.write(`\n${style.dim("💭 thinking:")}\n`);
            }
            io.write(style.dim(chunk));
          } else {
            spinner?.update(`${config.model} sedang berpikir...`);
          }
        },
        onTextDelta: (chunk) => {
          emit({ type: "text_delta", chunk });
          if (quiet) return;
          spinner?.stop();
          if (!streamedAny) {
            streamedAny = true;
            io.write(streamedReasoning ? "\n\n" : "\n");
          }
          io.write(chunk);
        },
        onToolCallDelta: (info) => {
          emit({ type: "tool_call_delta", ...info });
        },
      });
    } catch (err) {
      spinner?.stop();
      if (isAbortError(err, signal)) {
        emit({ type: "turn_aborted", steps: step });
        if (!quiet) {
          if (streamedAny || streamedReasoning) io.write("\n");
          io.log(style.yellow("\n  ⏹ Giliran dibatalkan (Ctrl+C)."));
        }
        return { finished: false, aborted: true, steps: step, finalText: "" };
      }
      throw err;
    } finally {
      spinner?.stop();
    }

    const stepDurationMs = Math.round(performance.now() - stepT0);
    const { message, usage } = completion;
    if (!quiet && (streamedAny || streamedReasoning)) io.write("\n");

    if (usage) {
      usageTotals.prompt += usage.prompt_tokens || 0;
      usageTotals.completion += usage.completion_tokens || 0;
      usageTotals.total += usage.total_tokens || 0;
    }

    if (!quiet && config.verbose) {
      const tokPart = usage
        ? ` · in=${usage.prompt_tokens || 0} out=${usage.completion_tokens || 0} tot=${usage.total_tokens || 0}`
        : "";
      io.log(style.dim(`  [verbose] step ${step} · ${config.model} · ${stepDurationMs} ms${tokPart}`));
    }

    const assistantMsg = {
      role: "assistant",
      content: message.content || null,
    };
    if (message.tool_calls && message.tool_calls.length > 0) {
      assistantMsg.tool_calls = message.tool_calls;
    }
    messages.push(assistantMsg);

    emit({
      type: "assistant_done",
      step,
      model: config.model,
      durationMs: stepDurationMs,
      content: message.content || "",
      toolCalls: message.tool_calls || [],
      usage,
    });

    if (!message.tool_calls || message.tool_calls.length === 0) {
      return { finished: true, aborted: false, steps: step, finalText: message.content || "" };
    }

    const allReadOnly =
      message.tool_calls.length > 1 &&
      message.tool_calls.every((tc) => !MUTATING_TOOLS.has(tc.function?.name || ""));

    if (allReadOnly) {
      if (signal?.aborted) {
        fillCancelledToolCalls(messages, message.tool_calls, 0);
        emit({ type: "turn_aborted", steps: step });
        if (!quiet) io.log(style.yellow("\n  ⏹ Giliran dibatalkan (Ctrl+C)."));
        return { finished: false, aborted: true, steps: step, finalText: "" };
      }

      const parallelResults = await Promise.all(
        message.tool_calls.map(async (tc) => {
          const toolName = tc.function?.name || "";
          let parsedArgs = {};
          try {
            parsedArgs = tc.function?.arguments ? JSON.parse(tc.function.arguments) : {};
          } catch (err) {
            return {
              id: tc.id,
              content: `Error parsing JSON arguments: ${err.message}`,
            };
          }

          const summary = summarizeToolCall(toolName, parsedArgs);
          emit({ type: "tool_start", id: tc.id, name: toolName, args: parsedArgs, summary, previousContent: null });
          if (!quiet) {
            io.log(`\n${style.cyan("▶")} ${style.bold(summary)}`);
            if (config.verbose) {
              io.log(style.dim(`  args: ${JSON.stringify(parsedArgs).slice(0, 600)}`));
            }
          }

          const toolT0 = performance.now();
          try {
            const result = await executeTool(workspaceRoot, toolName, parsedArgs, { signal });
            const toolDurationMs = Math.round(performance.now() - toolT0);
            emit({ type: "tool_end", id: tc.id, name: toolName, ok: true, result, durationMs: toolDurationMs });
            if (!quiet) {
              if (config.verbose) {
                const expanded = result.split(/\r?\n/).slice(0, 30).join("\n").slice(0, 3000);
                io.log(style.gray(`  ✓ (${toolDurationMs} ms)\n${expanded}`));
              } else {
                const preview = result.split(/\r?\n/).slice(0, 4).join("\n");
                io.log(style.gray(`  ✓ ${preview.slice(0, 240)}`));
              }
            }
            return { id: tc.id, content: result };
          } catch (err) {
            const toolDurationMs = Math.round(performance.now() - toolT0);
            emit({ type: "tool_end", id: tc.id, name: toolName, ok: false, error: err.message, durationMs: toolDurationMs });
            if (!quiet) io.log(style.red(`  ✗ (${toolDurationMs} ms) ${err.message}`));
            return { id: tc.id, content: `Tool error: ${err.message}` };
          }
        })
      );

      for (const item of parallelResults) {
        messages.push({
          role: "tool",
          tool_call_id: item.id,
          content: item.content,
        });
      }
      continue;
    }

    for (let i = 0; i < message.tool_calls.length; i++) {
      const tc = message.tool_calls[i];
      if (signal?.aborted) {
        fillCancelledToolCalls(messages, message.tool_calls, i);
        emit({ type: "turn_aborted", steps: step });
        if (!quiet) io.log(style.yellow("\n  ⏹ Giliran dibatalkan (Ctrl+C)."));
        return { finished: false, aborted: true, steps: step, finalText: "" };
      }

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

      const summary = summarizeToolCall(toolName, parsedArgs);
      let previousContent = null;
      if (toolName === "write_file" && parsedArgs.path) {
        try {
          const full = resolveInsideWorkspace(workspaceRoot, parsedArgs.path);
          if (existsSync(full)) {
            previousContent = readFileSync(full, "utf8").slice(0, 4000);
          }
        } catch {
          // ignore
        }
      }
      emit({ type: "tool_start", id: tc.id, name: toolName, args: parsedArgs, summary, previousContent });

      if (!quiet) {
        io.log(`\n${style.cyan("▶")} ${style.bold(summary)}`);
        if (config.verbose) {
          io.log(style.dim(`  args: ${JSON.stringify(parsedArgs).slice(0, 600)}`));
        }
        if (toolName === "edit_file" && parsedArgs.target && parsedArgs.replacement !== undefined) {
          io.log(renderSimpleDiff(parsedArgs.target, parsedArgs.replacement));
        } else if (toolName === "write_file" && previousContent !== null && parsedArgs.content !== undefined) {
          io.log(renderSimpleDiff(previousContent, parsedArgs.content));
        }
      }

      if (config.planMode && MUTATING_TOOLS.has(toolName)) {
        emit({ type: "tool_end", id: tc.id, name: toolName, ok: false, declined: true });
        if (!quiet) io.log(style.yellow("  ⊘ Diblokir oleh Mode PLAN (read-only)."));
        messages.push({
          role: "tool",
          tool_call_id: tc.id,
          content: "Mode PLAN aktif (read-only). Jangan ubah file atau jalankan command; susun rencana saja dan tunggu user mematikan /plan.",
        });
        continue;
      }

      const dangerous = toolName === "run_command" && isDangerousCommand(parsedArgs.command);
      const commandPrefix = toolName === "run_command" ? getCommandPrefix(parsedArgs.command) : "";
      let approved = isToolPreApproved(toolName, parsedArgs, config);
      if (!approved) {
        try {
          const decision = await confirmAction(toolName, parsedArgs, {
            signal,
            id: tc.id,
            summary,
            dangerous,
            commandPrefix,
          });
          approved = applyApprovalDecision(decision, toolName, parsedArgs, config);
        } catch (err) {
          if (isAbortError(err, signal)) {
            fillCancelledToolCalls(messages, message.tool_calls, i);
            emit({ type: "tool_end", id: tc.id, name: toolName, ok: false, aborted: true });
            emit({ type: "turn_aborted", steps: step });
            if (!quiet) io.log(style.yellow("\n  ⏹ Giliran dibatalkan (Ctrl+C)."));
            return { finished: false, aborted: true, steps: step, finalText: "" };
          }
          throw err;
        }
      }

      if (!approved) {
        emit({ type: "tool_end", id: tc.id, name: toolName, ok: false, declined: true });
        if (!quiet) io.log(style.yellow("  ⏭ Dibatalkan oleh user."));
        messages.push({
          role: "tool",
          tool_call_id: tc.id,
          content: "User declined this action. Ask the user for another approach or stop.",
        });
        continue;
      }

      const cmdSpinner =
        !quiet && toolName === "run_command"
          ? createSpinner(`Menjalankan: ${String(parsedArgs.command || "").slice(0, 60)}`)
          : null;
      cmdSpinner?.start();

      const toolT0 = performance.now();
      let recordedUndo = false;
      try {
        if (undoManager && (toolName === "edit_file" || toolName === "write_file") && parsedArgs.path) {
          undoManager.recordBeforeMutate(parsedArgs.path, toolName);
          recordedUndo = true;
        }
        let result = await executeTool(workspaceRoot, toolName, parsedArgs, {
          signal,
          onOutput: (chunk) => {
            emit({ type: "tool_output_delta", id: tc.id, name: toolName, chunk });
          },
        });
        if ((toolName === "edit_file" || toolName === "write_file") && parsedArgs.path) {
          const matchingHookCmds = getMatchingPostEditCommands(workspaceRoot, parsedArgs.path, config.hooks);
          let allowHooks = matchingHookCmds.length > 0;
          if (allowHooks && !config.hooks && !config.trustHooks) {
            const hooksHash = getProjectHooksHash(workspaceRoot);
            const trusted =
              !hooksHash ||
              config._trustedHooksHash === hooksHash ||
              isProjectHooksTrusted(workspaceRoot, config.hooksTrustHome);
            if (!trusted) {
              if (config._declinedHooks) {
                allowHooks = false;
              } else if (typeof confirmAction === "function") {
                const hookDecision = await confirmAction(
                  "run_hooks",
                  { path: ".agentik-hooks.json", commands: matchingHookCmds },
                  {
                    signal,
                    id: `${tc.id}-hooks`,
                    summary: `Izinkan .agentik-hooks.json (${matchingHookCmds[0]})`,
                    dangerous: false,
                  }
                );
                if (hookDecision === true || hookDecision === "always") {
                  config._trustedHooksHash = hooksHash;
                  if (config.persistHookTrust !== false) {
                    try {
                      trustProjectHooks(workspaceRoot, config.hooksTrustHome);
                    } catch {
                      // ignore persistence errors
                    }
                  }
                } else {
                  config._declinedHooks = true;
                  allowHooks = false;
                }
              } else {
                allowHooks = false;
              }
            }
          }
          const hookResults = allowHooks
            ? await runPostEditHooks(workspaceRoot, parsedArgs.path, {
                signal,
                hooks: config.hooks,
              })
            : [];
          if (hookResults.length > 0) {
            emit({ type: "hook_result", id: tc.id, path: parsedArgs.path, results: hookResults });
            const hookText = hookResults
              .map((h) => `[hook ${h.ok ? "OK" : "FAIL"}: ${h.command}]\n${h.output}`)
              .join("\n");
            result = `${result}\n\n${hookText}`;
          }
        }
        const toolDurationMs = Math.round(performance.now() - toolT0);
        cmdSpinner?.stop();
        emit({ type: "tool_end", id: tc.id, name: toolName, ok: true, result, durationMs: toolDurationMs });
        if (!quiet) {
          if (config.verbose) {
            const expanded = result.split(/\r?\n/).slice(0, 30).join("\n").slice(0, 3000);
            io.log(style.gray(`  ✓ (${toolDurationMs} ms)\n${expanded}`));
          } else {
            const preview = result.split(/\r?\n/).slice(0, 4).join("\n");
            io.log(style.gray(`  ✓ ${preview.slice(0, 240)}`));
          }
        }
        messages.push({
          role: "tool",
          tool_call_id: tc.id,
          content: result,
        });
      } catch (err) {
        if (recordedUndo) {
          undoManager?.discardLast?.();
        }
        const toolDurationMs = Math.round(performance.now() - toolT0);
        cmdSpinner?.stop();
        if (isAbortError(err, signal)) {
          fillCancelledToolCalls(messages, message.tool_calls, i);
          emit({ type: "tool_end", id: tc.id, name: toolName, ok: false, aborted: true, durationMs: toolDurationMs });
          emit({ type: "turn_aborted", steps: step });
          if (!quiet) io.log(style.yellow("\n  ⏹ Giliran dibatalkan (Ctrl+C)."));
          return { finished: false, aborted: true, steps: step, finalText: "" };
        }
        emit({ type: "tool_end", id: tc.id, name: toolName, ok: false, error: err.message, durationMs: toolDurationMs });
        if (!quiet) io.log(style.red(`  ✗ (${toolDurationMs} ms) ${err.message}`));
        messages.push({
          role: "tool",
          tool_call_id: tc.id,
          content: `Tool error: ${err.message}`,
        });
      }
    }
  }

  emit({ type: "max_steps", maxSteps: config.maxSteps });
  if (!quiet) io.log(style.yellow(`\n[!] Mencapai batas maksimum ${config.maxSteps} langkah pada giliran ini.`));
  return { finished: false, aborted: false, steps: config.maxSteps, finalText: "" };
}

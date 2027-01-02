/**
 * OpenAI-compatible Chat Completions client with SSE streaming, reasoning_content,
 * friendly Indonesian error messages, automatic retry (429/5xx), abort support,
 * and tool-call delta accumulation.
 */

import { isLocalBaseUrl, VERIFIED_MODELS, VERSION } from "./config.js";

export const CLIENT_IDENTITY_HEADERS = Object.freeze({
  "User-Agent": `agentik-code/${VERSION}`,
  "X-Title": "AgentikCode",
  "HTTP-Referer": "https://agentik.my.id",
});

const RETRYABLE_STATUS = new Set([429, 502, 503, 504]);

const CONTEXT_LENGTH_ERROR_RE =
  /context_length_exceeded|maximum context length|too many tokens|prompt is too long|input token count exceeds|exceeds the maximum number of tokens|context window.*(exceed|limit|full|too long)|token limit.*exceed|request too large|payload too large/i;

export function isContextLengthError(err) {
  if (!err) return false;
  if (err.isContextLengthExceeded) return true;
  const status = Number(err.status || 0);
  if (status === 413) return true;
  const text = [err.message, err.rawBody, err.code].filter(Boolean).join(" ");
  return CONTEXT_LENGTH_ERROR_RE.test(text);
}

export function formatApiError(status, errText = "") {
  const detail = String(errText || "").trim().slice(0, 200);
  switch (status) {
    case 401:
      return "API Key Agentik tidak valid atau sudah dicabut. Jalankan \"acode login\" atau buat key baru di https://agentik.my.id/dashboard";
    case 402:
      return "Saldo token Agentik tidak mencukupi. Silakan isi ulang di https://agentik.my.id/dashboard";
    case 403:
      return `Akses ditolak (HTTP 403). Cek spend limit atau izin API Key Anda di https://agentik.my.id/dashboard${detail ? ` (${detail})` : ""}`;
    case 404:
      return "Model atau endpoint tidak ditemukan (HTTP 404). Cek daftar model dengan /models atau tekan Ctrl+P.";
    case 429:
      return "Batas permintaan sementara tercapai (HTTP 429). Tunggu beberapa detik lalu coba lagi.";
    case 500:
    case 502:
    case 503:
    case 504:
      return `Gateway Agentik sedang sibuk (HTTP ${status}). Coba ulang beberapa saat lagi atau cek https://agentik.my.id/status`;
    default:
      return `Agentik API HTTP ${status}${detail ? `: ${detail}` : ""}`;
  }
}

function sleepWithSignal(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      const err = new Error("Permintaan dibatalkan oleh user.");
      err.name = "AbortError";
      reject(err);
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      const err = new Error("Permintaan dibatalkan oleh user.");
      err.name = "AbortError";
      reject(err);
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

export function parseRetryAfterMs(headerVal, maxMs = 15000) {
  if (!headerVal) return 0;
  const trimmed = String(headerVal).trim();
  if (!trimmed) return 0;
  const secs = Number(trimmed);
  if (Number.isFinite(secs) && secs >= 0) {
    return Math.min(Math.round(secs * 1000), maxMs);
  }
  const dateMs = Date.parse(trimmed);
  if (Number.isFinite(dateMs)) {
    return Math.min(Math.max(0, dateMs - Date.now()), maxMs);
  }
  return 0;
}

export async function createChatCompletion({
  baseUrl,
  apiKey,
  model,
  messages,
  tools,
  stream = true,
  onTextDelta = null,
  onReasoningDelta = null,
  onToolCallDelta = null,
  onRetry = null,
  maxRetries = 2,
  retryBaseMs = 600,
  idleTimeoutMs = 90000,
  signal = undefined,
}) {
  const isRetryableStreamError = (err) => {
    if (!err) return false;
    if (err instanceof TypeError) return true;
    if (err.code === "STREAM_IDLE_TIMEOUT" || err.code === "EMPTY_STREAM_RESPONSE") return true;
    const msg = [err.message, err.cause?.message, err.cause?.code, err.code].filter(Boolean).join(" ");
    return /terminated|socket|econnreset|etimedout|und_err|premature close|aborted|network|idle timeout/i.test(msg);
  };

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    let res = null;
    let emittedAny = false;
    let timedOut = false;
    let idleTimer = null;
    const reqController = new AbortController();
    const onCallerAbort = () => reqController.abort();
    if (signal?.aborted) {
      reqController.abort();
    } else if (signal) {
      signal.addEventListener("abort", onCallerAbort, { once: true });
    }
    const armIdleTimer = () => {
      if (idleTimer) clearTimeout(idleTimer);
      if (Number(idleTimeoutMs) > 0) {
        idleTimer = setTimeout(() => {
          timedOut = true;
          reqController.abort();
        }, Number(idleTimeoutMs));
      }
    };
    const clearTimers = () => {
      if (idleTimer) {
        clearTimeout(idleTimer);
        idleTimer = null;
      }
      if (signal) {
        signal.removeEventListener("abort", onCallerAbort);
      }
    };

    try {
      armIdleTimer();
      const headers = {
        ...CLIENT_IDENTITY_HEADERS,
        "Content-Type": "application/json",
      };
      if (apiKey) {
        headers.Authorization = "Bearer " + apiKey;
      }
      res = await fetch(baseUrl + "/chat/completions", {
        method: "POST",
        headers,
        body: JSON.stringify({
          model,
          messages,
          tools,
          tool_choice: tools?.length ? "auto" : undefined,
          stream,
          stream_options: stream ? { include_usage: true } : undefined,
        }),
        signal: reqController.signal,
      });
      armIdleTimer();

      if (!res.ok) {
        const errText = await res.text().catch(() => "");
        if (RETRYABLE_STATUS.has(res.status) && attempt < maxRetries) {
          const retryAfterMs = parseRetryAfterMs(res.headers.get("retry-after"));
          const delayMs = retryAfterMs > 0 ? retryAfterMs : retryBaseMs * Math.pow(2, attempt);
          clearTimers();
          if (onRetry) {
            onRetry({ attempt: attempt + 1, maxRetries, delayMs, reason: "HTTP " + res.status });
          }
          await sleepWithSignal(delayMs, signal);
          continue;
        }
        const apiErr = new Error(formatApiError(res.status, errText));
        apiErr.status = res.status;
        apiErr.rawBody = errText;
        apiErr.isContextLengthExceeded = res.status === 413 || CONTEXT_LENGTH_ERROR_RE.test(errText);
        throw apiErr;
      }

      const contentType = res.headers.get("content-type") || "";
      if (!stream || !contentType.includes("text/event-stream") || !res.body) {
        const data = await res.json();
        const message = data?.choices?.[0]?.message || { role: "assistant", content: "" };
        let reasoning = extractReasoningField(message);
        let msgContent = message.content || "";
        if (!reasoning && typeof msgContent === "string") {
          const thinkMatch = msgContent.match(/^\s*<(think|thought)>([\s\S]*?)<\/\1>\s*([\s\S]*)$/i);
          if (thinkMatch) {
            reasoning = thinkMatch[2].trim();
            msgContent = thinkMatch[3];
          }
        }
        if (reasoning && onReasoningDelta) onReasoningDelta(reasoning);
        if (msgContent && onTextDelta) onTextDelta(msgContent);
        return {
          message: {
            role: "assistant",
            content: msgContent,
            tool_calls: message.tool_calls || [],
          },
          reasoning,
          finishReason: data?.choices?.[0]?.finish_reason || null,
          usage: data?.usage || null,
        };
      }

      const sseResult = await parseSseStream(res.body, {
        onTextDelta: (chunk) => {
          emittedAny = true;
          if (onTextDelta) onTextDelta(chunk);
        },
        onReasoningDelta: (chunk) => {
          emittedAny = true;
          if (onReasoningDelta) onReasoningDelta(chunk);
        },
        onToolCallDelta: (info) => {
          emittedAny = true;
          if (onToolCallDelta) onToolCallDelta(info);
        },
        onActivity: armIdleTimer,
        signal: reqController.signal,
      });
      const isEmptyStream =
        !String(sseResult?.message?.content || "").trim() &&
        !String(sseResult?.reasoning || "").trim() &&
        (!Array.isArray(sseResult?.message?.tool_calls) || sseResult.message.tool_calls.length === 0);
      if (isEmptyStream && !emittedAny && attempt < maxRetries) {
        const emptyErr = new Error("Respons stream kosong dari gateway Agentik.");
        emptyErr.code = "EMPTY_STREAM_RESPONSE";
        throw emptyErr;
      }
      return sseResult;
    } catch (err) {
      if (timedOut && !signal?.aborted) {
        const timeoutErr = new Error(
          `Koneksi ke gateway Agentik tidak merespons selama ${Math.round(Number(idleTimeoutMs) / 1000)} detik (idle timeout).`
        );
        timeoutErr.code = "STREAM_IDLE_TIMEOUT";
        err = timeoutErr;
      }
      if (err?.name === "AbortError" || signal?.aborted) {
        throw err;
      }
      const retryable = !res || isRetryableStreamError(err);
      if (retryable && !emittedAny && attempt < maxRetries) {
        const delayMs = retryBaseMs * Math.pow(2, attempt);
        clearTimers();
        if (onRetry) {
          onRetry({
            attempt: attempt + 1,
            maxRetries,
            delayMs,
            reason:
              err.code === "STREAM_IDLE_TIMEOUT"
                ? "Stream idle timeout"
                : err.code === "EMPTY_STREAM_RESPONSE"
                  ? "Respons stream kosong"
                  : res
                    ? "Koneksi stream terputus"
                    : err.message,
          });
        }
        await sleepWithSignal(delayMs, signal);
        continue;
      }
      if (retryable) {
        if (err.code === "STREAM_IDLE_TIMEOUT") {
          throw err;
        }
        if (!res) {
          const targetLabel = isLocalBaseUrl(baseUrl) ? "server AI lokal" : "gateway Agentik";
          throw new Error("Gagal terhubung ke " + targetLabel + " (" + baseUrl + "): " + err.message);
        }
        throw new Error("Koneksi stream ke gateway Agentik terputus (" + (err.message || "terminated") + "). Silakan kirim ulang pesan atau coba lagi.");
      }
      throw err;
    } finally {
      clearTimers();
    }
  }
}

function extractReasoningField(obj) {
  if (!obj || typeof obj !== "object") return "";
  for (const key of ["reasoning_content", "reasoning", "thinking", "thought"]) {
    if (typeof obj[key] === "string" && obj[key].length > 0) {
      return obj[key];
    }
  }
  return "";
}

export async function parseSseStream(body, callbacks = null) {
  const opts = typeof callbacks === "function" ? { onTextDelta: callbacks } : callbacks || {};
  const {
    onTextDelta = null,
    onReasoningDelta = null,
    onToolCallDelta = null,
    onActivity = null,
    signal = undefined,
  } = opts;
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let content = "";
  let reasoning = "";
  let finishReason = null;
  let usage = null;
  let streamDone = false;
  const toolMap = new Map();
  let thinkState = "init";
  let thinkCloseTag = "";
  let thinkBuf = "";

  const emitReasoning = (chunk) => {
    if (!chunk) return;
    reasoning += chunk;
    if (onReasoningDelta) onReasoningDelta(chunk);
  };
  const emitText = (chunk) => {
    if (!chunk) return;
    content += chunk;
    if (onTextDelta) onTextDelta(chunk);
  };
  const processContentChunk = (chunk) => {
    if (!chunk) return;
    if (thinkState === "normal") {
      emitText(chunk);
      return;
    }
    thinkBuf += chunk;
    if (thinkState === "init") {
      const trimmedStart = thinkBuf.trimStart();
      if (trimmedStart.length === 0) return;
      const openMatch = trimmedStart.match(/^<(think|thought)>/i);
      if (openMatch) {
        thinkState = "in_think";
        thinkCloseTag = `</${openMatch[1].toLowerCase()}>`;
        const rest = trimmedStart.slice(openMatch[0].length);
        thinkBuf = "";
        if (rest) processContentChunk(rest);
        return;
      }
      if ("<thought>".startsWith(trimmedStart.toLowerCase()) || "<think>".startsWith(trimmedStart.toLowerCase())) {
        return;
      }
      thinkState = "normal";
      const out = thinkBuf;
      thinkBuf = "";
      emitText(out);
      return;
    }
    if (thinkState === "in_think") {
      const lower = thinkBuf.toLowerCase();
      const closeIdx = lower.indexOf(thinkCloseTag);
      if (closeIdx !== -1) {
        const thoughtPart = thinkBuf.slice(0, closeIdx);
        const afterPart = thinkBuf.slice(closeIdx + thinkCloseTag.length).replace(/^\s+/, "");
        thinkBuf = "";
        thinkState = "normal";
        emitReasoning(thoughtPart);
        if (afterPart) emitText(afterPart);
      } else if (thinkBuf.length > thinkCloseTag.length) {
        const safeLen = thinkBuf.length - thinkCloseTag.length;
        emitReasoning(thinkBuf.slice(0, safeLen));
        thinkBuf = thinkBuf.slice(safeLen);
      }
    }
  };

  const onAbort = () => {
    reader.cancel().catch(() => {});
  };
  if (signal) {
    if (signal.aborted) {
      reader.cancel().catch(() => {});
      const err = new Error("Permintaan dibatalkan oleh user.");
      err.name = "AbortError";
      throw err;
    }
    signal.addEventListener("abort", onAbort, { once: true });
  }

  const processRawEvent = (rawEvent) => {
    const dataLines = rawEvent
      .split(/\r?\n/)
      .filter((l) => l.startsWith("data:"))
      .map((l) => l.slice(5).trim());

    for (const payload of dataLines) {
      if (!payload) continue;
      if (payload === "[DONE]") {
        streamDone = true;
        break;
      }
      let parsed;
      try {
        parsed = JSON.parse(payload);
      } catch {
        continue;
      }
      if (parsed.usage) usage = parsed.usage;

      const choice = parsed?.choices?.[0];
      if (choice?.finish_reason) finishReason = choice.finish_reason;
      const delta = choice?.delta;
      if (!delta) continue;

      const reasoningChunk = extractReasoningField(delta);
      if (reasoningChunk.length > 0) {
        emitReasoning(reasoningChunk);
      }

      if (typeof delta.content === "string" && delta.content.length > 0) {
        processContentChunk(delta.content);
      }

      if (Array.isArray(delta.tool_calls)) {
        for (const tc of delta.tool_calls) {
          const idx = tc.index ?? 0;
          if (!toolMap.has(idx)) {
            toolMap.set(idx, {
              id: tc.id || `call_${idx}`,
              type: "function",
              function: { name: "", arguments: "" },
            });
          }
          const entry = toolMap.get(idx);
          if (tc.id) entry.id = tc.id;
          if (tc.function?.name) entry.function.name += tc.function.name;
          if (tc.function?.arguments) entry.function.arguments += tc.function.arguments;
          if (onToolCallDelta) {
            onToolCallDelta({
              index: idx,
              id: entry.id,
              name: entry.function.name,
              argumentsChunk: tc.function?.arguments || "",
              argumentsSoFar: entry.function.arguments,
            });
          }
        }
      }
    }
  };

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (onActivity) onActivity();
      if (signal?.aborted) {
        const err = new Error("Permintaan dibatalkan oleh user.");
        err.name = "AbortError";
        throw err;
      }
      if (done) {
        buffer += decoder.decode();
        if (buffer.trim()) {
          for (const rawEvent of buffer.split(/\r?\n\r?\n/)) {
            if (rawEvent.trim()) processRawEvent(rawEvent);
          }
          buffer = "";
        }
        break;
      }
      buffer += decoder.decode(value, { stream: true });

      const events = buffer.split(/\r?\n\r?\n/);
      buffer = events.pop() || "";

      for (const rawEvent of events) {
        processRawEvent(rawEvent);
        if (streamDone) break;
      }
      if (!streamDone && /(?:^|\r?\n)data:\s*\[DONE\]\s*(?:\r?\n|$)/.test(buffer)) {
        processRawEvent(buffer);
        buffer = "";
      }
      if (streamDone) {
        // Resolve immediately on [DONE] without waiting for slow proxy/server socket close
        void reader.cancel().catch(() => {});
        break;
      }
    }
  } finally {
    if (signal) signal.removeEventListener("abort", onAbort);
  }

  if (thinkBuf) {
    if (thinkState === "in_think") emitReasoning(thinkBuf);
    else emitText(thinkBuf);
    thinkBuf = "";
  }

  const toolCalls = [...toolMap.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([, v]) => v);

  return {
    message: {
      role: "assistant",
      content,
      tool_calls: toolCalls,
    },
    reasoning,
    finishReason,
    usage,
  };
}

function formatContextBadge(contextLength) {
  const num = Number(contextLength || 0);
  if (!Number.isFinite(num) || num <= 0) return "128K";
  if (num >= 1_000_000) return `${Math.round(num / 1_000_000)}M`;
  if (num >= 1_000) return `${Math.round(num / 1_000)}K`;
  return String(num);
}

export function mergeLiveModelsWithCatalog(liveItems, catalog = VERIFIED_MODELS, { defaultRole = "Model live sesuai paket aktif" } = {}) {
  if (!Array.isArray(liveItems) || liveItems.length === 0) return [];
  const liveById = new Map();
  for (const raw of liveItems) {
    const id = typeof raw === "string" ? raw.trim() : String(raw?.id || "").trim();
    if (!id || liveById.has(id)) continue;
    liveById.set(id, typeof raw === "object" && raw ? raw : { id });
  }
  if (liveById.size === 0) return [];

  const ordered = [];
  const seen = new Set();
  for (const item of catalog) {
    if (liveById.has(item.id)) {
      const liveMeta = liveById.get(item.id);
      ordered.push({
        ...item,
        context: liveMeta.context_length ? formatContextBadge(liveMeta.context_length) : item.context,
      });
      seen.add(item.id);
    }
  }
  for (const [id, liveMeta] of liveById.entries()) {
    if (seen.has(id)) continue;
    ordered.push({
      id,
      alias: id,
      label: id,
      context: formatContextBadge(liveMeta.context_length),
      role: String(liveMeta.description || defaultRole),
    });
  }
  return ordered;
}

export async function fetchAvailableModels({ baseUrl, apiKey, isLocal, timeoutMs = 6000, signal } = {}) {
  const cleanBase = String(baseUrl || "").trim().replace(/\/+$/, "");
  const cleanKey = String(apiKey || "").trim();
  const localEndpoint = Boolean(isLocal || isLocalBaseUrl(cleanBase));
  const fallbackModels = isLocal ? [] : [...VERIFIED_MODELS];
  if (!cleanBase || (!cleanKey && !localEndpoint)) {
    return { ok: false, models: fallbackModels, error: "API Key atau Base URL belum dikonfigurasi." };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), Math.max(1000, Number(timeoutMs) || 6000));
  const onParentAbort = () => controller.abort();
  if (signal) {
    if (signal.aborted) controller.abort();
    else signal.addEventListener("abort", onParentAbort, { once: true });
  }

  try {
    const headers = {
      ...CLIENT_IDENTITY_HEADERS,
      Accept: "application/json",
    };
    if (cleanKey) {
      headers.Authorization = `Bearer ${cleanKey}`;
    }
    const res = await fetch(`${cleanBase}/models`, {
      method: "GET",
      headers,
      signal: controller.signal,
    });
    if (!res.ok) {
      return { ok: false, models: fallbackModels, error: `HTTP ${res.status}` };
    }
    const json = await res.json();
    const list = Array.isArray(json?.data)
      ? json.data
      : Array.isArray(json?.models)
        ? json.models.map((m) => (typeof m === "string" ? m : { ...m, id: m?.id || m?.name || m?.model }))
        : [];
    const merged = mergeLiveModelsWithCatalog(list, VERIFIED_MODELS, {
      defaultRole: isLocal ? "Model AI lokal" : "Model live sesuai paket aktif",
    });
    if (merged.length === 0) {
      return { ok: false, models: fallbackModels, error: "Daftar model kosong." };
    }
    return { ok: true, models: merged };
  } catch (err) {
    return { ok: false, models: fallbackModels, error: err?.message || "Gagal mengambil daftar model." };
  } finally {
    clearTimeout(timer);
    if (signal) signal.removeEventListener("abort", onParentAbort);
  }
}

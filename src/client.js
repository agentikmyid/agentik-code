/**
 * OpenAI-compatible Chat Completions client with SSE streaming, reasoning_content,
 * friendly Indonesian error messages, automatic retry (429/5xx), abort support,
 * and tool-call delta accumulation.
 */

const RETRYABLE_STATUS = new Set([429, 502, 503, 504]);

export function formatApiError(status, errText = "") {
  const detail = String(errText || "").trim().slice(0, 200);
  switch (status) {
    case 401:
      return "API Key Agentik tidak valid atau sudah dicabut. Jalankan \"acode login\" atau buat key baru di https://agentik.my.id/dashboard";
    case 402:
      return "Saldo QRIS Agentik tidak mencukupi. Silakan top-up mulai Rp 10.000 di https://agentik.my.id/dashboard";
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

export async function createChatCompletion({
  baseUrl,
  apiKey,
  model,
  messages,
  tools,
  stream = true,
  onTextDelta = null,
  onReasoningDelta = null,
  onRetry = null,
  maxRetries = 2,
  retryBaseMs = 600,
  signal = undefined,
}) {
  let res;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      res = await fetch(`${baseUrl}/chat/completions`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${apiKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          model,
          messages,
          tools,
          tool_choice: tools?.length ? "auto" : undefined,
          stream,
          stream_options: stream ? { include_usage: true } : undefined,
        }),
        signal,
      });

      if (res.ok) break;

      const errText = await res.text().catch(() => "");
      if (RETRYABLE_STATUS.has(res.status) && attempt < maxRetries) {
        const delayMs = retryBaseMs * Math.pow(2, attempt);
        if (onRetry) {
          onRetry({ attempt: attempt + 1, maxRetries, delayMs, reason: `HTTP ${res.status}` });
        }
        await sleepWithSignal(delayMs, signal);
        continue;
      }

      throw new Error(formatApiError(res.status, errText));
    } catch (err) {
      if (err?.name === "AbortError" || signal?.aborted) {
        throw err;
      }
      const isNetworkErr = !res || err instanceof TypeError;
      if (isNetworkErr && attempt < maxRetries) {
        const delayMs = retryBaseMs * Math.pow(2, attempt);
        if (onRetry) {
          onRetry({ attempt: attempt + 1, maxRetries, delayMs, reason: err.message });
        }
        await sleepWithSignal(delayMs, signal);
        continue;
      }
      if (isNetworkErr) {
        throw new Error(`Gagal terhubung ke gateway Agentik (${baseUrl}): ${err.message}`);
      }
      throw err;
    }
  }

  const contentType = res.headers.get("content-type") || "";
  if (!stream || !contentType.includes("text/event-stream") || !res.body) {
    const data = await res.json();
    const message = data?.choices?.[0]?.message || { role: "assistant", content: "" };
    const reasoning = message.reasoning_content || message.reasoning || "";
    if (reasoning && onReasoningDelta) onReasoningDelta(reasoning);
    if (message.content && onTextDelta) onTextDelta(message.content);
    return {
      message: {
        role: "assistant",
        content: message.content || "",
        tool_calls: message.tool_calls || [],
      },
      reasoning,
      usage: data?.usage || null,
    };
  }

  return parseSseStream(res.body, { onTextDelta, onReasoningDelta, signal });
}

export async function parseSseStream(body, callbacks = null) {
  const opts = typeof callbacks === "function" ? { onTextDelta: callbacks } : callbacks || {};
  const { onTextDelta = null, onReasoningDelta = null, signal = undefined } = opts;
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let content = "";
  let reasoning = "";
  let usage = null;
  const toolMap = new Map();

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

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (signal?.aborted) {
        const err = new Error("Permintaan dibatalkan oleh user.");
        err.name = "AbortError";
        throw err;
      }
      if (done) break;
      buffer += decoder.decode(value, { stream: true });

      const events = buffer.split(/\r?\n\r?\n/);
      buffer = events.pop() || "";

      for (const rawEvent of events) {
        const dataLines = rawEvent
          .split(/\r?\n/)
          .filter((l) => l.startsWith("data:"))
          .map((l) => l.slice(5).trim());

        for (const payload of dataLines) {
          if (!payload || payload === "[DONE]") continue;
          let parsed;
          try {
            parsed = JSON.parse(payload);
          } catch {
            continue;
          }
          if (parsed.usage) usage = parsed.usage;

          const delta = parsed?.choices?.[0]?.delta;
          if (!delta) continue;

          const reasoningChunk =
            typeof delta.reasoning_content === "string"
              ? delta.reasoning_content
              : typeof delta.reasoning === "string"
                ? delta.reasoning
                : "";
          if (reasoningChunk.length > 0) {
            reasoning += reasoningChunk;
            if (onReasoningDelta) onReasoningDelta(reasoningChunk);
          }

          if (typeof delta.content === "string" && delta.content.length > 0) {
            content += delta.content;
            if (onTextDelta) onTextDelta(delta.content);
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
            }
          }
        }
      }
    }
  } finally {
    if (signal) signal.removeEventListener("abort", onAbort);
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
    usage,
  };
}

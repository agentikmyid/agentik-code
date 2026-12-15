/**
 * OpenAI-compatible Chat Completions client with SSE streaming & tool-call delta accumulation.
 */
export async function createChatCompletion({
  baseUrl,
  apiKey,
  model,
  messages,
  tools,
  stream = true,
  onTextDelta = null,
  signal = undefined,
}) {
  const res = await fetch(`${baseUrl}/chat/completions`, {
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

  if (!res.ok) {
    const errText = await res.text().catch(() => "");
    throw new Error(`Agentik API HTTP ${res.status}: ${errText.slice(0, 400)}`);
  }

  const contentType = res.headers.get("content-type") || "";
  if (!stream || !contentType.includes("text/event-stream") || !res.body) {
    const data = await res.json();
    const message = data?.choices?.[0]?.message || { role: "assistant", content: "" };
    if (message.content && onTextDelta) onTextDelta(message.content);
    return {
      message: {
        role: "assistant",
        content: message.content || "",
        tool_calls: message.tool_calls || [],
      },
      usage: data?.usage || null,
    };
  }

  return parseSseStream(res.body, onTextDelta);
}

export async function parseSseStream(body, onTextDelta = null) {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let content = "";
  let usage = null;
  const toolMap = new Map();

  while (true) {
    const { value, done } = await reader.read();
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

  const toolCalls = [...toolMap.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([, v]) => v);

  return {
    message: {
      role: "assistant",
      content,
      tool_calls: toolCalls,
    },
    usage,
  };
}

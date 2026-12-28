// Native Anthropic wire adapter. The normalized response is an internal compatibility contract only.
import { TextProviderError } from "./text-provider.ts";
type Block = { type: string; text?: string; image_url?: { url: string }; [key: string]: unknown };
type Message = {
  role: string;
  content?: string | Block[] | null;
  tool_call_id?: string;
  tool_calls?: Array<{ id: string; function: { name: string; arguments: string } }>;
};
export type ChatRequest = {
  model?: string;
  messages: Message[];
  max_tokens?: number;
  max_completion_tokens?: number;
  stream?: boolean;
  tools?: Array<{ type: string; function: { name: string; description?: string; parameters: unknown } }>;
  tool_choice?: string | { function: { name: string } };
  response_format?: { type: string; json_schema?: { schema: unknown } };
};
function contentBlocks(content: Message["content"]): Block[] {
  if (typeof content === "string") return [{ type: "text", text: content }];
  return (content ?? []).map((block) => {
    if (block.type === "text") return { type: "text", text: block.text ?? "" };
    if (block.type !== "image_url" || !block.image_url?.url) throw new TextProviderError("unsupported_content", 400);
    const url = block.image_url.url;
    const data = /^data:(image\/(?:jpeg|png|gif|webp));base64,(.+)$/s.exec(url);
    return {
      type: "image",
      source: data ? { type: "base64", media_type: data[1], data: data[2] } : { type: "url", url },
    };
  });
}
export function anthropicRequest(request: ChatRequest, model: string): Record<string, unknown> {
  const system: Block[] = [];
  const messages: Array<{ role: string; content: Block[] }> = [];
  for (const msg of request.messages) {
    if (msg.role === "system" || msg.role === "developer") {
      system.push(...contentBlocks(msg.content));
      continue;
    }
    let content: Block[];
    if (msg.role === "tool") {
      content = [{ type: "tool_result", tool_use_id: msg.tool_call_id, content: msg.content ?? "" }];
    } else {
      content = contentBlocks(msg.content);
      for (const tool of msg.tool_calls ?? []) {
        content.push({
          type: "tool_use",
          id: tool.id,
          name: tool.function.name,
          input: JSON.parse(tool.function.arguments),
        });
      }
    }
    const role = msg.role === "assistant" ? "assistant" : "user";
    const last = messages.at(-1);
    if (last?.role === role) last.content.push(...content);
    else messages.push({ role, content });
  }
  const result: Record<string, unknown> = {
    model,
    max_tokens: request.max_completion_tokens ?? request.max_tokens ?? 4096,
    system,
    messages,
  };
  if (request.tools?.length) {
    result.tools = request.tools.map((t) => ({
      name: t.function.name,
      description: t.function.description,
      input_schema: t.function.parameters,
    }));
    result.tool_choice = typeof request.tool_choice === "object"
      ? { type: "tool", name: request.tool_choice.function.name }
      : {
        type: request.tool_choice === "required"
          ? (["claude-sonnet-5-5", "claude-opus-5-5", "claude-fable-5-2"].includes(model) ? "auto" : "any")
          : request.tool_choice === "none"
          ? "none"
          : "auto",
      };
  }
  if (
    ["claude-sonnet-5-5", "claude-opus-5-5", "claude-fable-5-2"].includes(model) &&
    typeof request.tool_choice === "object"
  ) throw new TextProviderError("unsupported_tool_choice", 400);
  if (request.response_format?.type === "json_schema") {
    result.output_config = { format: { type: "json_schema", schema: request.response_format.json_schema?.schema } };
  }
  // Sonnet/Opus 5.5 думают по умолчанию на high; размышления идут в тот же max_tokens и обрывали бы
  // длинные тезисы. medium — проверено живым вызовом 28.12.2026 (инструменты + auto).
  if (["claude-sonnet-5-5", "claude-opus-5-5"].includes(model)) {
    result.output_config = { ...(result.output_config ?? {}), effort: "medium" };
  }
  if (request.response_format?.type === "json_object") {
    // Existing object callers retain their domain validators. Do not pretend an arbitrary object is a strict schema.
    system.push({
      type: "text",
      text: "Return only a valid JSON object matching the requested product fields. No markdown fences.",
    });
  }
  return result;
}
export type AnthropicMessage = {
  model: string;
  stop_reason: string;
  content: Array<{ type: string; text?: string; id?: string; name?: string; input?: unknown }>;
  usage?: {
    input_tokens?: number;
    output_tokens?: number;
    cache_read_input_tokens?: number;
    cache_creation_input_tokens?: number;
  };
};
export function normalizedAnthropic(data: AnthropicMessage) {
  if (data.stop_reason === "max_tokens" || data.stop_reason === "model_context_window_exceeded") {
    throw new TextProviderError("truncated", 502);
  }
  if (data.stop_reason === "refusal" || data.content?.some((b) => b.type === "refusal")) {
    throw new TextProviderError("refusal", 422);
  }
  if (!["end_turn", "tool_use", "stop_sequence"].includes(data.stop_reason)) {
    throw new TextProviderError("invalid_response", 502);
  }
  const text = data.content.filter((b) => b.type === "text").map((b) => b.text ?? "").join("");
  const tools = data.content.filter((b) => b.type === "tool_use").map((b) => ({
    id: b.id,
    type: "function",
    function: { name: b.name, arguments: JSON.stringify(b.input) },
  }));
  if (!text.trim() && !tools.length) throw new TextProviderError("empty_response", 502);
  return {
    model: data.model,
    choices: [{
      finish_reason: tools.length ? "tool_calls" : "stop",
      message: { role: "assistant", content: text, ...(tools.length ? { tool_calls: tools } : {}) },
    }],
    usage: { prompt_tokens: data.usage?.input_tokens, completion_tokens: data.usage?.output_tokens },
  };
}

import type { KeyLike } from "./workspace-keys.ts";
import { externalFetch, ExternalFetchError, type ExternalFetchOptions } from "./external-fetch.ts";
import {
  type AnthropicMessage,
  anthropicRequest,
  type ChatRequest,
  normalizedAnthropic,
} from "./anthropic-messages.ts";
import { providerFailure, type TextProvider, TextProviderError } from "./text-provider.ts";
import { recordModelUsage } from "./model-usage.ts";
import { assertModelAllowed } from "./model-scope.ts";
const response = (body: unknown, status = 200) =>
  Response.json(body, { status, headers: { "x-swarm-text-provider": "anthropic" } });

/** All text calls go through this adapter; STT and embeddings keep their explicit OpenAI path. */
export async function textFetch(
  key: KeyLike,
  url: string,
  init: RequestInit,
  opts: ExternalFetchOptions,
): Promise<Response> {
  const config = typeof key === "string" ? null : await key.textConfig?.();
  const reserveEnabled = typeof key !== "string" && await key.reserveEnabled?.();
  const primaryInit = config?.provider === "openai"
    ? {
      ...init,
      redirect: "error" as const,
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${config.key}` },
      body: JSON.stringify({ ...JSON.parse(String(init.body)), model: config.model }),
    }
    : init;
  const primaryOpts = {
    ...opts,
    ...(reserveEnabled ? { attempts: 1 } : {}),
    usage: { ...opts.usage, ...(config ? { source: "workspace", provider: "openai" } : {}) },
  };
  let primary: Response | undefined;
  let native: { provider: TextProvider; model: string; key: string; source: "workspace" | "server" } | null =
    config?.provider === "anthropic" ? config : null;
  if (!native) {
    try {
      primary = await externalFetch(url, primaryInit, primaryOpts);
      if (primary.ok || !reserveEnabled || ![401, 402, 429].includes(primary.status) && primary.status < 500) {
        return primary;
      }
    } catch (error) {
      if (!reserveEnabled || !(error instanceof ExternalFetchError) || opts.signal?.aborted) throw error;
      if (typeof key !== "string") await key.noteError();
    }
    if (primary && typeof key !== "string") await key.noteResponse(primary);
    native = typeof key === "string" ? null : await key.reserveConfig?.() ?? null;
    if (!native) {
      if (primary) return primary;
      throw new TextProviderError("provider_unavailable", 503);
    }
    await primary?.body?.cancel();
  }
  assertModelAllowed("text-provider");
  const request = JSON.parse(String(init.body)) as ChatRequest;
  const configNative = native;
  const nativeInit = {
    method: "POST",
    redirect: "error" as const,
    headers: { "Content-Type": "application/json", "x-api-key": configNative.key, "anthropic-version": "2023-06-01" },
    body: JSON.stringify(anthropicRequest(request, configNative.model)),
  };
  const endpoint = "https://api.anthropic.com/v1/messages";
  let res: Response;
  try {
    res = await externalFetch(endpoint, nativeInit, { ...opts, service: "anthropic", attempts: 1 });
  } catch {
    if (opts.signal?.aborted) throw opts.signal.reason;
    await (typeof key === "string" ? undefined : key.noteTextOutcome?.("network"));
    return response({ error: { code: "network", message: "network" } }, 503);
  }
  if (!res.ok) {
    const code = providerFailure(res.status, await res.json().catch(() => null));
    await (typeof key === "string" ? undefined : key.noteTextOutcome?.(code));
    // Never return raw provider diagnostics to legacy callers that print error.message.
    return response({ error: { code, message: code } }, res.status);
  }
  await (opts.recordUsageFn ?? recordModelUsage)(endpoint, nativeInit, res, {
    ...opts.usage,
    provider: "anthropic",
    source: configNative.source,
  });
  const data = await res.json().catch(() => null) as AnthropicMessage;
  let normalized;
  try {
    normalized = normalizedAnthropic(data);
  } catch (e) {
    if (e instanceof TextProviderError) return response({ error: { code: e.code, message: e.code } }, e.status);
    throw new TextProviderError("invalid_response", 502);
  }
  if (request.tool_choice === "required" && normalized.choices[0].finish_reason !== "tool_calls") {
    return response({ error: { code: "tool_required", message: "tool_required" } }, 502);
  }
  if (request.response_format) {
    try {
      const parsed = JSON.parse(normalized.choices[0].message.content);
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        throw new TextProviderError("invalid_json", 502);
      }
    } catch {
      return response({ error: { code: "invalid_json", message: "invalid_json" } }, 502);
    }
  }
  await (typeof key === "string" ? undefined : key.noteTextOutcome?.("accepted"));
  if (!request.stream) return response(normalized);
  // Preserve existing web SSE response contract; validated whole message is emitted atomically.
  const choice = normalized.choices[0];
  const frame = { model: data.model, choices: [{ index: 0, delta: choice.message, finish_reason: null }] };
  return new Response(
    `data: ${JSON.stringify(frame)}\n\ndata: ${
      JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: choice.finish_reason }] })
    }\n\ndata: [DONE]\n\n`,
    { headers: { "Content-Type": "text/event-stream", "x-swarm-text-provider": "anthropic" } },
  );
}

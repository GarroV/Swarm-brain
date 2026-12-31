import type { KeyLike } from "./workspace-keys.ts";
import { externalFetch, ExternalFetchError, type ExternalFetchOptions } from "./external-fetch.ts";
import {
  type AnthropicMessage,
  anthropicRequest,
  type ChatRequest,
  normalizedAnthropic,
} from "./anthropic-messages.ts";
import { providerFailure, type TextProvider, TextProviderError } from "./text-provider.ts";
import { effectiveUsageLabel, recordModelUsage } from "./model-usage.ts";
import { assertModelAllowed } from "./model-scope.ts";
import { observeProviderResult } from "./key-health-store.ts";
import type { ReserveOutcome } from "./key-health.ts";
const response = (body: unknown, status = 200) =>
  Response.json(body, { status, headers: { "x-swarm-text-provider": "anthropic" } });

/** All text calls go through this adapter; STT and embeddings keep their explicit OpenAI path. */
export async function textFetch(
  key: KeyLike,
  url: string,
  init: RequestInit,
  opts: ExternalFetchOptions,
): Promise<Response> {
  opts = {
    ...opts,
    usage: effectiveUsageLabel({
      ...opts.usage,
      ...(typeof key === "string" ? {} : { source: key.source, groupId: key.groupId ?? undefined }),
    }),
  };
  if (typeof key !== "string" && key.multiConnection) return await externalFetch(url, init, opts);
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
    healthDeferred: Boolean(reserveEnabled),
    ...(reserveEnabled ? { attempts: 1 } : {}),
    usage: { ...opts.usage, ...(config ? { source: "workspace", provider: "openai" } : {}) },
  };
  let primary: Response | undefined;
  const notePrimary = (reserve: ReserveOutcome, confirmed = false) =>
    observeProviderResult(
      url,
      primaryInit,
      primaryOpts.usage?.source,
      primaryOpts.usage?.groupId,
      primary ?? null,
      confirmed,
      reserve,
    );
  let native: { provider: TextProvider; model: string; key: string; source: "workspace" | "server" } | null =
    config?.provider === "anthropic" ? config : null;
  if (!native) {
    try {
      primary = await externalFetch(url, primaryInit, primaryOpts);
      if (primary.ok || !reserveEnabled || ![401, 402, 429].includes(primary.status) && primary.status < 500) {
        if (reserveEnabled) {
          const data = primary.ok && !primary.headers.get("content-type")?.includes("text/event-stream")
            ? await primary.clone().json().catch(() => null)
            : null;
          await notePrimary(
            "unknown",
            Boolean(data?.choices?.[0]?.message?.content || data?.choices?.[0]?.message?.tool_calls?.length),
          );
        }
        return primary;
      }
    } catch (error) {
      if (!reserveEnabled || !(error instanceof ExternalFetchError) || opts.signal?.aborted) throw error;
      if (typeof key !== "string") await key.noteError();
    }
    if (primary && typeof key !== "string") await key.noteResponse(primary);
    try {
      native = typeof key === "string" ? null : await key.reserveConfig?.() ?? null;
    } catch (error) {
      await notePrimary("failed");
      throw error;
    }
    if (!native) {
      await notePrimary("disabled");
      if (primary) return primary;
      throw new TextProviderError("provider_unavailable", 503);
    }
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
    res = await externalFetch(endpoint, nativeInit, {
      ...opts,
      service: "anthropic",
      attempts: 1,
      healthDeferred: true,
      usage: { ...opts.usage, source: configNative.source, provider: "anthropic" },
    });
  } catch {
    if (opts.signal?.aborted) throw opts.signal.reason;
    await notePrimary("failed");
    await observeProviderResult(endpoint, nativeInit, configNative.source, opts.usage?.groupId, null, false, "failed");
    await (typeof key === "string" ? undefined : key.noteTextOutcome?.("network"));
    return response({ error: { code: "network", message: "network" } }, 503);
  }
  if (!res.ok) {
    await notePrimary("failed");
    await observeProviderResult(endpoint, nativeInit, configNative.source, opts.usage?.groupId, res, false, "failed");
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
  const healthResponse = Response.json(data);
  let normalized;
  try {
    normalized = normalizedAnthropic(data);
  } catch (e) {
    await notePrimary("failed");
    if (e instanceof TextProviderError) return response({ error: { code: e.code, message: e.code } }, e.status);
    throw new TextProviderError("invalid_response", 502);
  }
  if (request.tool_choice === "required" && normalized.choices[0].finish_reason !== "tool_calls") {
    await notePrimary("failed");
    return response({ error: { code: "tool_required", message: "tool_required" } }, 502);
  }
  if (request.response_format) {
    try {
      const parsed = JSON.parse(normalized.choices[0].message.content);
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        throw new TextProviderError("invalid_json", 502);
      }
    } catch {
      await notePrimary("failed");
      return response({ error: { code: "invalid_json", message: "invalid_json" } }, 502);
    }
  }
  await (typeof key === "string" ? undefined : key.noteTextOutcome?.("accepted"));
  await notePrimary("succeeded");
  await observeProviderResult(
    endpoint,
    nativeInit,
    configNative.source,
    opts.usage?.groupId,
    healthResponse,
    true,
    "succeeded",
  );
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

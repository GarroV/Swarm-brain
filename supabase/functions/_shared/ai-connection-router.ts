import { type EmbeddingGate, embeddingGate } from "./embedding-transport.ts";
import type { SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2";
import { type AiCapability, type AiConnection, connectionCredential, eligibleConnections } from "./ai-connections.ts";
import { anthropicRequest, type ChatRequest, normalizedAnthropic } from "./anthropic-messages.ts";
import { ExternalFetchError, type ExternalFetchOptions } from "./external-fetch.ts";
import { providerFailure, TextProviderError } from "./text-provider.ts";
import { observeProviderResult } from "./key-health-store.ts";
import { recordModelUsage } from "./model-usage.ts";
import { validEmbedding } from "./embedding-incident.ts";
export const MAX_CONNECTION_ATTEMPTS = 8;
export function requestCapabilities(url: string, init: RequestInit): AiCapability[] {
  if (url.endsWith("/embeddings")) return ["embeddings"];
  if (url.endsWith("/audio/transcriptions")) return ["stt"];
  const request = JSON.parse(String(init.body)) as ChatRequest;
  const serialized = JSON.stringify(request.messages);
  return [
    "text",
    ...(request.tools?.length ? ["tools" as const] : []),
    ...(serialized.includes('"image_url"') ? ["vision" as const] : []),
  ];
}
const safeError = (code: string, status = 503) => Response.json({ error: { code, message: code } }, { status });
type Transport = (url: string, init: RequestInit, opts: ExternalFetchOptions) => Promise<Response>;
/** Retries only provider computation. No business callback, tool execution or emitted stream is replayed here. */
export async function routeConnections(
  db: SupabaseClient,
  rows: AiConnection[],
  url: string,
  init: RequestInit,
  opts: ExternalFetchOptions,
  send: Transport,
): Promise<Response> {
  const deadline = Date.now() + opts.timeoutMs;
  const required = requestCapabilities(url, init);
  const candidates = eligibleConnections(rows, required);
  const observations: Array<
    {
      url: string;
      init: RequestInit;
      c: AiConnection;
      res: Response | null;
      confirmed: boolean;
      indexing?: { since: string | null; next: string };
    }
  > = [];
  async function finish(response: Response, succeeded = false, pending = false) {
    for (const o of observations) {
      await observeProviderResult(
        o.url,
        o.init,
        o.c.source,
        o.c.group_id,
        o.res,
        o.confirmed,
        succeeded ? "succeeded" : pending ? "unknown" : "failed",
        false,
        o.indexing,
      );
    }
    const headers = new Headers(response.headers);
    headers.set("x-swarm-ai-managed", "true");
    const actual = observations.at(-1)?.c;
    if (actual) {
      headers.set("x-swarm-ai-model", actual.model);
      headers.set("x-swarm-ai-connection", actual.id);
      headers.set("x-swarm-text-provider", actual.provider);
    }
    return new Response(response.body, { status: response.status, headers });
  }
  let last = safeError("provider_unavailable");
  for (const c of candidates.slice(0, MAX_CONNECTION_ATTEMPTS)) {
    opts.signal?.throwIfAborted();
    const remaining = deadline - Date.now();
    if (remaining <= 0) break;
    let credential: string;
    try {
      credential = await connectionCredential(db, c);
    } catch (e) {
      if (!(e instanceof TextProviderError)) throw e;
      last = safeError(e.code);
      continue;
    }
    const native = c.provider === "anthropic";
    const endpoint = native ? "https://api.anthropic.com/v1/messages" : url;
    let body = init.body;
    if (required.includes("stt")) {
      if (!(body instanceof FormData)) return safeError("invalid_request", 400);
      const form = new FormData();
      for (const [k, v] of body.entries()) form.append(k, v);
      form.set("model", c.model);
      if (c.model === "whisper-1") {
        form.delete("keywords[]");
        form.delete("languages[]");
      }
      body = form;
    } else {
      const request = JSON.parse(String(body));
      body = JSON.stringify(native ? anthropicRequest(request, c.model) : { ...request, model: c.model });
    }
    const headers = new Headers(init.headers);
    headers.delete("authorization");
    headers.delete("x-api-key");
    if (native) {
      headers.delete("OpenAI-Project");
      headers.delete("OpenAI-Organization");
      headers.set("x-api-key", credential);
      headers.set("anthropic-version", "2023-06-01");
    } else headers.set("Authorization", `Bearer ${credential}`);
    const attemptInit = { ...init, headers, body, redirect: "error" as const };
    const usage = { ...opts.usage, source: c.source, provider: c.provider, connectionId: c.id };
    let gate: EmbeddingGate | null = null;
    if (required.includes("embeddings")) {
      gate = await (opts.embeddingGateFn ?? embeddingGate)(attemptInit, c.source, c.group_id);
      if (gate && !await gate.claim(opts.embeddingRecheck)) {
        last = safeError("embedding_deferred");
        continue;
      }
    }
    let res: Response;
    try {
      res = await send(endpoint, attemptInit, {
        ...opts,
        usage,
        service: c.provider,
        attempts: 1,
        timeoutMs: Math.max(1, deadline - Date.now()),
        healthDeferred: true,
      });
    } catch (e) {
      if (opts.signal?.aborted) throw opts.signal.reason;
      if (!(e instanceof ExternalFetchError)) throw e;
      const indexing = await gate?.note(0, {});
      await outcome(db, c, "network");
      last = safeError("network");
      observations.push({ url: endpoint, init: attemptInit, c, res: null, confirmed: false, indexing });
      continue;
    }
    const indexing = await gate?.note(res.status, await res.clone().json().catch(() => ({})));
    const observation = { url: endpoint, init: attemptInit, c, res: res.clone(), confirmed: false, indexing };
    observations.push(observation);
    if (!res.ok) {
      const code = providerFailure(res.status, await res.clone().json().catch(() => null));
      await outcome(db, c, code);
      await res.body?.cancel();
      last = safeError(code, res.status);
      if (![401, 402, 429].includes(res.status) && res.status < 500) return await finish(last);
      continue;
    }
    // A started stream is returned once. Later read failure never causes a second provider call.
    if (res.headers.get("content-type")?.includes("text/event-stream")) return await finish(res, false, true);
    const data = await res.clone().json().catch(() => null);
    let result = res;
    let confirmed = required.includes("embeddings")
      ? validEmbedding(data)
      : required.includes("stt")
      ? typeof data?.text === "string"
      : Boolean(data?.choices?.[0]?.message?.content || data?.choices?.[0]?.message?.tool_calls?.length);
    if (native) {
      await (opts.recordUsageFn ?? recordModelUsage)(endpoint, attemptInit, res, usage);
      try {
        const normalized = normalizedAnthropic(data);
        const request = JSON.parse(String(init.body));
        if (request.tool_choice === "required" && normalized.choices[0].finish_reason !== "tool_calls") {
          return await finish(safeError("tool_required", 502));
        }
        if (request.response_format) {
          const parsed = JSON.parse(normalized.choices[0].message.content);
          if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
            return await finish(safeError("invalid_json", 502));
          }
        }
        confirmed = true;
        if (request.stream) {
          const choice = normalized.choices[0];
          result = new Response(
            `data: ${
              JSON.stringify({ model: data.model, choices: [{ index: 0, delta: choice.message, finish_reason: null }] })
            }\n\ndata: ${
              JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: choice.finish_reason }] })
            }\n\ndata: [DONE]\n\n`,
            { headers: { "Content-Type": "text/event-stream" } },
          );
        } else result = Response.json(normalized);
      } catch {
        return await finish(safeError("invalid_response", 502));
      }
    }
    if (!confirmed) return await finish(safeError("invalid_response", 502));
    await outcome(db, c, "accepted");
    observation.confirmed = true;
    const resultHeaders = new Headers(result.headers);
    resultHeaders.set("x-swarm-ai-connection", c.id);
    resultHeaders.set("x-swarm-text-provider", c.provider);
    return await finish(new Response(result.body, { status: result.status, headers: resultHeaders }), true);
  }
  return await finish(last);
}
async function outcome(db: SupabaseClient, c: AiConnection, status: string) {
  const delay = status === "auth"
    ? 3600000
    : status === "quota"
    ? 3600000
    : status === "rate_limit"
    ? 60000
    : status === "accepted"
    ? 0
    : 15000;
  const { error } = await db.from("workspace_ai_connections").update({
    check_status: status,
    cooldown_until: delay ? new Date(Date.now() + delay).toISOString() : null,
  }).eq("group_id", c.group_id).eq("id", c.id).eq("revision", c.revision);
  if (error) throw new TextProviderError("storage_unavailable", 503);
}

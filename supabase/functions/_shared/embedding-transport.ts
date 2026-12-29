import { createClient, type SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2";
import { embeddingMessages, embeddingNotice, embeddingOutcome, validEmbedding } from "./embedding-incident.ts";
import { connectionHealthEnabled } from "./key-health-store.ts";

export interface EmbeddingGate {
  claim(manual?: boolean): Promise<boolean>;
  note(status: number, data: unknown): Promise<{ since: string | null; next: string } | undefined>;
}
// This digest is only an internal DB identity. Never return it, log it or include it in errors.
// Actual credential changes immediately get their own cooldown, including server key rotations.
export async function embeddingGate(
  init: RequestInit,
  source: string,
  groupId?: string,
): Promise<EmbeddingGate | null> {
  const url = Deno.env.get("SUPABASE_URL");
  const service = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!url || !service) return null;
  const auth = new Headers(init.headers).get("authorization") ?? "";
  const bytes = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(JSON.stringify([
      "openai:embeddings:text-embedding-3-small:1536",
      source,
      source === "server" ? "" : groupId,
      auth,
    ])),
  );
  const scope = Array.from(new Uint8Array(bytes), (b) => b.toString(16).padStart(2, "0")).join("");
  return makeEmbeddingGate(createClient(url, service), scope, source, groupId);
}
export function makeEmbeddingGate(db: SupabaseClient, scope: string, source: string, groupId?: string): EmbeddingGate {
  const rpc = async (name: string, args: Record<string, unknown>) => {
    const { data, error } = await db.rpc(name, args);
    if (error) throw new Error("embedding state unavailable");
    return data;
  };
  return {
    claim: async (manual = false) =>
      await rpc("claim_embedding_scope", {
        p_scope: scope,
        p_source: source,
        p_group: source === "server" ? null : groupId ?? null,
        p_manual: manual,
      }) === true,
    async note(status, data) {
      const code = (data as { error?: { code?: string; type?: string } })?.error;
      const outcome = embeddingOutcome(status, code?.code ?? code?.type ?? null, validEmbedding(data), new Date());
      await rpc("note_embedding_scope", { p_scope: scope, p_reason: outcome.reason, p_next: outcome.nextCheck });
      const { data: state, error } = await db.from("embedding_incidents")
        .select("started_at,next_check_at").eq("scope_id", scope).single();
      if (error) throw new Error("embedding state unavailable");
      const review = { since: state.started_at as string | null, next: state.next_check_at as string };
      if (connectionHealthEnabled()) return review; //140 owns notices;139 owns recovery leases.
      // SQL chooses recipients and their stored language, and atomically enqueues one event.
      const texts = Object.fromEntries(
        Object.keys(embeddingMessages).map((lang) => [lang, {
          waiting: embeddingNotice(lang, "project_spend_limit_exceeded", "{since}", "{next}"),
          recovered: embeddingNotice(lang, null, null, ""),
          failure: embeddingNotice(lang, "{reason}", "{since}", "{next}"),
        }]),
      );
      await rpc("enqueue_embedding_notice", { p_scope: scope, p_texts: texts });
      return review;
    },
  };
}

export function embeddingDeferredResponse(): Response {
  return Response.json({
    error: {
      code: "embedding_deferred",
      message: "OpenAI embeddings are waiting for provider recovery; semantic search is temporarily unavailable.",
    },
  }, {
    status: 503,
    headers: { "x-swarm-embedding-health": "managed" },
  });
}

import { createClient, type SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2";
import {
  classifyHealth,
  type Connection,
  connectionFor,
  type Evidence,
  healthNotice,
  healthWords,
  type ReserveOutcome,
} from "./key-health.ts";
import { deliverConnectionNotice } from "./key-health-delivery.ts";

export const connectionHealthEnabled = () => Deno.env.get("CONNECTION_HEALTH_ENABLED") === "on";
// Identity only inside the service-role incident store. Never expose or log this value.
export async function connectionScope(c: Connection, credential: string): Promise<string> {
  const bytes = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(JSON.stringify([
      "connection-health",
      c.provider,
      c.source,
      c.source === "server" ? "" : c.groupId,
      c.capability,
      credential,
    ])),
  );
  return "connection:" + Array.from(new Uint8Array(bytes), (b) => b.toString(16).padStart(2, "0")).join("");
}
export async function saveConnectionHealth(
  db: SupabaseClient,
  c: Connection,
  credential: string,
  e: Evidence,
  reserve: ReserveOutcome = "unknown",
  groups = c.groupId ? [c.groupId] : [],
  ready = true,
): Promise<void> {
  if (c.source === "server") {
    const { data, error } = await db.rpc("connection_health_relations", {
      p_provider: c.provider,
      p_own_keys: Deno.env.get("WORKSPACE_OWN_KEYS")?.trim().toLowerCase() !== "off",
      p_reserve_groups: Deno.env.get("ANTHROPIC_RESERVE_ENABLED") === "on"
        ? (Deno.env.get("ANTHROPIC_RESERVE_GROUP_IDS") ?? "").split(",").map((s) => s.trim()).filter(Boolean)
        : [],
    });
    if (error) throw new Error("connection relations unavailable");
    groups = [...new Set([...groups, ...(data ?? []) as string[]])];
  }
  const { error } = await db.rpc("note_connection_health", {
    p_scope: await connectionScope(c, credential),
    p_source: c.source,
    p_group: c.source === "server" ? null : c.groupId,
    p_provider: c.provider,
    p_capability: c.capability,
    p_reason: e.reason,
    p_evidence: e.proof,
    p_groups: groups,
    p_reserve: reserve,
    p_ready: ready,
    p_texts: Object.fromEntries(Object.keys(healthWords).map((lang) => [lang, healthNotice(lang, c, e, reserve)])),
  });
  if (error) throw new Error("connection health persistence unavailable");
}
export async function observeProviderResult(
  url: string,
  init: RequestInit,
  source: string | undefined,
  groupId: string | undefined,
  res: Response | null,
  confirmed = false,
  reserve: ReserveOutcome = "unknown",
  deferDelivery = false,
  indexing?: Evidence["indexing"],
): Promise<void> {
  if (!connectionHealthEnabled()) return;
  const headers = new Headers(init.headers);
  const credential = headers.get("x-api-key") ?? headers.get("authorization")?.replace(/^Bearer\s+/i, "") ?? "";
  if (!source) {
    const server = Deno.env.get("OPENAI_API_KEY");
    if (server && server === credential) source = "server";
  }
  const c = connectionFor(url, source, groupId);
  if (!c || !credential) return;
  try {
    const body = res && !res.ok ? await res.clone().json().catch(() => null) : null;
    let evidence = classifyHealth(res?.status ?? 0, body?.error?.code ?? body?.error?.type);
    evidence = { ...evidence, indexing };
    if (confirmed && res?.ok && c.capability !== "auth") evidence = { reason: null, proof: "confirmed" };
    if (res?.ok && c.capability === "embeddings" && !confirmed) {
      evidence = { reason: "provider", proof: "failure", indexing };
    }
    const endpoint = Deno.env.get("SUPABASE_URL");
    const service = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
    if (endpoint && service) {
      const db = createClient(endpoint, service);
      await saveConnectionHealth(db, c, credential, evidence, reserve, undefined, !deferDelivery);
      if (deferDelivery) return;
      const { sendTelegramCall } = await import("./notify-person.ts");
      await deliverConnectionNotice(db, sendTelegramCall);
    }
  } catch {
    console.error("[connection-health] outcome persistence failed");
  }
}

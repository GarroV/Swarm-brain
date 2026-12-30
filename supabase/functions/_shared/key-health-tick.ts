import { connectionCredential, connectionManifest } from "./ai-connections.ts";
import type { SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2";
import { resolveOpenAIKey, WorkspaceKeyError } from "./workspace-keys.ts";
import {
  checkProviderKey,
  resolveReserveProvider,
  resolveTextProvider,
  TextProviderError,
  textSelection,
} from "./text-provider.ts";
import { type Connection, type Evidence } from "./key-health.ts";
import { connectionHealthEnabled, connectionScope, saveConnectionHealth } from "./key-health-store.ts";
import { runEmbeddingDrain } from "./embedding-drain.ts";
import { deliverConnectionNotice } from "./key-health-delivery.ts";
import { sendTelegramCall } from "./notify-person.ts";

export async function runProductMaintenance(db: SupabaseClient, frozen: boolean, manualEmbeddings = false) {
  if (connectionHealthEnabled()) {
    try {
      await runConnectionHealthTick(db);
    } catch {
      console.error("[connection-health] tick failed");
    }
    try {
      await deliverConnectionNotice(db, sendTelegramCall);
    } catch {
      console.error("[connection-health] delivery failed");
    }
  }
  return frozen ? { filled: 0, failed: 0 } : await runEmbeddingDrain(db, manualEmbeddings);
}

/** Existing hourly product tick only; at most 20 workspaces, sequential (concurrency=1), 25s budget.
 * Probes are models/auth only, never paid generation. Embedding recovery stays with139's drain.
 */
export async function runConnectionHealthTick(db: SupabaseClient, fetchImpl: typeof fetch = fetch): Promise<number> {
  if (!connectionHealthEnabled()) return 0;
  const { data, error } = await db.rpc("connection_health_page");
  if (error) throw new Error("connection inventory unavailable");
  const start = Date.now();
  let checked = 0;
  const candidates: Array<{ c: Connection; key: string; evidence?: Evidence }> = [];
  for (const w of (data ?? []) as Array<{ id: string }>) {
    const manifest = await connectionManifest(db, w.id);
    if (manifest !== null) {
      for (const item of manifest.filter((item) => item.enabled).slice(0, 20)) {
        const c: Connection = { provider: item.provider, source: item.source, groupId: w.id, capability: "auth" };
        try {
          candidates.push({ c, key: await connectionCredential(db, item) });
        } catch {
          candidates.push({ c, key: "", evidence: { reason: "unreadable", proof: "configuration" } });
        }
      }
      continue;
    }
    const selection = await textSelection(db, w.id);
    for (const channel of ["primary", "reserve", "audio"] as const) {
      const provider = channel === "reserve" ? "anthropic" : "openai";
      const c: Connection = { provider, source: "workspace", groupId: w.id, capability: "auth" };
      if (
        channel === "primary" && selection.provider === "disabled" ||
        channel === "reserve" && !selection.reserve_enabled
      ) {
        // A disabled connection is configuration, not a provider incident; never probe it.
        // Server reserves are considered below through the existing resolver, not inherited after disable.
        if (channel === "primary" || selection.provider !== "legacy") {
          candidates.push({
            c: { ...c, capability: "text" },
            key: "configuration:disabled",
            evidence: { reason: "disabled", proof: "configuration" },
          });
          continue;
        }
      }
      try {
        const config = channel === "audio"
          ? await resolveOpenAIKey(db, w.id)
          : channel === "reserve"
          ? await resolveReserveProvider(
            db,
            w.id,
            selection.provider === "legacy" ? (await resolveOpenAIKey(db, w.id)).source : "workspace",
          )
          : await resolveTextProvider(db, w.id) ?? await resolveOpenAIKey(db, w.id);
        if (!config) continue;
        c.source = config.source;
        candidates.push({
          c,
          key: config.key ?? "",
          ...(!config.key ? { evidence: { reason: "missing", proof: "configuration" } as Evidence } : {}),
        });
      } catch (e) {
        if (!(e instanceof TextProviderError) && !(e instanceof WorkspaceKeyError)) throw e;
        candidates.push({
          c,
          key: "",
          evidence: {
            reason: e.code === "provider_disabled" ? "deleted" : e.code === "key_unreadable" ? "unreadable" : "missing",
            proof: "configuration",
          },
        });
      }
    }
  }
  const groups = new Map<string, { c: Connection; key: string; evidence?: Evidence; groups: string[] }>();
  for (const item of candidates) {
    const id = await connectionScope(item.c, item.key);
    const hit = groups.get(id);
    if (hit) hit.groups.push(item.c.groupId!);
    else groups.set(id, { ...item, groups: [item.c.groupId!] });
  }
  for (const [scope, item] of groups) {
    if (checked >= 20 || Date.now() - start > 15000) break; // <=20 scopes, one final10s probe
    const { data: claimed, error } = await db.rpc("claim_connection_probe", {
      p_scope: scope,
      p_source: item.c.source,
      p_group: item.c.source === "server" ? null : item.c.groupId,
    });
    if (error) throw new Error("connection probe claim unavailable");
    if (!claimed) continue;
    const status = item.evidence ? null : await checkProviderKey(item.c.provider, item.key, fetchImpl);
    const evidence: Evidence = item.evidence ??
      {
        reason: status === "accepted" ? null : status as Evidence["reason"],
        proof: status === "accepted" ? "limited" : "failure",
      };
    await saveConnectionHealth(db, item.c, item.key, evidence, "unknown", item.groups);
    checked++;
  }
  return checked;
}

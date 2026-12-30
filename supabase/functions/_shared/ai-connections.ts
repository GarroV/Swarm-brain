/** Workspace manifest and vault adapter. No secret-bearing row is returned by the admin API. */
import { createClient, type SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2";
import { activeKeyVersion, openSecretVersioned, sealSecretVersioned, secretsKeyConfigured } from "./secret-box.ts";
import { checkProviderKey, TEXT_MODELS, type TextProvider, TextProviderError } from "./text-provider.ts";
export const CAPABILITIES = ["text", "vision", "tools", "stt", "embeddings"] as const;
export type AiCapability = typeof CAPABILITIES[number];
export type AiConnection = {
  id: string;
  group_id: string;
  label: string;
  provider: TextProvider;
  model: string;
  capabilities: AiCapability[];
  priority: number;
  enabled: boolean;
  source: "workspace" | "server";
  last4: string | null;
  checked_at: string | null;
  check_status: string | null;
  cooldown_until: string | null;
  revision: string;
  legacy_selection?: boolean;
};
const PUBLIC =
  "id,group_id,label,provider,model,capabilities,priority,enabled,source,last4,checked_at,check_status,cooldown_until,revision,legacy_selection";
export function connectionDb(): SupabaseClient | null {
  const url = Deno.env.get("SUPABASE_URL"), key = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  return url && key ? createClient(url, key) : null;
}
export async function connectionManifest(db: SupabaseClient, groupId: string): Promise<AiConnection[] | null> {
  const { data: policy, error } = await db.from("workspace_ai_policy").select("group_id").eq("group_id", groupId)
    .maybeSingle();
  if (error && ["42P01", "PGRST205"].includes(error.code)) return null;
  if (error) throw new TextProviderError("storage_unavailable", 503);
  if (!policy) return null;
  const result = await db.from("workspace_ai_connections").select(PUBLIC).eq("group_id", groupId).order("priority")
    .order("id");
  if (result.error) throw new TextProviderError("storage_unavailable", 503);
  return (result.data as AiConnection[]).map((c) =>
    c.legacy_selection && c.provider === "openai" && Deno.env.get("WORKSPACE_OWN_KEYS")?.trim().toLowerCase() === "off"
      ? { ...c, source: "server", last4: null }
      : c
  );
}
export async function connectionCredential(db: SupabaseClient, c: AiConnection): Promise<string> {
  const { data, error } = await db.from("workspace_ai_connections").select(
    "ciphertext,iv,key_version,legacy_kind,revision",
  )
    .eq("group_id", c.group_id).eq("id", c.id).eq("revision", c.revision).maybeSingle();
  if (error || !data) throw new TextProviderError("key_missing");
  if (c.source === "server") {
    const key = Deno.env.get(c.provider === "openai" ? "OPENAI_API_KEY" : "ANTHROPIC_API_KEY");
    if (!key) throw new TextProviderError("key_missing");
    return key;
  }
  let row: { ciphertext: string; iv: string; key_version?: number; revision?: string } = data,
    aad = `${c.group_id}:connection:${c.id}`;
  if (data.legacy_kind) {
    const old = await db.from("workspace_secrets").select("ciphertext,iv,key_version,revision").eq(
      "group_id",
      c.group_id,
    ).eq(
      "kind",
      data.legacy_kind,
    ).maybeSingle();
    if (old.error || !old.data) throw new TextProviderError("key_missing");
    row = old.data;
    aad = `${c.group_id}:${data.legacy_kind}`;
  }
  let key: string;
  try {
    key = await openSecretVersioned(row, aad);
  } catch {
    throw new TextProviderError("key_unreadable");
  }
  // Encryption-only rotation preserves logical credential revision, so concurrent outcome CAS stays valid.
  // A replacement/delete changes revision or removes the row and cannot be overwritten by this reseal.
  try {
    const version = row.key_version ?? 1;
    if (row.revision && activeKeyVersion() !== version) {
      const sealed = await sealSecretVersioned(key, aad);
      const query = db.from(data.legacy_kind ? "workspace_secrets" : "workspace_ai_connections").update(sealed)
        .eq("group_id", c.group_id).eq("revision", row.revision).eq("key_version", version);
      const result = data.legacy_kind ? await query.eq("kind", data.legacy_kind) : await query.eq("id", c.id);
      if (result.error) console.error("[ai-connections] encryption rotation persistence failed");
    }
  } catch {
    console.error("[ai-connections] encryption rotation unavailable");
  }
  return key;
}
export function eligibleConnections(
  rows: readonly AiConnection[],
  required: readonly AiCapability[],
  now = Date.now(),
) {
  return rows.filter((c, index) => rows.findIndex((item) => item.id === c.id) === index).filter((c) =>
    c.enabled && required.every((cap) => c.capabilities.includes(cap)) &&
    (!c.cooldown_until || Date.parse(c.cooldown_until) <= now)
  ).sort((a, b) => a.priority - b.priority || a.id.localeCompare(b.id));
}
export async function listConnections(db: SupabaseClient, group: string) {
  const rows = await connectionManifest(db, group);
  return {
    managed: rows !== null,
    connections: (rows ?? []).map((c) => ({
      id: c.id,
      label: c.label,
      provider: c.provider,
      model: c.model,
      capabilities: c.capabilities,
      priority: c.priority,
      enabled: c.enabled,
      source: c.source,
      last4: c.last4,
      checked_at: c.checked_at,
      check_status: c.check_status,
      cooldown_until: c.cooldown_until,
    })),
    storage_available: secretsKeyConfigured(),
    defaults: TEXT_MODELS,
  };
}
export async function editConnection(
  db: SupabaseClient,
  group: string,
  action: string,
  body: Record<string, unknown>,
  fetchImpl = fetch,
) {
  const rows = await connectionManifest(db, group);
  const previous = rows?.find((c) => c.id === body.id);
  if (body.id && !previous) throw new TextProviderError("key_missing", 404);
  if (action === "DELETE" || action === "check") {
    if (!previous) throw new TextProviderError("key_missing", 404);
    if (action === "DELETE") {
      const { error } = await db.from("workspace_ai_connections").delete().eq("group_id", group).eq("id", previous.id);
      if (error) throw new TextProviderError("storage_unavailable", 503);
    } else {
      const status = await checkProviderKey(previous.provider, await connectionCredential(db, previous), fetchImpl);
      // Models acceptance never resets a generation cooldown or an incident.
      const { error } = await db.from("workspace_ai_connections").update({
        check_status: status,
        checked_at: new Date().toISOString(),
      }).eq("group_id", group).eq("id", previous.id).eq("revision", previous.revision);
      if (error) throw new TextProviderError("storage_unavailable", 503);
    }
    return await listConnections(db, group);
  }
  const provider = body.provider ?? previous?.provider;
  const label = body.label ?? previous?.label;
  const model = body.model ?? previous?.model;
  const capabilities = body.capabilities ?? previous?.capabilities;
  const priority = body.priority ?? previous?.priority ?? 100;
  const enabled = body.enabled ?? previous?.enabled ?? false;
  if (
    !["openai", "anthropic"].includes(String(provider)) || previous && provider !== previous.provider ||
    typeof label !== "string" || !label.trim() || label.length > 80 || !Array.isArray(capabilities) ||
    !capabilities.length ||
    capabilities.some((c) => !CAPABILITIES.includes(c)) ||
    provider === "anthropic" && capabilities.some((c) => ["stt", "embeddings"].includes(c)) ||
    !Number.isInteger(priority) || Number(priority) < 0 || Number(priority) > 100000 || typeof enabled !== "boolean"
  ) throw new TextProviderError("invalid_provider", 400);
  if (
    typeof model !== "string" || !/^[a-zA-Z0-9._:-]{1,120}$/.test(model) ||
    capabilities.includes("embeddings") && (model !== "text-embedding-3-small" || capabilities.length !== 1) ||
    capabilities.includes("stt") && (model !== "whisper-1" || capabilities.length !== 1)
  ) throw new TextProviderError("invalid_model", 400);
  const id = previous?.id ?? crypto.randomUUID();
  let secret = {};
  if (body.key !== undefined) {
    const key = typeof body.key === "string" ? body.key.trim() : "";
    if (key.length < 20 || key.length > 400 || /\s/.test(key)) throw new TextProviderError("invalid_format", 400);
    if (!secretsKeyConfigured()) throw new TextProviderError("storage_unavailable", 503);
    const status = await checkProviderKey(provider as TextProvider, key, fetchImpl);
    if (status !== "accepted") throw new TextProviderError(status, 400);
    secret = {
      ...await sealSecretVersioned(key, `${group}:connection:${id}`),
      legacy_kind: null,
      legacy_selection: false,
      cooldown_until: null,
      source: "workspace",
      last4: key.slice(-4),
      checked_at: new Date().toISOString(),
      check_status: status,
    };
  } else if (!previous) throw new TextProviderError("key_missing", 400);
  // Policy remains even after the final deletion. No inheritance is re-enabled by an empty list.
  const policy = await db.from("workspace_ai_policy").upsert({ group_id: group });
  if (policy.error) throw new TextProviderError("storage_unavailable", 503);
  const value = {
    id,
    group_id: group,
    label: label.trim(),
    provider,
    model,
    capabilities,
    priority,
    enabled,
    revision: crypto.randomUUID(),
    ...secret,
  };
  const result = previous
    ? await db.from("workspace_ai_connections").update(value).eq("group_id", group).eq("id", id).eq(
      "revision",
      previous.revision,
    )
    : await db.from("workspace_ai_connections").insert(value);
  if (result.error) throw new TextProviderError("storage_unavailable", 503);
  return await listConnections(db, group);
}

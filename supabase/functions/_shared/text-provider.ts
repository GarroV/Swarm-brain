// Explicit primary/reserve policy. Credentials reuse the existing versioned workspace vault.
import type { SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2";
import { openSecretVersioned, sealSecretVersioned, secretsKeyConfigured } from "./secret-box.ts";
export type TextProvider = "openai" | "anthropic";
export type Channel = "primary" | "reserve";
export const TEXT_MODELS = { openai: "gpt-4o-mini", anthropic: "claude-haiku-5-5" };
export type CheckStatus = "accepted" | "auth" | "quota" | "rate_limit" | "provider" | "network";
export type TextSelection = {
  provider: "openai" | "legacy" | "disabled";
  model: string | null;
  reserve_enabled: boolean;
  reserve_model: string | null;
};
export class TextProviderError extends Error {
  constructor(readonly code: string, readonly status = 409) {
    super(code);
  }
}
export function providerFailure(status: number, body: unknown): CheckStatus {
  const e = (body as { error?: { code?: string; type?: string; message?: string } })?.error;
  if (
    ["insufficient_quota", "project_spend_limit_exceeded", "billing_hard_limit_reached", "billing_not_active"].includes(
      e?.code ?? e?.type ?? "",
    ) || status === 402 || /credit balance|usage limit|spend limit/i.test(e?.message ?? "")
  ) return "quota";
  if (status === 401 || status === 403) return "auth";
  if (status === 429) return "rate_limit";
  return "provider";
}
const legacy: TextSelection = { provider: "legacy", model: null, reserve_enabled: false, reserve_model: null };
export async function textSelection(db: SupabaseClient, groupId?: string | null): Promise<TextSelection> {
  if (!groupId) return { ...legacy };
  const { data, error } = await db.from("workspace_text_provider").select(
    "provider, model, reserve_enabled, reserve_model",
  ).eq("group_id", groupId).maybeSingle();
  if (error) {
    if (["42P01", "PGRST205"].includes(error.code)) return { ...legacy };
    throw new TextProviderError("storage_unavailable", 503);
  }
  return data ? { ...legacy, ...data } : { ...legacy };
}
async function credential(db: SupabaseClient, groupId: string, provider: TextProvider, model: string) {
  const { data, error } = await db.from("workspace_secrets").select("ciphertext, iv, key_version").eq(
    "group_id",
    groupId,
  ).eq("kind", provider).maybeSingle();
  if (error || !data) throw new TextProviderError("key_missing");
  try {
    return {
      provider,
      model,
      key: await openSecretVersioned(data, `${groupId}:${provider}`),
      source: "workspace" as const,
    };
  } catch {
    throw new TextProviderError("key_unreadable");
  }
}
/** Primary only. A reserve never becomes primary and never borrows another key. */
export async function resolveTextProvider(db: SupabaseClient, groupId?: string | null) {
  const selection = await textSelection(db, groupId);
  if (selection.provider === "legacy") return null;
  if (selection.provider === "disabled") throw new TextProviderError("provider_disabled");
  if (!groupId || !selection.model) throw new TextProviderError("provider_unavailable");
  return await credential(db, groupId, "openai", selection.model);
}
// Server reserve is opt-in and allowlisted for canary workspaces. An explicit tenant row always overrides it.
async function inheritsServerReserve(db: SupabaseClient, groupId: string | null | undefined, primarySource: string) {
  if (!groupId || primarySource !== "server" || Deno.env.get("ANTHROPIC_RESERVE_ENABLED") !== "on") return false;
  const groups = (Deno.env.get("ANTHROPIC_RESERVE_GROUP_IDS") ?? "").split(",").map((value) => value.trim());
  if (!groups.includes(groupId)) return false;
  const { data, error } = await db.from("workspace_text_provider").select("group_id").eq("group_id", groupId)
    .maybeSingle();
  if (error) throw new TextProviderError("storage_unavailable", 503);
  return !data;
}
export async function reserveEnabled(db: SupabaseClient, groupId: string | null | undefined, primarySource: string) {
  return (await textSelection(db, groupId)).reserve_enabled || await inheritsServerReserve(db, groupId, primarySource);
}
export async function resolveReserveProvider(db: SupabaseClient, groupId?: string | null, primarySource = "workspace") {
  const selection = await textSelection(db, groupId);
  if (selection.reserve_enabled && groupId) {
    return await credential(db, groupId, "anthropic", selection.reserve_model ?? TEXT_MODELS.anthropic);
  }
  if (!await inheritsServerReserve(db, groupId, primarySource)) return null;
  const key = Deno.env.get("ANTHROPIC_API_KEY")?.trim();
  if (!key) throw new TextProviderError("key_missing");
  return {
    provider: "anthropic" as const,
    model: Deno.env.get("ANTHROPIC_RESERVE_MODEL")?.trim() || TEXT_MODELS.anthropic,
    key,
    source: "server" as const,
  };
}
async function channelStatus(db: SupabaseClient, groupId: string, selection: TextSelection, channel: Channel) {
  const kind = channel === "primary" ? "openai" : "anthropic";
  const { data, error } = await db.from("workspace_secrets").select("last4, checked_at, check_status").eq(
    "group_id",
    groupId,
  ).eq("kind", kind).maybeSingle();
  if (error && !["42P01", "PGRST205", "42703", "PGRST204"].includes(error.code)) {
    throw new TextProviderError("storage_unavailable", 503);
  }
  return {
    provider: channel === "primary" ? selection.provider : selection.reserve_enabled ? "anthropic" : "disabled",
    model: channel === "primary"
      ? selection.model ?? TEXT_MODELS.openai
      : selection.reserve_model ?? TEXT_MODELS.anthropic,
    source: channel === "primary" && selection.provider === "legacy" &&
        (!data || Deno.env.get("WORKSPACE_OWN_KEYS")?.trim().toLowerCase() === "off")
      ? "server"
      : "workspace",
    last4: data?.last4 ?? null,
    checked_at: data?.checked_at ?? null,
    check_status: data?.check_status ?? null,
    storage_available: !error && secretsKeyConfigured(),
    defaults: TEXT_MODELS,
    capabilities: { text: true, vision: true, tools: true, stt: false, embeddings: false },
  };
}
export async function textProviderStatus(db: SupabaseClient, groupId: string) {
  const selection = await textSelection(db, groupId);
  const primary = await channelStatus(db, groupId, selection, "primary");
  const reserve = await channelStatus(db, groupId, selection, "reserve");
  const inherited = await inheritsServerReserve(db, groupId, primary.source);
  return {
    primary,
    reserve: inherited
      ? {
        ...reserve,
        provider: "anthropic",
        source: "server",
        model: Deno.env.get("ANTHROPIC_RESERVE_MODEL")?.trim() || TEXT_MODELS.anthropic,
        last4: null,
        checked_at: null,
        check_status: null,
      }
      : reserve,
    reserve_enabled: inherited || selection.reserve_enabled,
  };
}
export async function checkProviderKey(
  provider: TextProvider,
  key: string,
  fetchImpl: typeof fetch = fetch,
): Promise<CheckStatus> {
  try {
    const res = await fetchImpl(
      provider === "anthropic" ? "https://api.anthropic.com/v1/models" : "https://api.openai.com/v1/models",
      {
        method: "GET",
        redirect: "error",
        signal: AbortSignal.timeout(10000),
        headers: provider === "anthropic"
          ? { "x-api-key": key, "anthropic-version": "2023-06-01" }
          : { Authorization: `Bearer ${key}` },
      },
    );
    if (res.ok) {
      await res.body?.cancel();
      return "accepted";
    }
    return providerFailure(res.status, await res.json().catch(() => null));
  } catch {
    return "network";
  }
}
export function textChannel(body: Record<string, unknown>): Channel {
  if (body.channel !== "primary" && body.channel !== "reserve") throw new TextProviderError("invalid_provider", 400);
  return body.channel;
}
export async function configureTextProvider(
  db: SupabaseClient,
  groupId: string,
  body: Record<string, unknown>,
  actor: number,
  fetchImpl: typeof fetch = fetch,
) {
  const channel = textChannel(body);
  const provider = channel === "primary" ? "openai" : "anthropic";
  const previous = await textSelection(db, groupId);
  const next = { ...previous };
  if (channel === "primary" && body.provider === "legacy") {
    if (body.confirm_server_key !== true) throw new TextProviderError("confirmation_required", 400);
    next.provider = "legacy";
    next.model = null;
  } else {
    const model = body.model ?? (channel === "primary" ? previous.model : previous.reserve_model) ??
      TEXT_MODELS[provider];
    if (typeof model !== "string" || !/^[a-zA-Z0-9._:-]{1,120}$/.test(model)) {
      throw new TextProviderError("invalid_model", 400);
    }
    if (body.key !== undefined) {
      const key = typeof body.key === "string" ? body.key.trim() : "";
      if (key.length < 20 || key.length > 400 || /\s/.test(key)) throw new TextProviderError("invalid_format", 400);
      if (!secretsKeyConfigured()) throw new TextProviderError("storage_unavailable", 503);
      const status = await checkProviderKey(provider, key, fetchImpl);
      if (status !== "accepted") throw new TextProviderError(status, 400);
      const sealed = await sealSecretVersioned(key, `${groupId}:${provider}`);
      const { error } = await db.from("workspace_secrets").upsert({
        group_id: groupId,
        kind: provider,
        ...sealed,
        revision: crypto.randomUUID(),
        last4: key.slice(-4),
        set_by: actor,
        set_at: new Date().toISOString(),
        checked_at: new Date().toISOString(),
        check_status: status,
        last_error: null,
        last_error_at: null,
      }, { onConflict: "group_id,kind" });
      if (error) throw new TextProviderError("storage_unavailable", 503);
    }
    const enabling = channel === "primary" || body.enabled === true ||
      (body.enabled !== false && previous.reserve_enabled);
    if (enabling && body.key === undefined) await credential(db, groupId, provider, model);
    if (channel === "primary") {
      next.provider = "openai";
      next.model = model;
    } else {
      next.reserve_model = model;
      next.reserve_enabled = body.enabled === undefined ? previous.reserve_enabled : body.enabled === true;
    }
  }
  const { error } = await db.from("workspace_text_provider").upsert({ group_id: groupId, ...next }, {
    onConflict: "group_id",
  });
  if (error) throw new TextProviderError("storage_unavailable", 503);
  return await textProviderStatus(db, groupId);
}
export async function removeTextProvider(db: SupabaseClient, groupId: string, channel: Channel) {
  const selection = await textSelection(db, groupId);
  const next = channel === "primary"
    ? { ...selection, provider: "disabled", model: null }
    : { ...selection, reserve_enabled: false };
  const { error } = await db.from("workspace_text_provider").upsert({ group_id: groupId, ...next }, {
    onConflict: "group_id",
  });
  if (error) throw new TextProviderError("storage_unavailable", 503);
  if (channel === "reserve") {
    const { error } = await db.from("workspace_secrets").delete().eq("group_id", groupId).eq("kind", "anthropic");
    if (error) throw new TextProviderError("storage_unavailable", 503);
  }
  return await textProviderStatus(db, groupId);
}
export async function recheckTextProvider(
  db: SupabaseClient,
  groupId: string,
  channel: Channel,
  fetchImpl: typeof fetch = fetch,
) {
  const config = await credential(db, groupId, channel === "primary" ? "openai" : "anthropic", "check");
  const check_status = await checkProviderKey(config.provider, config.key, fetchImpl);
  const { error } = await db.from("workspace_secrets").update({ checked_at: new Date().toISOString(), check_status })
    .eq("group_id", groupId).eq("kind", config.provider);
  if (error) throw new TextProviderError("storage_unavailable", 503);
  return await textProviderStatus(db, groupId);
}

import type { SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2";
import type { TelegramCall } from "./telegram-outbox.ts";
import { budgetWords } from "./key-health.ts";

export function renderOwnerNotice(payload: Record<string, unknown>): Record<string, unknown> {
  const { health_dates: dates, ...wire } = payload;
  if (!dates) return payload;
  const values = dates as { language: string; since: string | null; next: string | null };
  const language = Object.hasOwn(budgetWords, values.language) ? values.language : "en";
  const format = new Intl.DateTimeFormat(language, { dateStyle: "medium", timeStyle: "short", timeZone: "UTC" });
  const date = (value: string | null) => value ? format.format(new Date(value)) : "—";
  return {
    ...wire,
    text: String(wire.text).replace("{since}", date(values.since)).replace("{next}", date(values.next)),
  };
}

/** Existing outbox transport; one bounded urgent owner delivery, private binding rechecked by SQL.
 * At-most-once attempt: interruption/timeout remains archived as an unknown delivery outcome.
 */
export async function deliverConnectionNotice(
  db: SupabaseClient,
  send: TelegramCall,
  now = Date.now,
): Promise<boolean> {
  const { data, error } = await db.rpc("claim_connection_notice");
  if (error) throw new Error("owner notice claim unavailable");
  if (!data) return false;
  let patch: Record<string, unknown>;
  try {
    await send("sendMessage", renderOwnerNotice(data.payload));
    patch = { sent_at: new Date(now()).toISOString() };
  } catch {
    patch = { archived_at: new Date(now()).toISOString(), last_error: "delivery outcome unknown" };
  }
  const { error: saveError } = await db.from("telegram_outbox").update(patch).eq("id", data.id);
  if (saveError) throw new Error("owner notice delivery persistence unavailable");
  return true;
}

export const OWNER_DELIVERY_BATCH = 4;
export const OWNER_DELIVERY_START_BUDGET_MS = 20_000;
/** Minute transport lane: <=4 claims, no new send starts after20s; one final10s send may finish.
 * Claims are shared with the inline sender. No providers, inventory scans or incident generation.
 */
export async function drainConnectionNotices(db: SupabaseClient, send: TelegramCall, now = Date.now): Promise<number> {
  const deadline = now() + OWNER_DELIVERY_START_BUDGET_MS;
  let attempted = 0;
  while (attempted < OWNER_DELIVERY_BATCH && now() < deadline) {
    if (!await deliverConnectionNotice(db, send, now)) break;
    attempted++;
  }
  return attempted;
}

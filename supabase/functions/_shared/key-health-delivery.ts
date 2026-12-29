import type { SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2";
import type { TelegramCall } from "./telegram-outbox.ts";

/** Existing outbox transport; one bounded urgent owner delivery, private binding rechecked by SQL.
 * At-most-once attempt: interruption/timeout remains archived as an unknown delivery outcome.
 */
export async function deliverConnectionNotice(db: SupabaseClient, send: TelegramCall): Promise<void> {
  const { data, error } = await db.rpc("claim_connection_notice");
  if (error) throw new Error("owner notice claim unavailable");
  if (!data) return;
  let patch: Record<string, unknown>;
  try {
    await send("sendMessage", data.payload);
    patch = { sent_at: new Date().toISOString() };
  } catch {
    patch = { archived_at: new Date().toISOString(), last_error: "delivery outcome unknown" };
  }
  const { error: saveError } = await db.from("telegram_outbox").update(patch).eq("id", data.id);
  if (saveError) throw new Error("owner notice delivery persistence unavailable");
}

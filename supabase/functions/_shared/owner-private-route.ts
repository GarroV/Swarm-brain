import type { SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2";
import { SUPERADMIN_TELEGRAM_ID } from "./users/admin-scope.ts";

export type OwnerInbound = {
  text?: string;
  chat: { id: number; type?: string };
  from?: { id?: number };
};
export function ownerRouteConfirmed(message: OwnerInbound, source: string, userId: number, allowed: boolean): boolean {
  return source === "telegram" && allowed && userId === SUPERADMIN_TELEGRAM_ID &&
    message.from?.id === SUPERADMIN_TELEGRAM_ID && message.chat.type === "private" &&
    message.chat.id === SUPERADMIN_TELEGRAM_ID;
}
/** Called only after the existing webhook verification and current whitelist lookup.
 * A dedicated /start parameter records a fresh current-bot inbound route without sending a reply.
 * Old outbox rows without bot provenance are deliberately insufficient.
 */
export async function confirmOwnerRoute(
  db: SupabaseClient,
  message: OwnerInbound,
  source: string,
  userId: number,
  groupId: string,
): Promise<boolean> {
  if (!/^\/start(?:@\w+)?\s+owner_health\s*$/.test(message.text ?? "")) return false;
  if (!groupId || !ownerRouteConfirmed(message, source, userId, true)) return true;
  const { data: before, error: readError } = await db.from("allowed_users")
    .select("telegram_chat_id,group_id,telegram_private_confirmed_at").eq("telegram_id", SUPERADMIN_TELEGRAM_ID)
    .maybeSingle();
  if (
    readError || !before || before.group_id !== groupId ||
    before.telegram_chat_id != null && before.telegram_chat_id !== SUPERADMIN_TELEGRAM_ID
  ) {
    throw new Error("owner private route confirmation failed");
  }
  let update = db.from("allowed_users").update({
    telegram_chat_id: message.chat.id,
    telegram_private_confirmed_at: before.telegram_private_confirmed_at ?? new Date().toISOString(),
  })
    .eq("telegram_id", SUPERADMIN_TELEGRAM_ID).eq("group_id", groupId);
  update = before.telegram_chat_id == null
    ? update.is("telegram_chat_id", null)
    : update.eq("telegram_chat_id", before.telegram_chat_id);
  const { data, error } = await update.select("telegram_id");
  if (error || !data?.length) throw new Error("owner private route confirmation failed");
  return true;
}

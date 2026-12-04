import type { SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2";
import { json } from "./http.ts";

export async function handleScribaNotifications(
  db: SupabaseClient,
  req: Request,
  path: string,
  ctx: { telegramId: number; isDemo: boolean; origin: string },
): Promise<Response | null> {
  if (path !== "/scriba/notifications") return null;
  const reply = (body: unknown, status = 200) => json(body, status, ctx.origin);
  if (ctx.isDemo) return reply({ error: "Not available in demo", error_ru: "Недоступно в демо" }, 403);
  if (req.method !== "GET" && req.method !== "PUT") return reply({ error: "Method not allowed" }, 405);
  let enabled: boolean | undefined;
  if (req.method === "PUT") {
    const body = await req.json().catch(() => null);
    if (typeof body?.enabled !== "boolean" || Object.keys(body).some((k) => k !== "enabled")) {
      return reply({ error: "Send { enabled: true | false }", error_ru: "Нужно { enabled: true | false }" }, 400);
    }
    enabled = body.enabled;
  }
  try {
    const query = db.from("allowed_users");
    const { data, error } = enabled === undefined
      ? await query.select("scriba_notifications").eq("telegram_id", ctx.telegramId).maybeSingle()
      : await query.update({ scriba_notifications: enabled }).eq("telegram_id", ctx.telegramId)
        .select("scriba_notifications").maybeSingle();
    if (error) throw new Error(error.message);
    if (!data) return reply({ error: "User not found", error_ru: "Пользователь не найден" }, 404);
    return reply({ enabled: data.scriba_notifications !== false });
  } catch (e) {
    console.error(`[scriba/notifications] ${e instanceof Error ? e.message : String(e)}`);
    return reply({
      error: "Could not load or save the setting",
      error_ru: "Не удалось загрузить или сохранить настройку",
    }, 503);
  }
}

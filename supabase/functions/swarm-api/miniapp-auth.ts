import type { SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2";
import { isSessionRevoked, SESSION_TTL_SEC, signJWT, verifyJWT } from "../_shared/jwt.ts";
import { MINIAPP_AUTH_MAX_AGE, verifyMiniAppData } from "../_shared/telegram-init-data.ts";
import { apiErr, json } from "./http.ts";

export async function handleMiniAppAuth(
  req: Request,
  deps: { supabase: SupabaseClient; botToken?: string; sessionSecret?: string },
): Promise<Response> {
  const origin = req.headers.get("Origin") ?? "";
  const headers = { "Cache-Control": "no-store" };
  if (req.method !== "POST") return apiErr(405, "Method not allowed", origin);
  if (!deps.botToken || !deps.sessionSecret) {
    return apiErr(503, "Sign-in unavailable", origin);
  }
  if (Number(req.headers.get("Content-Length")) > 20000) {
    return apiErr(413, "Request too large", origin);
  }
  const body = await req.json().catch(() => null);
  const identity = typeof body?.init_data === "string"
    ? await verifyMiniAppData(
      body.init_data,
      deps.botToken,
      Math.floor(Date.now() / 1000),
      true,
    )
    : null;
  if (!identity) {
    return apiErr(401, "Invalid or expired Telegram launch", origin);
  }
  const { data: user, error } = await deps.supabase.from("allowed_users")
    .select("group_id, email, sessions_revoked_at").eq(
      "telegram_id",
      identity.telegramId,
    ).maybeSingle();
  if (error) return apiErr(503, "Sign-in unavailable", origin);
  // Only a previously linked, invited work account. No user creation or identity from names/email in initData.
  if (!user?.group_id || !/^[^@\s]+@dodobrands\.io$/i.test(user.email ?? "")) {
    return apiErr(403, "Linked work account required", origin);
  }
  if (
    user.sessions_revoked_at &&
    identity.authTime * 1000 <= Date.parse(user.sessions_revoked_at)
  ) {
    return apiErr(401, "Reopen the Mini App to sign in", origin);
  }
  const token = (req.headers.get("Authorization") ?? "").replace(
    /^Bearer /,
    "",
  );
  const current = token ? await verifyJWT(token, deps.sessionSecret) : null;
  const now = Math.floor(Date.now() / 1000);
  // A same-account session survives the device-key reload; another account never inherits sf.
  if (
    current?.telegram_id === identity.telegramId &&
    !isSessionRevoked(current, user.sessions_revoked_at)
  ) {
    const response = json(
      {
        jwt: token,
        max_age: current.exp - now,
        telegram_id: identity.telegramId,
      },
      200,
      origin,
    );
    response.headers.set("Cache-Control", "no-store");
    return response;
  }
  if (now - identity.authTime > MINIAPP_AUTH_MAX_AGE) {
    return apiErr(401, "Reopen the Mini App to sign in", origin);
  }
  const jwt = await signJWT({
    telegram_id: identity.telegramId,
    auth_time: identity.authTime,
  }, deps.sessionSecret);
  // No sf claim: the existing device-key gate remains mandatory.
  const response = json(
    { jwt, max_age: SESSION_TTL_SEC, telegram_id: identity.telegramId },
    200,
    origin,
  );
  for (const [key, value] of Object.entries(headers)) {
    response.headers.set(key, value);
  }
  return response;
}

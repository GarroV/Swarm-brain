import { callPasskey, isSameOrigin, jsonResponse, type PasskeyEnv, requireSession, stepPassedResponse } from "../../_lib/passkey-call";

/** Browser approval never transfers cookies: it unlocks only the requesting Telegram session. */
export async function onRequestPost({ request, env }: { request: Request; env: PasskeyEnv }): Promise<Response> {
  if (!isSameOrigin(request)) return jsonResponse({ error: "forbidden" }, 403);
  const session = await requireSession(request, env);
  if (session instanceof Response) return session;
  const body = await request.json().catch(() => null) as { action?: unknown; id?: unknown } | null;
  if (!body || typeof body.action !== "string" || !["start", "status", "approve"].includes(body.action)) return jsonResponse({ error: "bad request" }, 400);
  if (body.action === "approve") {
    // Only a live browser session that already passed the actual device-key ceremony can approve.
    if (session.miniApp || !session.claims.secondStep) return jsonResponse({ error: "second_step_required" }, 403);
  } else if (!session.miniApp) return jsonResponse({ error: "forbidden" }, 403);
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(session.token));
  const sessionHash = [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
  const result = await callPasskey(env, {
    op: `miniapp_${body.action}`, telegram_id: session.claims.telegram_id,
    id: body.id, session_hash: sessionHash,
  });
  if (body.action === "status" && result.status === 200 && result.body.state === "approved") {
    return stepPassedResponse(session, env, { state: "approved" });
  }
  return jsonResponse(result.body, result.status);
}

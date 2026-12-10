import { assert, assertEquals } from "@std/assert";
import { onRequestPost } from "../../functions/api/auth/miniapp-approval.ts";
import { signJWT, verifyJWT } from "../../functions/_lib/jwt.ts";

const secret = "approval-test-secret";
const origin = "https://swarm-team.app";
const id = "11111111-1111-4111-8111-111111111111";
const env = { WEB_JWT_SECRET: secret, SWARM_API_URL: "https://api.example/functions/v1/swarm-api" };

Deno.test("approval: Telegram session → browser confirmation → same Telegram session with second step", async () => {
  const original = fetch;
  let approved = false, consumed = false;
  let boundHash: unknown;
  const authTime = Math.floor(Date.now() / 1000) - 60;
  const mini = await signJWT({ telegram_id: 42, auth_time: authTime }, secret);
  const browser = await signJWT({ telegram_id: 42, auth_time: authTime + 10, second_step: true }, secret);
  const call = (action: unknown, cookie: string, extra: object = {}, from = origin) =>
    onRequestPost({
      request: new Request(`${origin}/api/auth/miniapp-approval`, {
        method: "POST",
        headers: { Origin: from, Cookie: cookie },
        body: JSON.stringify({ action, id, ...extra }),
      }),
      env,
    });
  let revoked = false;
  globalThis.fetch = (async (input, init) => {
    if (String(input).endsWith("/me")) {
      return new Response(JSON.stringify({ second_step: { applies: true } }), { status: revoked ? 401 : 200 });
    }
    const b = JSON.parse(String(init?.body));
    // Caller identity and binding are derived by Pages from the cookie, never JSON from the client.
    assertEquals(b.telegram_id, 42);
    if (b.op === "miniapp_start") {
      boundHash = b.session_hash;
      return Response.json({ id });
    }
    if (b.op === "miniapp_approve") {
      approved = true;
      return Response.json({ ok: true });
    }
    assertEquals(b.session_hash, boundHash);
    const state = approved && !consumed ? "approved" : consumed ? "expired" : "pending";
    consumed ||= approved;
    return Response.json({ state }, { status: state === "expired" ? 410 : 200 });
  }) as typeof fetch;
  try {
    assertEquals((await call("start", `roj_session=${browser}`)).status, 403);
    assertEquals((await call("approve", `roj_miniapp_session=${mini}`)).status, 403);
    assertEquals((await call(["approve"], `roj_miniapp_session=${mini}`)).status, 400);
    assertEquals((await call("start", `roj_miniapp_session=${mini}`, {}, "https://foreign.example")).status, 403);
    const unverified = await signJWT({ telegram_id: 42, auth_time: authTime }, secret);
    assertEquals((await call("approve", `roj_session=${unverified}`)).status, 403);
    assertEquals(
      (await call("start", `roj_miniapp_session=${mini}`, { telegram_id: 99, session_hash: "attacker" })).status,
      200,
    );
    assertEquals(typeof boundHash, "string");
    assert(boundHash !== mini);
    const pending = await call("status", `roj_miniapp_session=${mini}`);
    assertEquals(pending.headers.get("Set-Cookie"), null);
    assertEquals(await pending.json(), { state: "pending" });
    assertEquals((await call("approve", `roj_session=${browser}`)).status, 200);
    const result = await call("status", `roj_miniapp_session=${mini}`);
    assertEquals(result.status, 200);
    const cookie = result.headers.get("Set-Cookie")!;
    assert(cookie.includes("Partitioned"));
    assert(!cookie.startsWith("roj_session="));
    const claims = await verifyJWT(/roj_miniapp_session=([^;]+)/.exec(cookie)![1], secret);
    assertEquals([claims?.telegram_id, claims?.authTime, claims?.secondStep], [42, authTime, true]);
    const replay = await call("status", `roj_miniapp_session=${mini}`);
    assertEquals([replay.status, replay.headers.get("Set-Cookie")], [410, null]);
    revoked = true;
    assertEquals((await call("approve", `roj_session=${browser}`)).status, 401);
    assertEquals((await call("status", `roj_miniapp_session=${mini}`)).status, 401);
  } finally {
    globalThis.fetch = original;
  }
});

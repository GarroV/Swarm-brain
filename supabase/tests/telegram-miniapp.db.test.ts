import { assert, assertEquals } from "@std/assert";
import { createClient } from "@supabase/supabase-js";
import { createHmac } from "node:crypto";
import { signJWT, verifyJWT } from "../functions/_shared/jwt.ts";
import { handleMiniAppAuth } from "../functions/swarm-api/miniapp-auth.ts";
import { onRequestPost } from "../../miniapp/functions/api/auth/miniapp.ts";
import {
  requireSession,
  stepPassedResponse,
} from "../../miniapp/functions/_lib/passkey-call.ts";
import { readSessionCookie } from "../../miniapp/functions/_lib/session-cookie.ts";
import { onRequestPost as logout } from "../../miniapp/functions/api/auth/logout.ts";
import { onRequest as proxy } from "../../miniapp/functions/api/[[path]].ts";

const botToken = "test-bot-token";
const secret = "test-session-secret";
const now = () => Math.floor(Date.now() / 1000);
const launch = (id: number, time = now()) => {
  const p = new URLSearchParams({
    auth_date: String(time),
    user: JSON.stringify({ id, first_name: "Test" }),
  });
  const key = createHmac("sha256", "WebAppData").update(botToken).digest();
  const check = [...p].sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) =>
    `${k}=${v}`
  ).join("\n");
  p.set("hash", createHmac("sha256", key).update(check).digest("hex"));
  return p.toString();
};

Deno.test("Mini App sign-in: existing work identity, key reload, account switch, rejection and cookie boundary", async () => {
  for (const env of ["SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY"]) {
    if (!Deno.env.get(env)) {
      throw new Error(`Missing ${env}: use scripts/with-local-db`);
    }
  }
  const sb = createClient(
    Deno.env.get("SUPABASE_URL")!,
    Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
  );
  const ws = `qa-miniapp-${crypto.randomUUID()}`;
  const a = 4_000_000_000 + crypto.getRandomValues(new Uint32Array(1))[0];
  const b = a + 1;
  const deps = { supabase: sb, botToken, sessionSecret: secret };
  const req = (raw: string, token?: string) =>
    new Request("https://api.test/auth/miniapp", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify({ init_data: raw }),
    });
  const must = (r: { error: { message: string } | null }) => {
    if (r.error) throw new Error(r.error.message);
  };
  const originalFetch = globalThis.fetch;
  try {
    must(await sb.from("workspaces").insert({ id: ws, name: ws }));
    must(
      await sb.from("allowed_users").insert([a, b].map((id) => ({
        telegram_id: id,
        group_id: ws,
        added_by: a,
        email: `${id}@dodobrands.io`,
      }))),
    );
    const fresh = launch(a);
    const opened = await handleMiniAppAuth(req(fresh), deps);
    assertEquals(opened.status, 200);
    const first = await opened.json();
    const claims = await verifyJWT(first.jwt, secret);
    assert(claims);
    assertEquals(claims.telegram_id, a);
    assertEquals(claims.secondStep, false);
    assertEquals(opened.headers.get("Cache-Control"), "no-store");
    assertEquals(
      (await handleMiniAppAuth(req(fresh.replace("Test", "Forged")), deps))
        .status,
      401,
    );
    assertEquals(
      (await handleMiniAppAuth(req(launch(a, now() - 600)), deps)).status,
      401,
    );
    assertEquals(
      (await handleMiniAppAuth(req(launch(a, now() + 120)), deps)).status,
      401,
    );
    assertEquals(
      (await handleMiniAppAuth(req(fresh + "&auth_date=1"), deps)).status,
      401,
    );
    assertEquals(
      (await handleMiniAppAuth(req(launch(b + 1)), deps)).status,
      403,
    );
    must(
      await sb.from("allowed_users").update({ email: null }).eq(
        "telegram_id",
        b,
      ),
    );
    assertEquals((await handleMiniAppAuth(req(launch(b)), deps)).status, 403);
    must(
      await sb.from("allowed_users").update({ email: `${b}@dodobrands.io` }).eq(
        "telegram_id",
        b,
      ),
    );

    const passed = await signJWT({
      telegram_id: a,
      auth_time: now() - 700,
      second_step: true,
    }, secret);
    const reloaded = await handleMiniAppAuth(
      req(launch(a, now() - 600), passed),
      deps,
    );
    assertEquals(reloaded.status, 200);
    assertEquals((await reloaded.json()).jwt, passed);
    const switched = await handleMiniAppAuth(req(launch(b), passed), deps);
    const switchedClaims = await verifyJWT((await switched.json()).jwt, secret);
    assertEquals(switchedClaims?.telegram_id, b);
    assertEquals(switchedClaims?.secondStep, false);
    must(
      await sb.from("allowed_users").update({
        sessions_revoked_at: new Date().toISOString(),
      }).eq("telegram_id", a),
    );
    assertEquals(
      (await handleMiniAppAuth(req(fresh, passed), deps)).status,
      401,
    );
    must(
      await sb.from("allowed_users").update({ sessions_revoked_at: null }).eq(
        "telegram_id",
        a,
      ),
    );

    // Pages exchanges signed launch data, but never sends the session token to browser JS.
    globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
      const u = String(input);
      if (u === "https://api.test/auth/miniapp") {
        return handleMiniAppAuth(new Request(u, init), deps);
      }
      if (u === "https://api.test/me") {
        return Promise.resolve(
          Response.json({ second_step: { applies: true } }),
        );
      }
      if (u === "https://api.test/auth/revoke-sessions") {
        return Promise.resolve(new Response(null, { status: 204 }));
      }
      if (u === "https://api.test/ok") {
        return Promise.resolve(Response.json({ ok: true }));
      }
      return originalFetch(input, init);
    }) as typeof fetch;
    const env = { SWARM_API_URL: "https://api.test", WEB_JWT_SECRET: secret };
    const webReq = (origin: string, cookie = "") =>
      new Request("https://swarm-team.app/api/auth/miniapp", {
        method: "POST",
        headers: {
          Origin: origin,
          Cookie: cookie,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ init_data: fresh }),
      });
    assertEquals(
      (await onRequestPost({ request: webReq("https://evil.test"), env }))
        .status,
      403,
    );
    const exchanged = await onRequestPost({
      request: webReq("https://swarm-team.app"),
      env,
    });
    assertEquals(exchanged.status, 200);
    assertEquals(await exchanged.json(), { ok: true });
    const cookie = exchanged.headers.get("Set-Cookie")!;
    assert(cookie.includes("roj_miniapp_session="));
    assert(
      cookie.includes("HttpOnly") && cookie.includes("Secure") &&
        cookie.includes("Partitioned"),
    );
    const session = await requireSession(
      new Request("https://swarm-team.app", { headers: { Cookie: cookie } }),
      env,
    );
    assert(!(session instanceof Response));
    assertEquals(session.miniApp, true);
    const second = await stepPassedResponse(session, env, { ok: true });
    const secondCookie = second.headers.get("Set-Cookie")!;
    assert(
      secondCookie.includes("roj_miniapp_session=") &&
        secondCookie.includes("Partitioned"),
    );
    const reused = await onRequestPost({
      request: webReq("https://swarm-team.app", secondCookie),
      env,
    });
    const reusedToken =
      readSessionCookie(reused.headers.get("Set-Cookie")).token;
    assert(reusedToken);
    assertEquals((await verifyJWT(reusedToken, secret))?.secondStep, true);
    const aged = await signJWT(
      { telegram_id: a, auth_time: now() - 3 * 86400, second_step: true },
      secret,
      28 * 86400,
    );
    const renewed = await proxy({
      request: new Request("https://swarm-team.app/api/ok", {
        headers: { Cookie: `roj_miniapp_session=${aged}` },
      }),
      env,
    });
    assert(renewed.headers.get("Set-Cookie")?.includes("Partitioned"));
    const renewedToken =
      readSessionCookie(renewed.headers.get("Set-Cookie")).token;
    assert(renewedToken);
    assertEquals((await verifyJWT(renewedToken, secret))?.secondStep, true);
    const signedOut = await logout({
      request: new Request("https://swarm-team.app/api/auth/logout", {
        method: "POST",
        headers: {
          Origin: "https://swarm-team.app",
          Cookie:
            `roj_miniapp_session=${reusedToken}; roj_session=another-browser-account`,
        },
      }),
      env,
    });
    const removed = signedOut.headers.get("Set-Cookie")!;
    assert(removed.includes("roj_miniapp_session="));
    assert(!removed.includes("roj_session="));
  } finally {
    globalThis.fetch = originalFetch;
    must(await sb.from("allowed_users").delete().in("telegram_id", [a, b]));
    must(await sb.from("workspaces").delete().eq("id", ws));
  }
});

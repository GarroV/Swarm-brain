import { swarmApiUrl } from "../../_lib/api-url";
import { readSessionCookie, sessionCookie } from "../../_lib/session-cookie";
import { isProdHost } from "../../../src/lib/prodHosts";

type Ctx = { request: Request; env: { SWARM_API_URL?: string } };

export async function onRequestPost({ request, env }: Ctx): Promise<Response> {
  if (
    request.headers.get("Origin") !== new URL(request.url).origin ||
    request.headers.get("Sec-Fetch-Site") === "cross-site"
  ) return new Response(null, { status: 403 });
  const body = await request.json().catch(() => null);
  if (typeof body?.init_data !== "string" || body.init_data.length > 16384) {
    return Response.json({ error: "Invalid Telegram launch" }, { status: 400 });
  }
  let stage = "request";
  let upstreamStatus: number | undefined;
  let upstreamType: string | null = null;
  try {
    const existing = readSessionCookie(request.headers.get("Cookie"));
    const upstream = await fetch(`${swarmApiUrl(env)}/auth/miniapp`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(existing.miniApp && existing.token
          ? { Authorization: `Bearer ${existing.token}` }
          : {}),
      },
      body: JSON.stringify({ init_data: body.init_data }),
      redirect: "manual",
      signal: AbortSignal.timeout(10000),
    });
    if (upstream.status >= 300 && upstream.status < 400) {
      return Response.json({ error: "Unexpected sign-in redirect" }, {
        status: 502,
      });
    }
    upstreamStatus = upstream.status;
    upstreamType = upstream.headers.get("Content-Type");
    stage = "response";
    const data = await upstream.json() as {
      jwt?: string;
      max_age?: number;
      telegram_id?: number;
      error?: string;
    };
    if (!upstream.ok) {
      return Response.json({ error: data.error ?? "Sign-in failed" }, {
        status: upstream.status,
        headers: { "Cache-Control": "no-store" },
      });
    }
    if (
      typeof data.jwt !== "string" || !Number.isInteger(data.max_age) ||
      !data.max_age || data.max_age < 1 ||
      data.max_age > 30 * 86400
    ) throw new Error("Invalid session response");
    // Branch previews retain the existing owner-only access boundary.
    if (
      !isProdHost(new URL(request.url).hostname) &&
      data.telegram_id !== 744230399
    ) {
      return Response.json(
        { error: "This preview is open to its owner only" },
        { status: 403 },
      );
    }
    return Response.json({ ok: true }, {
      headers: {
        "Cache-Control": "no-store",
        "Set-Cookie": sessionCookie(data.jwt, data.max_age, true),
      },
    });
  } catch (error) {
    // Never log launch proofs, cookies, tokens, or upstream response bodies.
    console.error("miniapp_auth_unavailable", {
      stage,
      upstreamStatus,
      upstreamType,
      error: error instanceof Error ? error.name : "UnknownError",
    });
    return Response.json({ error: "Sign-in unavailable" }, {
      status: 503,
      headers: { "Cache-Control": "no-store" },
    });
  }
}

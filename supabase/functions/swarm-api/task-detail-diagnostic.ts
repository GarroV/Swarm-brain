import { routePathOf } from "./http.ts";

/** Bounded, content-free outcome in the existing runtime log. */
export async function taskDetailDiagnostic(req: Request, run: () => Promise<Response>): Promise<Response> {
  if (req.method !== "GET" || !/^\/tasks\/[^/]+$/.test(routePathOf(new URL(req.url).pathname))) return run();
  const incoming = req.headers.get("X-Swarm-Request-Id") ?? "";
  const requestId = /^[0-9a-f-]{36}$/.test(incoming) ? incoming : crypto.randomUUID();
  const response = await run();
  const out = new Response(response.body, response);
  out.headers.set("X-Swarm-Request-Id", requestId);
  {
    console.warn("task-detail", {
      requestId,
      stage: "api",
      status: response.status,
      outcome: response.ok
        ? "loaded"
        : response.status === 401
        ? "session_rejected"
        : response.status === 403
        ? "access_rejected"
        : response.status === 404
        ? "not_visible_or_missing"
        : "server_failure",
    });
  }
  return out;
}

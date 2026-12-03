import { assertEquals } from "@std/assert";
import { onRequestPost } from "../../functions/api/auth/miniapp.ts";

Deno.test("Mini App proxy uses portable manual redirects and keeps previews owner-only", async () => {
  const original = globalThis.fetch;
  let response: Response;
  let redirect: RequestRedirect | undefined;
  globalThis.fetch = ((_input: RequestInfo | URL, init?: RequestInit) => {
    redirect = init?.redirect;
    return Promise.resolve(response);
  }) as typeof fetch;
  const call = (host: string) =>
    onRequestPost({
      request: new Request(`https://${host}/api/auth/miniapp`, {
        method: "POST",
        headers: {
          Origin: `https://${host}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ init_data: "signed-launch" }),
      }),
      env: {},
    });
  const session = (telegram_id: number) =>
    Response.json({ jwt: "signed-session", max_age: 3600, telegram_id });
  try {
    response = new Response(null, {
      status: 302,
      headers: { Location: "https://foreign.invalid" },
    });
    assertEquals((await call("swarm-team.app")).status, 502);
    assertEquals(redirect, "manual");
    response = session(42);
    assertEquals((await call("swarm-team.app")).status, 200);
    response = session(42);
    const denied = await call("preview.swarm-brain.pages.dev");
    assertEquals(denied.status, 403);
    assertEquals(denied.headers.get("Set-Cookie"), null);
    response = session(744230399);
    assertEquals((await call("preview.swarm-brain.pages.dev")).status, 200);
  } finally {
    globalThis.fetch = original;
  }
});

/// <reference lib="dom" />
import { assertEquals, assertRejects } from "@std/assert";
import { signJWT } from "../../supabase/functions/_shared/jwt.ts";
import { onRequest } from "../../miniapp/functions/api/[[path]].ts";
Deno.test("task detail: real proxy, session, membership, DTO and edit hydration", async () => {
  const originalFetch = globalThis.fetch;
  const originalServe = Deno.serve;
  const originalWarn = console.warn;
  const logs: unknown[] = [];
  console.warn = (...values: unknown[]) => {
    logs.push(values);
  };
  const envNames = [
    "SUPABASE_URL",
    "SUPABASE_SERVICE_ROLE_KEY",
    "WEB_JWT_SECRET",
  ];
  const previousEnv = envNames.map((name) => Deno.env.get(name));
  try {
    Deno.env.set("SUPABASE_URL", "https://db.test");
    Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "synthetic");
    Deno.env.set("WEB_JWT_SECRET", "synthetic-only-secret");
    let handler!: (r: Request) => Promise<Response>;
    // Capture the real runtime entry point; no listening socket or local stand.
    Deno.serve = ((h: typeof handler) => {
      handler = h;
      return {};
    }) as typeof Deno.serve;
    await import("../../supabase/functions/swarm-api/index.ts");
    const id = "10000000-0000-4000-8000-000000000001";
    let group: string | null = "cee";
    let present = true;
    let transportFailure = false;
    let patchCount = 0;
    const description = "Synthetic description".padEnd(116, ".");
    globalThis.fetch = async (input, init) => {
      const u = new URL(
        typeof input === "string"
          ? input
          : input instanceof URL
          ? input
          : input.url,
        "https://web.test",
      );
      if (init?.method === "PATCH") patchCount++;
      if (u.hostname === "web.test") {
        const headers = new Headers(init?.headers);
        headers.set("Cookie", `roj_session=${token}`);
        const response = await onRequest({
          request: new Request(u, { ...init, headers }),
          env: {
            SWARM_API_URL: "https://backend.test/functions/v1/swarm-api",
            WEB_JWT_SECRET: "synthetic-only-secret",
          },
        });
        assertEquals(
          response.headers.get("X-Swarm-Request-Id"),
          headers.get("X-Swarm-Request-Id"),
        );
        return response;
      }
      if (u.hostname === "backend.test") {
        if (transportFailure) {
          throw new TypeError("synthetic transport failure");
        }
        return await handler(new Request(u, init));
      }
      const table = u.pathname.split("/").pop();
      if (table === "user_profiles") {
        return Response.json([{
          telegram_id: 900123,
          first_name: "Synthetic",
          last_name: "Member",
        }]);
      }
      if (
        table === "allowed_users" &&
        u.searchParams.get("telegram_id")?.startsWith("in.")
      ) {
        return Response.json([{ telegram_id: 900123 }]);
      }
      if (table === "allowed_users") {
        return Response.json({
          group_id: group,
          is_admin: true,
          sessions_revoked_at: null,
        });
      }
      if (table === "tasks") {
        return Response.json(
          present
            ? {
              id,
              group_id: "cee",
              project_id: null,
              description,
              assignee_telegram_ids: [900123],
              archived_at: null,
            }
            : null,
        );
      }
      if (table === "master_admins") return Response.json(null);
      if (table === "access_events") return new Response(null, { status: 201 });
      if (table === "app_settings") return Response.json(null);
      console.log("UNHANDLED", table, u.searchParams.get("select"));
      return Response.json(null);
    };
    const token = await signJWT(
      { telegram_id: 900123, second_step: true },
      "synthetic-only-secret",
    );
    const call = (cookie = token) => {
      return onRequest({
        request: new Request(`https://web.test/api/tasks/${id}`, {
          headers: { Cookie: `roj_session=${cookie}` },
        }),
        env: {
          SWARM_API_URL: "https://backend.test/functions/v1/swarm-api",
          WEB_JWT_SECRET: "synthetic-only-secret",
        },
      });
    };
    let r = await call();
    console.log("full detail", r.status);
    assertEquals(r.status, 200);
    assertEquals((await r.json()).description, description);
    r = await call("invalid");
    assertEquals(r.status, 401);
    group = null;
    r = await call();
    assertEquals(r.status, 403);
    group = "other";
    r = await call();
    assertEquals(r.status, 404);
    group = "cee";
    present = false;
    r = await call();
    assertEquals(r.status, 404);
    const { loadTaskDetail, isFullTask, TaskHydrationError } = await import(
      "../../miniapp/src/lib/taskHydration.ts"
    );
    group = "cee";
    present = true;
    let reads = 0;
    const { fetchTask } = await import("../../miniapp/src/lib/api.ts");
    const read = (
      taskId: string,
      options: { requestId: string; signal: AbortSignal },
    ) => {
      reads++;
      return fetchTask(taskId, options);
    };
    const signal = new AbortController().signal;
    const full = await loadTaskDetail(id, read, signal);
    assertEquals(full.description, description);
    assertEquals(isFullTask(full, id), true);
    assertEquals(isFullTask({ id }, id), false); // same guard gates modal fieldset, autosave and flush
    await assertRejects(
      () => loadTaskDetail(id, () => Promise.resolve({ id }), signal),
      TaskHydrationError,
    );
    assertEquals(isFullTask({ id: "wrong", description }, id), false);
    let attempts = 0;
    await loadTaskDetail(
      id,
      () =>
        ++attempts === 1
          ? Promise.reject(Object.assign(new Error(), { status: 503 }))
          : read(id, { requestId: crypto.randomUUID(), signal }),
      signal,
    );
    assertEquals(attempts, 2);
    attempts = 0;
    await assertRejects(() =>
      loadTaskDetail(id, () => {
        attempts++;
        return Promise.reject(Object.assign(new Error(), { status: 403 }));
      }, signal), TaskHydrationError);
    assertEquals(attempts, 1);
    assertEquals(reads, 2);
    transportFailure = true;
    r = await call();
    assertEquals(r.status, 502);
    assertEquals(patchCount, 0);
    const diagnostic = JSON.stringify(logs);
    assertEquals(diagnostic.includes(description), false);
    assertEquals(diagnostic.includes(token), false);
    assertEquals(diagnostic.includes(id), false);
    assertEquals(diagnostic.includes("900123"), false);
    assertEquals(diagnostic.includes("proxy_transport"), true);
  } finally {
    console.warn = originalWarn;
    globalThis.fetch = originalFetch;
    Deno.serve = originalServe;
    envNames.forEach((name, i) =>
      previousEnv[i] === undefined
        ? Deno.env.delete(name)
        : Deno.env.set(name, previousEnv[i]!)
    );
  }
});

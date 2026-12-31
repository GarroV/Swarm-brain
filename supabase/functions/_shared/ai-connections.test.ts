import { assertEquals, assertRejects } from "@std/assert";
import type { SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2";
import { type AiConnection, editConnection, eligibleConnections } from "./ai-connections.ts";
import { routeConnections } from "./ai-connection-router.ts";
import { ExternalFetchError } from "./external-fetch.ts";
import { makeFakeDb } from "./workspace-keys.fake.ts";
import { connectionCredential, connectionManifest, listConnections } from "./ai-connections.ts";

Deno.test("multikey: independent same-provider vault entries, masked list, replacement and deletion", async () => {
  const before = Deno.env.get("WORKSPACE_SECRETS_KEY");
  const activeBefore = Deno.env.get("WORKSPACE_SECRETS_KEY_ACTIVE"),
    v2Before = Deno.env.get("WORKSPACE_SECRETS_KEY_V2");
  Deno.env.set("WORKSPACE_SECRETS_KEY_ACTIVE", "1");
  Deno.env.set("WORKSPACE_SECRETS_KEY", btoa(String.fromCharCode(...new Uint8Array(32).fill(7))));
  try {
    const fake = makeFakeDb({ workspaces: [{ id: "synthetic" }] });
    const key = "synthetic-credential-000000001", second = "synthetic-credential-000000002";
    let calls = 0;
    const check = (() => {
      calls++;
      return Promise.resolve(Response.json({ data: [] }));
    }) as typeof fetch;
    const value = {
      provider: "openai",
      label: "OpenAI 1",
      model: "gpt-4o-mini",
      capabilities: ["text"],
      priority: 100,
      enabled: false,
      key,
    };
    await editConnection(fake.client, "synthetic", "PUT", value, check);
    await editConnection(fake.client, "synthetic", "PUT", { ...value, label: "OpenAI 2", key: second }, check);
    const rows = (await connectionManifest(fake.client, "synthetic"))!.sort((a, b) => a.label.localeCompare(b.label));
    assertEquals(rows.length, 2);
    assertEquals(calls, 2);
    assertEquals(await connectionCredential(fake.client, rows[0]), key);
    assertEquals(await connectionCredential(fake.client, rows[1]), second);
    Deno.env.set("WORKSPACE_SECRETS_KEY_V2", btoa(String.fromCharCode(...new Uint8Array(32).fill(8))));
    Deno.env.set("WORKSPACE_SECRETS_KEY_ACTIVE", "2");
    assertEquals(await connectionCredential(fake.client, rows[0]), key);
    assertEquals(fake.tables.workspace_ai_connections.find((c) => c.id === rows[0].id)?.key_version, 2);
    assertEquals(fake.tables.workspace_ai_connections.find((c) => c.id === rows[0].id)?.revision, rows[0].revision);
    const serialized = JSON.stringify(await listConnections(fake.client, "synthetic"));
    assertEquals(serialized.includes(key), false);
    assertEquals(serialized.includes("ciphertext"), false);
    assertEquals(JSON.stringify(fake.tables).includes(key), false);
    await editConnection(fake.client, "synthetic", "PUT", { id: rows[0].id, label: "Renamed", priority: 1 }, check);
    assertEquals(calls, 2);
    await editConnection(fake.client, "synthetic", "PUT", { id: rows[0].id, key: second }, check);
    assertEquals(calls, 3);
    assertEquals(
      await connectionCredential(
        fake.client,
        (await connectionManifest(fake.client, "synthetic"))!.find((c) => c.id === rows[0].id)!,
      ),
      second,
    );
    await editConnection(fake.client, "synthetic", "DELETE", { id: rows[0].id }, check);
    await editConnection(fake.client, "synthetic", "DELETE", { id: rows[1].id }, check);
    assertEquals(await connectionManifest(fake.client, "synthetic"), []);
  } finally {
    activeBefore === undefined
      ? Deno.env.delete("WORKSPACE_SECRETS_KEY_ACTIVE")
      : Deno.env.set("WORKSPACE_SECRETS_KEY_ACTIVE", activeBefore);
    v2Before === undefined
      ? Deno.env.delete("WORKSPACE_SECRETS_KEY_V2")
      : Deno.env.set("WORKSPACE_SECRETS_KEY_V2", v2Before);
    before === undefined ? Deno.env.delete("WORKSPACE_SECRETS_KEY") : Deno.env.set("WORKSPACE_SECRETS_KEY", before);
  }
});
const row = (id: string, provider: "openai" | "anthropic" = "openai", priority = 100): AiConnection => ({
  id,
  provider,
  priority,
  group_id: "synthetic",
  label: id,
  model: provider === "openai" ? "gpt-4o-mini" : "claude-haiku-5-5",
  capabilities: ["text", "tools", "vision"],
  enabled: true,
  source: "server",
  last4: null,
  checked_at: null,
  check_status: null,
  cooldown_until: null,
  revision: id,
});
function store(rows: AiConnection[]) {
  const writes: unknown[] = [];
  const db = {
    from(table: string) {
      const filters: Record<string, unknown> = {};
      let value: unknown;
      const q = {
        select() {
          return q;
        },
        eq(k: string, v: unknown) {
          filters[k] = v;
          return q;
        },
        order() {
          return q;
        },
        update(v: unknown) {
          value = v;
          return q;
        },
        upsert(v: unknown) {
          value = v;
          return q;
        },
        insert(v: unknown) {
          value = v;
          return q;
        },
        delete() {
          value = "delete";
          return q;
        },
        maybeSingle() {
          return Promise.resolve({
            data: table === "workspace_ai_policy"
              ? { group_id: "synthetic" }
              : rows.find((r) => r.id === filters.id && r.group_id === filters.group_id),
            error: null,
          });
        },
        then(resolve: (v: unknown) => unknown) {
          if (value) writes.push({ table, value, filters });
          return Promise.resolve(
            resolve({ data: rows.filter((r) => !filters.group_id || r.group_id === filters.group_id), error: null }),
          );
        },
      };
      return q;
    },
  } as unknown as SupabaseClient;
  return { db, writes };
}
const opts = { service: "openai", timeoutMs: 200, recordUsageFn: () => Promise.resolve() };
const request = {
  method: "POST",
  headers: { "OpenAI-Project": "synthetic-project" },
  body: JSON.stringify({ model: "gpt-4o-mini", messages: [{ role: "user", content: "synthetic" }] }),
};
const ok = () => Response.json({ choices: [{ message: { content: "synthetic" }, finish_reason: "stop" }] });
function setup() {
  const previous = new Map(
    ["OPENAI_API_KEY", "ANTHROPIC_API_KEY", "CONNECTION_HEALTH_ENABLED"].map((k) => [k, Deno.env.get(k)]),
  );
  Deno.env.set("OPENAI_API_KEY", "synthetic-openai");
  Deno.env.set("ANTHROPIC_API_KEY", "synthetic-anthropic");
  Deno.env.delete("CONNECTION_HEALTH_ENABLED");
  return () => {
    for (const [k, v] of previous) v === undefined ? Deno.env.delete(k) : Deno.env.set(k, v);
  };
}
Deno.test("multikey: capability, enabled and cooldown filter precedes deterministic priority", () => {
  const rows = [row("second", "openai", 20), row("first", "openai", 10), { ...row("off"), enabled: false }, {
    ...row("cool"),
    cooldown_until: new Date(5000).toISOString(),
  }];
  assertEquals(eligibleConnections(rows, ["text"], 1000).map((c) => c.id), ["first", "second"]);
  assertEquals(eligibleConnections(rows, ["embeddings"], 1000), []);
});
Deno.test("multikey: OpenAI1 → OpenAI2 → Anthropic; actual provider/connection usage, quota retained", async () => {
  const restore = setup();
  try {
    const rows = [row("one", "openai", 1), row("two", "openai", 2), row("three", "anthropic", 3)];
    const { db, writes } = store(rows);
    const seen: string[] = [];
    const response = await routeConnections(
      db,
      rows,
      "https://api.openai.com/v1/chat/completions",
      request,
      opts,
      (_url, _init, o) => {
        seen.push(o.usage?.connectionId ?? "");
        assertEquals(o.attempts, 1);
        if (o.service === "anthropic") assertEquals(new Headers(_init.headers).has("OpenAI-Project"), false);
        return Promise.resolve(
          seen.length < 3
            ? Response.json({ error: { code: "project_spend_limit_exceeded" } }, { status: 429 })
            : Response.json({
              id: "s",
              model: "claude-haiku-5-5",
              content: [{ type: "text", text: "synthetic" }],
              stop_reason: "end_turn",
              usage: { input_tokens: 1, output_tokens: 1 },
            }),
        );
      },
    );
    assertEquals(seen, ["one", "two", "three"]);
    assertEquals(response.status, 200);
    assertEquals(response.headers.get("x-swarm-ai-connection"), "three");
    assertEquals((writes[0] as { value: { check_status: string } }).value.check_status, "quota");
  } finally {
    restore();
  }
});
Deno.test("multikey: all fail, bounded attempts and safe response without upstream diagnostics", async () => {
  const restore = setup();
  try {
    const rows = Array.from({ length: 11 }, (_, i) => row(String(i), "openai", i));
    const { db } = store(rows);
    let calls = 0;
    const res = await routeConnections(db, rows, "https://api.openai.com/v1/chat/completions", request, opts, () => {
      calls++;
      return Promise.resolve(Response.json({ error: { message: "do-not-return" } }, { status: 503 }));
    });
    assertEquals(calls, 8);
    assertEquals(await res.json(), { error: { code: "provider", message: "provider" } });
  } finally {
    restore();
  }
});
Deno.test("multikey: deadline and caller abort prevent further attempts", async () => {
  const restore = setup();
  try {
    const rows = [row("one"), row("two")];
    const { db } = store(rows);
    let calls = 0;
    await routeConnections(
      db,
      rows,
      "https://api.openai.com/v1/chat/completions",
      request,
      { ...opts, timeoutMs: 50 },
      async () => {
        calls++;
        await new Promise((r) => setTimeout(r, 60));
        throw new ExternalFetchError("openai", "network", "synthetic");
      },
    );
    assertEquals(calls, 1);
    await assertRejects(
      () =>
        routeConnections(db, rows, "https://api.openai.com/v1/chat/completions", request, {
          ...opts,
          signal: AbortSignal.abort(new Error("cancelled")),
        }, () => Promise.resolve(ok())),
      Error,
      "cancelled",
    );
  } finally {
    restore();
  }
});
Deno.test("multikey: stream/tool result is returned once; no replay on later read failure", async () => {
  const restore = setup();
  try {
    const rows = [row("one"), row("two")];
    const { db } = store(rows);
    let calls = 0;
    const res = await routeConnections(db, rows, "https://api.openai.com/v1/chat/completions", request, opts, () => {
      calls++;
      return Promise.resolve(
        new Response(
          new ReadableStream({
            start(c) {
              c.error(new Error("partial"));
            },
          }),
          { headers: { "content-type": "text/event-stream" } },
        ),
      );
    });
    await assertRejects(() => res.text(), Error, "partial");
    assertEquals(calls, 1);
  } finally {
    restore();
  }
});
Deno.test("multikey: empty manifest never invokes server, auth failure falls through once", async () => {
  const restore = setup();
  try {
    const { db } = store([]);
    let calls = 0;
    const res = await routeConnections(db, [], "https://api.openai.com/v1/chat/completions", request, opts, () => {
      calls++;
      return Promise.resolve(ok());
    });
    assertEquals(calls, 0);
    assertEquals(res.status, 503);
    const rows = [row("one"), row("two")];
    const s = store(rows);
    const result = await routeConnections(
      s.db,
      rows,
      "https://api.openai.com/v1/chat/completions",
      request,
      opts,
      () => Promise.resolve(++calls === 1 ? new Response(null, { status: 401 }) : ok()),
    );
    assertEquals(calls, 2);
    assertEquals(result.status, 200);
  } finally {
    restore();
  }
});
Deno.test("multikey: tenant ID cannot replace/delete/check another tenant connection; malformed capabilities rejected", async () => {
  const rows = [row("one")];
  const { db, writes } = store(rows);
  for (const action of ["PUT", "DELETE", "check"]) {
    await assertRejects(() => editConnection(db, "foreign", action, { id: "one" }));
  }
  await assertRejects(() =>
    editConnection(db, "synthetic", "PUT", {
      provider: "anthropic",
      label: "wrong",
      model: "claude-haiku-5-5",
      capabilities: ["embeddings"],
    })
  );
  assertEquals(writes, []);
});
Deno.test("multikey: existing monthly pause skips key without invoking provider or touching jobs", async () => {
  const restore = setup();
  try {
    const rows = [{
      ...row("one"),
      capabilities: ["embeddings"] as AiConnection["capabilities"],
      model: "text-embedding-3-small",
    }];
    const { db, writes } = store(rows);
    let calls = 0;
    const res = await routeConnections(db, rows, "https://api.openai.com/v1/embeddings", {
      method: "POST",
      body: JSON.stringify({ model: "text-embedding-3-small", input: "synthetic" }),
    }, {
      ...opts,
      embeddingGateFn: () =>
        Promise.resolve({
          claim: () => Promise.resolve(false),
          note: () => Promise.reject(new Error("must not reset pause")),
        }),
    }, () => {
      calls++;
      return Promise.resolve(ok());
    });
    assertEquals(calls, 0);
    assertEquals(res.status, 503);
    assertEquals(writes, []);
  } finally {
    restore();
  }
});
Deno.test("multikey admin routes: non-admin and foreign scope cannot read or mutate", async () => {
  const { handleAdminRoutes } = await import("../swarm-api/admin.ts");
  const fake = makeFakeDb({
    workspaces: [{ id: "synthetic" }, { id: "foreign" }],
    workspace_ai_policy: [{ group_id: "synthetic" }],
    workspace_ai_connections: [],
  });
  for (const method of ["GET", "PUT", "DELETE", "POST"]) {
    const suffix = method === "POST" ? "/check" : "";
    for (const isAdmin of [false, true]) {
      const path = `/admin/workspaces/foreign/ai-connections${suffix}`;
      const req = new Request("https://synthetic.invalid" + path, {
        method,
        ...(method === "GET" ? {} : { body: JSON.stringify({ id: "not-owned" }) }),
      });
      const res = await handleAdminRoutes(
        fake.client,
        req,
        path,
        101,
        isAdmin,
        "",
        () => Promise.resolve(new Map()),
        "synthetic",
      );
      assertEquals(res?.status, isAdmin ? 404 : 403);
    }
  }
  assertEquals(fake.tables.workspace_ai_connections, []);
});

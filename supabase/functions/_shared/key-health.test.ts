import { assert, assertEquals, assertNotEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { classifyHealth, type Connection, connectionFor, healthNotice, healthWords } from "./key-health.ts";
import { connectionScope, saveConnectionHealth } from "./key-health-store.ts";
import { runConnectionHealthTick } from "./key-health-tick.ts";
import { externalFetch } from "./external-fetch.ts";
import { deliverConnectionNotice } from "./key-health-delivery.ts";
import type { SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2";

const c: Connection = { provider: "openai", source: "server", groupId: "synthetic-rs", capability: "text" };
function test(name: string, run: () => void | Promise<void>) {
  Deno.test(name, async () => {
    const names = [
      "CONNECTION_HEALTH_ENABLED",
      "OPENAI_API_KEY",
      "WORKSPACE_OWN_KEYS",
      "ANTHROPIC_RESERVE_ENABLED",
      "SUPABASE_URL",
      "SUPABASE_SERVICE_ROLE_KEY",
    ];
    const previous = names.map((name) => Deno.env.get(name));
    try {
      await run();
    } finally {
      names.forEach((name, i) => previous[i] === undefined ? Deno.env.delete(name) : Deno.env.set(name, previous[i]!));
    }
  });
}

test("health classification excludes raw diagnostics and preserves limited models evidence", () => {
  for (
    const [status, code, reason] of [
      [401, null, "auth"],
      [403, null, "auth"],
      [402, null, "quota"],
      [429, "project_spend_limit_exceeded", "quota"],
      [429, null, "rate_limit"],
      [503, null, "provider"],
      [0, null, "network"],
      [404, "model_not_found", "unsupported"],
    ] as const
  ) {
    assertEquals(classifyHealth(status, code), { reason, proof: "failure" });
  }
  assertEquals(classifyHealth(200), { reason: null, proof: "limited" });
  assertEquals(classifyHealth(400, "secret raw email@example.com").reason, null);
});
test("scope maps actual provider, source and capability without borrowing tenant identity", async () => {
  assertEquals(connectionFor("https://api.openai.com/v1/models", "workspace", "rs")?.capability, "auth");
  assertEquals(connectionFor("https://api.openai.com/v1/audio/transcriptions", "workspace", "rs")?.capability, "stt");
  assertEquals(connectionFor("https://api.anthropic.com/v1/messages", "server")?.provider, "anthropic");
  assertEquals(connectionFor("https://api.openai.com/v1/chat/completions", "workspace"), null);
  assertEquals(connectionFor("https://example.com/v1/messages", "server"), null);
  assertEquals(
    await connectionScope(c, "synthetic-key"),
    await connectionScope({ ...c, groupId: "hr" }, "synthetic-key"),
  );
  assertNotEquals(await connectionScope(c, "synthetic-key"), await connectionScope(c, "replacement"));
  assertNotEquals(
    await connectionScope(c, "synthetic-key"),
    await connectionScope({ ...c, capability: "auth" }, "synthetic-key"),
  );
  assertNotEquals(
    await connectionScope({ ...c, source: "workspace" }, "synthetic-key"),
    await connectionScope({ ...c, source: "workspace", groupId: "hr" }, "synthetic-key"),
  );
});
test("RU EN dictionaries have complete safe reasons and unknown locale falls back to English", () => {
  for (const w of Object.values(healthWords)) {
    for (const section of ["reasons", "capabilities", "reserves"] as const) {
      assertEquals(Object.keys(w[section]).sort(), Object.keys(healthWords.en[section]).sort());
    }
    assert(w.failure.includes("{scope}"));
    assert(w.recovered.includes("{scope}"));
    assertEquals(w.failure.match(/\{\w+\}/g)?.sort(), healthWords.en.failure.match(/\{\w+\}/g)?.sort());
    assertEquals(w.recovered.match(/\{\w+\}/g)?.sort(), healthWords.en.recovered.match(/\{\w+\}/g)?.sort());
  }
  assertEquals(
    healthNotice("unknown", c, { reason: "auth", proof: "failure" }),
    healthNotice("en", c, { reason: "auth", proof: "failure" }),
  );
  assert(healthNotice("ru", c, { reason: "auth", proof: "failure" }, "succeeded").includes("запрос успешно выполнен"));
});
test("persistence payload contains only safe enums and internal identity; no key or raw body", async () => {
  let payload: Record<string, unknown> = {};
  const db = {
    rpc: (name: string, args: Record<string, unknown>) => {
      if (name === "connection_health_relations") return Promise.resolve({ data: [], error: null });
      payload = args;
      return Promise.resolve({ error: null });
    },
  } as unknown as SupabaseClient;
  await saveConnectionHealth(db, c, "synthetic-secret", { reason: "quota", proof: "failure" }, "failed");
  assert(!JSON.stringify(payload).includes("synthetic-secret"));
  assertEquals(payload.p_groups, ["synthetic-rs"]);
  for (const text of Object.values(payload.p_texts as Record<string, string>)) {
    assert(!text.includes(String(payload.p_scope)));
  }
});
test("hourly tick disabled is inert, enabled models acceptance stays limited and shared key probes coalesce", async () => {
  Deno.env.set("CONNECTION_HEALTH_ENABLED", "off");
  assertEquals(await runConnectionHealthTick({} as SupabaseClient), 0);
  Deno.env.set("CONNECTION_HEALTH_ENABLED", "on");
  Deno.env.set("OPENAI_API_KEY", "synthetic-server");
  Deno.env.set("WORKSPACE_OWN_KEYS", "off");
  Deno.env.set("ANTHROPIC_RESERVE_ENABLED", "off");
  const saved: Array<Record<string, unknown>> = [];
  let calls = 0;
  const claimed = new Set();
  const db = {
    rpc(name: string, args: Record<string, unknown> = {}) {
      if (name === "connection_health_relations") return Promise.resolve({ data: ["rs", "hr"], error: null });
      if (name === "connection_health_page") {
        return Promise.resolve({ data: [{ id: "rs" }, { id: "hr" }], error: null });
      }
      if (name === "claim_connection_probe") {
        const fresh = !claimed.has(args.p_scope);
        claimed.add(args.p_scope);
        return Promise.resolve({ data: fresh, error: null });
      }
      saved.push(args);
      return Promise.resolve({ error: null });
    },
    from() {
      const q = { select: () => q, eq: () => q, maybeSingle: () => Promise.resolve({ data: null, error: null }) };
      return q;
    },
  } as unknown as SupabaseClient;
  const fetchMock = ((_url, init) => {
    calls++;
    assertEquals(init?.method, "GET");
    return Promise.resolve(Response.json({ data: [] }));
  }) as typeof fetch;
  try {
    await runConnectionHealthTick(db, fetchMock);
    assertEquals(calls, 1);
    assertEquals(saved.length, 1);
    assertEquals(saved[0].p_evidence, "limited");
    assertEquals(saved[0].p_capability, "auth");
    assertEquals(saved[0].p_groups, ["rs", "hr"]);
    await runConnectionHealthTick(db, fetchMock);
    assertEquals(calls, 1);
  } finally {
    Deno.env.set("CONNECTION_HEALTH_ENABLED", "off");
  }
});

test("working auth failure immediately reaches safe owner event path without provider body or messages", async () => {
  Deno.env.set("CONNECTION_HEALTH_ENABLED", "on");
  Deno.env.set("SUPABASE_URL", "https://synthetic.invalid");
  Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "synthetic-service");
  const original = globalThis.fetch;
  const payloads: Array<Record<string, unknown>> = [];
  globalThis.fetch = ((input, init) => {
    const url = String(input);
    if (url.startsWith("https://synthetic.invalid/rest/v1/workspace_ai_policy?")) {
      return Promise.resolve(Response.json(null));
    }
    assert(url.startsWith("https://synthetic.invalid/rest/v1/rpc/"));
    if (url.endsWith("note_connection_health")) payloads.push(JSON.parse(String(init?.body)));
    return Promise.resolve(Response.json(null));
  }) as typeof fetch;
  try {
    const result = await externalFetch("https://api.openai.com/v1/chat/completions", {
      method: "POST",
      headers: { Authorization: "Bearer synthetic-workspace-secret" },
    }, {
      service: "openai",
      timeoutMs: 1000,
      usage: { source: "workspace", groupId: "synthetic-rs" },
      fetchFn: () =>
        Promise.resolve(
          Response.json(
            { error: { code: "invalid_api_key", message: "sk-rawkey email@example.com private meeting" } },
            { status: 401 },
          ),
        ),
    });
    assertEquals(result.status, 401);
    assertEquals(payloads.length, 1);
    assertEquals(payloads[0].p_reason, "auth");
    assertEquals(payloads[0].p_capability, "text");
    for (const unsafe of ["synthetic-workspace-secret", "sk-rawkey", "email@example.com", "private meeting"]) {
      assert(!JSON.stringify(payloads[0]).includes(unsafe));
    }
  } finally {
    globalThis.fetch = original;
    Deno.env.set("CONNECTION_HEALTH_ENABLED", "off");
    Deno.env.delete("SUPABASE_URL");
    Deno.env.delete("SUPABASE_SERVICE_ROLE_KEY");
  }
});

test("urgent delivery consumes only atomic private claim and archives ambiguous failure without a retry", async () => {
  const patches: Array<Record<string, unknown>> = [];
  let sends = 0;
  let claimed = false;
  const db = {
    rpc: () =>
      Promise.resolve({
        data: claimed
          ? null
          : (claimed = true, { id: 1, payload: { chat_id: 744230399, text: "Synthetic safe notice" } }),
        error: null,
      }),
    from: () => ({
      update: (patch: Record<string, unknown>) => ({
        eq: () => {
          patches.push(patch);
          return Promise.resolve({ error: null });
        },
      }),
    }),
  } as unknown as SupabaseClient;
  const send = () => {
    sends++;
    return Promise.reject(new Error("raw upstream secret must not persist"));
  };
  await deliverConnectionNotice(db, send);
  await deliverConnectionNotice(db, send);
  assertEquals(sends, 1);
  assertEquals(patches[0].last_error, "delivery outcome unknown");
  assert(patches[0].archived_at);
});

test("intentional disable/delete never probes or borrows an available server key", async () => {
  Deno.env.set("CONNECTION_HEALTH_ENABLED", "on");
  Deno.env.set("OPENAI_API_KEY", "synthetic-available-server");
  const saved: Array<Record<string, unknown>> = [];
  const db = {
    rpc(name: string, args: Record<string, unknown>) {
      if (name === "connection_health_page") return Promise.resolve({ data: [{ id: "synthetic-rs" }], error: null });
      if (name === "claim_connection_probe") return Promise.resolve({ data: true, error: null });
      saved.push(args);
      return Promise.resolve({ error: null });
    },
    from(table: string) {
      const q = {
        select: () => q,
        eq: () => q,
        maybeSingle: () =>
          Promise.resolve({
            data: table === "workspace_ai_policy"
              ? null
              : table === "workspace_text_provider"
              ? { provider: "disabled", reserve_enabled: false }
              : { openai_key_disabled: true },
            error: null,
          }),
      };
      return q;
    },
  } as unknown as SupabaseClient;
  try {
    await runConnectionHealthTick(db, () => {
      throw new Error("disabled credentials must not be probed");
    });
    assertEquals(saved.length, 3);
    assertEquals(saved.map((p) => p.p_reason), ["disabled", "disabled", "deleted"]);
    assert(saved.every((p) => p.p_evidence === "configuration" && p.p_source === "workspace"));
  } finally {
    Deno.env.set("CONNECTION_HEALTH_ENABLED", "off");
  }
});

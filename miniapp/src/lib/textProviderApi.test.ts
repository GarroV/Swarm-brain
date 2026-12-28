import { assertEquals, assertFalse, assertRejects } from "@std/assert";
import { createTextProviderApi, maskedTextProviderKey, TextProviderError, textProviderErrorCode, textProviderUpdate, type TextConnections, type TextProviderStatus } from "./textProviderApi.ts";

const primary: TextProviderStatus = {
  provider: "openai", model: "primary-model", source: "workspace", last4: "1234",
  checked_at: null, check_status: null, storage_available: true,
  defaults: { openai: "primary-default", anthropic: "reserve-default" },
};
const reserve: TextProviderStatus = { ...primary, provider: "disabled", model: "reserve-model", last4: null };

Deno.test("independent model-only updates omit secrets and cannot reuse the other provider", () => {
  assertEquals(textProviderUpdate(primary, "primary", " next-model ", ""), { channel: "primary", model: "next-model" });
  assertEquals(textProviderUpdate(primary, "reserve", "next-model", ""), null);
  assertEquals(textProviderUpdate(reserve, "reserve", "next-model", ""), null);
  assertEquals(textProviderUpdate({ ...reserve, last4: "5678" }, "reserve", "next-model", ""), { channel: "reserve", model: "next-model" });
  assertEquals(textProviderUpdate({ ...primary, provider: "disabled" }, "primary", "next-model", ""), { channel: "primary", model: "next-model" });
  assertEquals(textProviderUpdate({ ...primary, provider: "legacy", source: "server" }, "primary", "model", ""), null);
  assertEquals(textProviderUpdate(reserve, "reserve", "next-model", " synthetic-key "), { channel: "reserve", model: "next-model", key: "synthetic-key" });
  assertEquals(textProviderUpdate(null, "primary", "model", "synthetic-key"), null);
  assertEquals(textProviderUpdate({ ...primary, storage_available: false }, "primary", "model", "synthetic-key"), null);
  assertEquals(textProviderUpdate(primary, "primary", "  ", "synthetic-key"), null);
});

Deno.test("configure both, check, replace, model-only, toggle and delete stay channel scoped", async () => {
  const calls: { path: string; options?: RequestInit }[] = [];
  let state: TextConnections = { primary, reserve, reserve_enabled: false };
  const api = createTextProviderApi(<T>(path: string, options?: RequestInit) => {
    calls.push({ path, options });
    const body = options?.body ? JSON.parse(String(options.body)) : null;
    if (body) {
      const channel = body.channel as "primary" | "reserve";
      let next = { ...state[channel] };
      if (options?.method === "DELETE") {
        next.provider = "disabled";
        if (channel === "reserve") { next.last4 = null; state = { ...state, reserve_enabled: false }; }
      } else if (path.endsWith("/check")) {
        next.check_status = "accepted"; next.checked_at = "2026-12-28T09:00:00Z";
      } else {
        next = { ...next, ...(body.model ? { model: body.model } : {}), ...(body.key ? { last4: body.key.slice(-4) } : {}) };
        if (channel === "reserve" && body.enabled !== undefined) state = { ...state, reserve_enabled: body.enabled };
      }
      state = { ...state, [channel]: next };
    }
    return Promise.resolve(state as T);
  });
  await api.fetchTextProvider("space/id");
  await api.saveTextProvider("space/id", { channel: "reserve", model: "reserve-custom", key: "test-aaaaaaaaaaaaaaaa5678", enabled: false });
  assertEquals(state.primary, primary);
  assertEquals(state.reserve_enabled, false);
  const checked = await api.checkTextProvider("space/id", "reserve");
  assertEquals(checked.reserve.check_status, "accepted");
  assertEquals(checked.primary.check_status, null);
  await api.saveTextProvider("space/id", { channel: "primary", model: "primary-custom", key: "test-bbbbbbbbbbbbbbbb4321" });
  await api.saveTextProvider("space/id", { channel: "reserve", model: "reserve-new", enabled: false });
  await api.saveTextProvider("space/id", { channel: "reserve", enabled: true });
  assertEquals(state.reserve_enabled, true);
  await api.saveTextProvider("space/id", { channel: "reserve", enabled: false });
  assertEquals(state.reserve.last4, "5678");
  await api.deleteTextProvider("space/id", "primary");
  assertEquals(state.primary.provider, "disabled");
  assertEquals(state.primary.last4, "4321");
  assertEquals(state.reserve.last4, "5678");
  await api.deleteTextProvider("space/id", "reserve");
  assertEquals(state.reserve.last4, null);
  assertEquals(state.reserve_enabled, false);
  assertEquals(calls.length, 9); // Neither DELETE sends a hidden fallback mutation.
  await api.saveTextProvider("space/id", { channel: "primary", provider: "legacy", confirm_server_key: true });
  assertEquals(calls[2].path, "/admin/workspaces/space%2Fid/text-provider/check");
  assertEquals(JSON.parse(String(calls[2].options?.body)), { channel: "reserve" });
  assertEquals(JSON.parse(String(calls[4].options?.body)), { channel: "reserve", model: "reserve-new", enabled: false });
  assertEquals(JSON.parse(String(calls[9].options?.body)), { channel: "primary", provider: "legacy", confirm_server_key: true });
  for (const call of calls) {
    assertFalse(call.path.includes("synthetic")); assertEquals(call.options?.cache, "no-store");
  }
});

Deno.test("both channel readbacks exclude secrets and mask last4", async () => {
  const api = createTextProviderApi(<T>() => Promise.resolve({ primary: { ...primary, key: "synthetic-secret", last4: "synthetic-4321" }, reserve: { ...reserve, key: "synthetic-other", last4: "synthetic-5678" }, reserve_enabled: false, key: "synthetic-root" } as T));
  const result = await api.fetchTextProvider("own");
  assertFalse(JSON.stringify(result).includes("synthetic"));
  assertEquals(maskedTextProviderKey(result.primary), "…4321");
  assertEquals(maskedTextProviderKey(result.reserve), "…5678");
  assertEquals(maskedTextProviderKey(reserve), null);
});

Deno.test("permission refusals for both channels remain failures without raw echo", async () => {
  for (const status of [401, 403, 404]) {
    const api = createTextProviderApi(() => Promise.reject({ status, message: "synthetic-secret", body: { code: "auth", error: "synthetic-secret" } }));
    for (const channel of ["primary", "reserve"] as const) {
      for (const action of [() => api.fetchTextProvider("foreign"), () => api.saveTextProvider("foreign", { channel, model: "model" }), () => api.checkTextProvider("foreign", channel), () => api.deleteTextProvider("foreign", channel)]) {
        const error = await assertRejects(action, TextProviderError, "permission");
        assertFalse(JSON.stringify(error).includes("synthetic"));
      }
    }
  }
});

Deno.test("only known safe codes reach UI; demo never reaches network", async () => {
  assertEquals(textProviderErrorCode({ body: { code: "quota", error: "synthetic-secret" } }), "quota");
  assertEquals(textProviderErrorCode({ body: { code: "synthetic-secret" } }), "unknown");
  assertEquals(textProviderErrorCode(new Error("synthetic-secret")), "unknown");
  let calls = 0;
  const api = createTextProviderApi(() => { calls++; return Promise.reject(); }, true);
  await assertRejects(() => api.saveTextProvider("demo", { channel: "reserve", key: "synthetic-secret" }), TextProviderError, "permission");
  assertEquals(calls, 0);
});

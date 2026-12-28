import { assert, assertEquals, assertRejects } from "@std/assert";
import { makeFakeDb } from "../_shared/workspace-keys.fake.ts";
import {
  checkProviderKey,
  configureTextProvider,
  recheckTextProvider,
  removeTextProvider,
  resolveReserveProvider,
  resolveTextProvider,
  TextProviderError,
  textProviderStatus,
} from "../_shared/text-provider.ts";
import { handleAdminRoutes } from "./admin.ts";
const secret = "test-aaaaaaaaaaaaaaaaaaaa0001";
const okFetch = ((url, init) => {
  assertEquals(String(url), "https://api.anthropic.com/v1/models");
  assertEquals(init?.method, "GET");
  assertEquals(init?.redirect, "error");
  assertEquals(new Headers(init?.headers).get("x-api-key"), secret);
  assert(init?.signal);
  return Promise.resolve(Response.json({ data: [] }));
}) as typeof fetch;
function setup() {
  Deno.env.set("WORKSPACE_SECRETS_KEY", btoa(String.fromCharCode(...new Uint8Array(32).fill(7))));
  return makeFakeDb({ workspaces: [{ id: "synthetic" }, { id: "foreign" }] });
}
Deno.test("text settings: encrypted configure/read/check/replace/remove never falls back", async () => {
  const db = setup();
  assertEquals(await resolveTextProvider(db.client, "synthetic"), null);
  const status = await configureTextProvider(
    db.client,
    "synthetic",
    { channel: "reserve", enabled: true, key: secret },
    101,
    okFetch,
  );
  assertEquals(status.reserve.last4, "0001");
  assertEquals(status.reserve.check_status, "accepted");
  assert(!JSON.stringify(status).includes(secret));
  assert(!JSON.stringify(db.tables.workspace_secrets).includes(secret));
  assertEquals((await resolveReserveProvider(db.client, "synthetic"))?.key, secret);
  await recheckTextProvider(db.client, "synthetic", "reserve", okFetch);
  await configureTextProvider(
    db.client,
    "synthetic",
    { channel: "reserve", enabled: true, model: "claude-sonnet-5-5" },
    101,
    okFetch,
  );
  assertEquals((await textProviderStatus(db.client, "synthetic")).reserve.model, "claude-sonnet-5-5");
  await removeTextProvider(db.client, "synthetic", "reserve");
  assertEquals(await resolveReserveProvider(db.client, "synthetic"), null);
  await assertRejects(
    () => configureTextProvider(db.client, "synthetic", { channel: "primary", provider: "legacy" }, 101),
    TextProviderError,
    "confirmation_required",
  );
  await configureTextProvider(db.client, "synthetic", {
    channel: "primary",
    provider: "legacy",
    confirm_server_key: true,
  }, 101);
  assertEquals(await resolveTextProvider(db.client, "synthetic"), null);
});
Deno.test("text selection with missing/corrupt/foreign credential fails closed", async () => {
  const db = setup();
  await configureTextProvider(db.client, "synthetic", { channel: "reserve", enabled: true, key: secret }, 101, okFetch);
  db.tables.workspace_secrets[0].ciphertext = "broken";
  await assertRejects(() => resolveReserveProvider(db.client, "synthetic"), TextProviderError, "key_unreadable");
  db.tables.workspace_secrets.length = 0;
  await assertRejects(() => resolveReserveProvider(db.client, "synthetic"), TextProviderError, "key_missing");
  assertEquals(await resolveTextProvider(db.client, "foreign"), null);
});
Deno.test("text admin scope: own succeeds, foreign/nonadmin/anonymous denied", async () => {
  const db = setup();
  for (
    const [tid, admin, group, target, expected] of [
      [101, true, "synthetic", "synthetic", 200],
      [101, true, "synthetic", "foreign", 404],
      [101, false, "synthetic", "synthetic", 403],
      [0, false, "", "synthetic", 403],
    ] as const
  ) {
    const path = `/admin/workspaces/${target}/text-provider`;
    const res = await handleAdminRoutes(
      db.client,
      new Request(`https://test.invalid${path}`),
      path,
      tid,
      admin,
      "*",
      () => Promise.resolve(new Map()),
      group,
      { fetchImpl: okFetch },
    );
    assertEquals(res?.status, expected);
    await res?.body?.cancel();
  }
});
Deno.test("read-only key check distinguishes provider errors and network without reflecting body", async () => {
  for (
    const [status, error, expected] of [
      [401, {}, "auth"],
      [429, { code: "project_spend_limit_exceeded" }, "quota"],
      [429, {}, "rate_limit"],
      [400, { message: "credit balance too low" }, "quota"],
      [529, {}, "provider"],
    ] as const
  ) {
    assertEquals(
      await checkProviderKey(
        "anthropic",
        secret,
        (() => Promise.resolve(Response.json({ error }, { status }))) as typeof fetch,
      ),
      expected,
    );
  }
  assertEquals(
    await checkProviderKey("anthropic", secret, (() => Promise.reject(new Error(secret))) as typeof fetch),
    "network",
  );
});

Deno.test("admin HTTP configure/check/replace/remove readbacks are masked", async () => {
  const db = setup();
  let checks = 0;
  const fetchImpl = (() => {
    checks++;
    return Promise.resolve(Response.json({ data: [] }));
  }) as typeof fetch;
  const call = async (method: string, body?: unknown, suffix = "") => {
    const path = `/admin/workspaces/synthetic/text-provider${suffix}`;
    const res = await handleAdminRoutes(
      db.client,
      new Request(`https://test.invalid${path}`, {
        method,
        body: body === undefined ? undefined : JSON.stringify(body),
      }),
      path,
      101,
      true,
      "*",
      () => Promise.resolve(new Map()),
      "synthetic",
      { fetchImpl },
    );
    assertEquals(res?.status, 200);
    const text = await res!.text();
    assert(!text.includes(secret));
    assert(!text.includes("test-bbbbbbbbbbbbbbbbbbbb0002"));
    return JSON.parse(text);
  };
  assertEquals((await call("PUT", { channel: "reserve", enabled: true, key: secret })).reserve.last4, "0001");
  assertEquals((await call("GET")).reserve.check_status, "accepted");
  assertEquals((await call("POST", { channel: "reserve" }, "/check")).reserve.check_status, "accepted");
  assertEquals(
    (await call("PUT", {
      channel: "reserve",
      enabled: true,
      model: "claude-haiku-5-5",
      key: "test-bbbbbbbbbbbbbbbbbbbb0002",
    })).reserve.last4,
    "0002",
  );
  assertEquals((await call("DELETE", { channel: "reserve" })).reserve.provider, "disabled");
  assertEquals(checks, 3);
});

Deno.test("server reserve: allowlisted server primary only; tenant disable/delete always wins", async () => {
  const db = setup();
  const { reserveEnabled } = await import("../_shared/text-provider.ts");
  Deno.env.set("ANTHROPIC_RESERVE_ENABLED", "on");
  Deno.env.set("ANTHROPIC_RESERVE_GROUP_IDS", "synthetic");
  Deno.env.set("ANTHROPIC_API_KEY", "test-aaaaaaaaaaaaaaaaaaaa0003");
  try {
    assertEquals(await reserveEnabled(db.client, "synthetic", "server"), true);
    assertEquals((await resolveReserveProvider(db.client, "synthetic", "server"))?.source, "server");
    assertEquals(await resolveReserveProvider(db.client, "foreign", "server"), null);
    assertEquals(await resolveReserveProvider(db.client, "synthetic", "workspace"), null);
    const status = await textProviderStatus(db.client, "synthetic");
    assertEquals(status.reserve.source, "server");
    assertEquals(status.reserve.last4, null);
    await removeTextProvider(db.client, "synthetic", "reserve");
    assertEquals(await reserveEnabled(db.client, "synthetic", "server"), false);
    assertEquals(await resolveReserveProvider(db.client, "synthetic", "server"), null);
  } finally {
    for (const name of ["ANTHROPIC_RESERVE_ENABLED", "ANTHROPIC_RESERVE_GROUP_IDS", "ANTHROPIC_API_KEY"]) {
      Deno.env.delete(name);
    }
  }
});

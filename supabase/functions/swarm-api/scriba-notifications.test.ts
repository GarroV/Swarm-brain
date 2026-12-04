import { assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import type { SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2";
import { handleScribaNotifications } from "./scriba-notifications.ts";

function fixture() {
  const flags = new Map([[1, true], [2, true]]);
  let id = 0;
  let next: boolean | undefined;
  const query = {
    select: () => query,
    update: (patch: { scriba_notifications: boolean }) => {
      next = patch.scriba_notifications;
      return query;
    },
    eq: (_key: string, value: number) => {
      id = value;
      return query;
    },
    maybeSingle: () => {
      if (!flags.has(id)) return Promise.resolve({ data: null, error: null });
      if (next !== undefined) {
        flags.set(id, next);
        next = undefined;
      }
      return Promise.resolve({ data: { scriba_notifications: flags.get(id) }, error: null });
    },
  };
  const db = { from: () => query } as unknown as SupabaseClient;
  const call = (method: string, body?: unknown, isDemo = false) =>
    handleScribaNotifications(
      db,
      new Request("http://localhost/scriba/notifications", {
        method,
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      }),
      "/scriba/notifications",
      { telegramId: 1, isDemo, origin: "http://localhost" },
    );
  return { flags, call };
}

Deno.test("notifications: save, reload and re-enable only the authenticated account", async () => {
  const { flags, call } = fixture();
  assertEquals(await (await call("GET"))!.json(), { enabled: true });
  assertEquals(await (await call("PUT", { enabled: false }))!.json(), { enabled: false });
  assertEquals(await (await call("GET"))!.json(), { enabled: false });
  assertEquals(flags.get(2), true);
  assertEquals(await (await call("PUT", { enabled: true }))!.json(), { enabled: true });
});

Deno.test("notifications: malformed input, foreign identity and demo cannot write", async () => {
  const { flags, call } = fixture();
  for (const body of [null, [], { enabled: "false" }, { enabled: false, telegram_id: 2 }]) {
    assertEquals((await call("PUT", body))!.status, 400);
  }
  assertEquals((await call("PUT", { enabled: false }, true))!.status, 403);
  assertEquals((await call("DELETE"))!.status, 405);
  assertEquals([...flags.values()], [true, true]);
});

import { assertEquals, assertRejects } from "@std/assert";
import { confirmOwnerRoute, ownerRouteConfirmed } from "./owner-private-route.ts";
import { makeFakeDb } from "./workspace-keys.fake.ts";
const owner = 744230399;
const message = { text: "/start owner_health", from: { id: owner }, chat: { id: owner, type: "private" } };
Deno.test("fresh authenticated private owner inbound confirms route; legacy guesses and other destinations do not", () => {
  assertEquals(ownerRouteConfirmed(message, "telegram", owner, true), true);
  assertEquals(ownerRouteConfirmed(message, "cron", owner, true), false);
  assertEquals(ownerRouteConfirmed(message, "deny", owner, true), false);
  assertEquals(ownerRouteConfirmed(message, "telegram", owner, false), false);
  assertEquals(ownerRouteConfirmed(message, "telegram", 123, true), false);
  assertEquals(ownerRouteConfirmed({ ...message, from: { id: 123 } }, "telegram", owner, true), false);
  assertEquals(ownerRouteConfirmed({ ...message, chat: { id: -123, type: "group" } }, "telegram", owner, true), false);
});
Deno.test("route write uses current tenant and preserves explicit route, without sending any message", async () => {
  const db = makeFakeDb({ allowed_users: [{ telegram_id: owner, telegram_chat_id: null, group_id: "home" }] });
  assertEquals(await confirmOwnerRoute(db.client, message, "telegram", owner, "home"), true);
  assertEquals(db.tables.allowed_users[0].telegram_chat_id, owner);
  assertEquals(await confirmOwnerRoute(db.client, message, "telegram", owner, "home"), true);
});

Deno.test("missing owner, wrong tenant and conflicting explicit destination fail closed", async () => {
  for (
    const row of [null, { telegram_id: owner, group_id: "foreign", telegram_chat_id: null }, {
      telegram_id: owner,
      group_id: "home",
      telegram_chat_id: -123,
    }]
  ) {
    const db = makeFakeDb({ allowed_users: row ? [row] : [] });
    await assertRejects(() => confirmOwnerRoute(db.client, message, "telegram", owner, "home"));
  }
});

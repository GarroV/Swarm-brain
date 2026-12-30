import { assertEquals, assertNotEquals } from "@std/assert";
import { budgetIdentity, connectionScope } from "./key-health-store.ts";
import { renderOwnerNotice } from "./key-health-delivery.ts";

Deno.test("budget delivery formats UTC in owner language and strips internal date metadata", () => {
  const result = renderOwnerNotice({
    chat_id: 744230399,
    text: "{since}; {next}",
    health_dates: {
      language: "ru",
      since: "2026-12-29T09:00:05Z",
      next: "2027-01-01T00:00:00Z",
    },
  });
  assertEquals(String(result.text).includes("2027"), true);
  assertEquals(String(result.text).includes("{"), false);
  assertEquals(Object.hasOwn(result, "health_dates"), false);
});
Deno.test("budget identity unifies only proven same request connection; tenant/key/project stay separate", async () => {
  const c = { provider: "openai", source: "server", capability: "embeddings", groupId: "a" } as const;
  const first = await budgetIdentity(c, "synthetic-key-one");
  const stt = await budgetIdentity({ ...c, capability: "stt", groupId: "b" }, "synthetic-key-one");
  assertEquals(first.scope, stt.scope);
  assertEquals(first.related.includes(await connectionScope({ ...c, capability: "stt" }, "synthetic-key-one")), true);
  assertNotEquals(first.scope, (await budgetIdentity(c, "synthetic-key-two")).scope);
  assertNotEquals(
    (await budgetIdentity({ ...c, source: "workspace", groupId: "a" }, "synthetic-key-one")).scope,
    (await budgetIdentity({ ...c, source: "workspace", groupId: "b" }, "synthetic-key-one")).scope,
  );
  assertNotEquals(
    (await budgetIdentity({ ...c, billingPartition: "project-one" }, "synthetic-key-one")).scope,
    (await budgetIdentity({ ...c, billingPartition: "project-two" }, "synthetic-key-one")).scope,
  );
  assertNotEquals(
    await connectionScope({ ...c, billingPartition: "project-one" }, "synthetic-key-one"),
    await connectionScope({ ...c, billingPartition: "project-two" }, "synthetic-key-one"),
  );
  assertEquals(
    (await budgetIdentity({ ...c, billingPartition: "project-one" }, "synthetic-key-one")).related.includes(
      await connectionScope(c, "synthetic-key-one"),
    ),
    false,
  );
});

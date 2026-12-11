import { assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { CHATGPT_TOKEN_TTL_DAYS, chatgptTokenExpiry, renewChatGptToken } from "./mcp-token.ts";

const DAY_MS = 86_400_000;
const NOW = Date.parse("2026-12-11T07:00:00Z");

// Фейк цепочки update().eq().lt(): запоминает, что и с какими условиями записали.
function fakeSupabase(result: { error: { message: string } | null } | "throw") {
  const calls: { table: string; patch: Record<string, unknown>; eq: [string, unknown]; lt: [string, unknown] }[] = [];
  const client = {
    from: (table: string) => ({
      update: (patch: Record<string, unknown>) => ({
        eq: (col: string, val: unknown) => ({
          lt: (ltCol: string, ltVal: unknown) => {
            calls.push({ table, patch, eq: [col, val], lt: [ltCol, ltVal] });
            return result === "throw" ? Promise.reject(new Error("сеть упала")) : Promise.resolve(result);
          },
        }),
      }),
    }),
  };
  // deno-lint-ignore no-explicit-any
  return { client: client as any, calls };
}

Deno.test("ключ моста ChatGPT выпускается на год", () => {
  assertEquals(CHATGPT_TOKEN_TTL_DAYS, 365);
  assertEquals(Date.parse(chatgptTokenExpiry(NOW)) - NOW, 365 * DAY_MS);
});

Deno.test("продление сдвигает срок на год вперёд только для этого ключа и не чаще раза в сутки", async () => {
  const { client, calls } = fakeSupabase({ error: null });
  await renewChatGptToken(client, "hash-abc", NOW);
  assertEquals(calls.length, 1);
  assertEquals(calls[0].table, "allowed_users");
  assertEquals(calls[0].eq, ["chatgpt_mcp_token_hash", "hash-abc"]);
  assertEquals(calls[0].patch, { chatgpt_mcp_token_expires_at: new Date(NOW + 365 * DAY_MS).toISOString() });
  assertEquals(calls[0].lt, ["chatgpt_mcp_token_expires_at", new Date(NOW + 364 * DAY_MS).toISOString()]);
});

Deno.test("сбой записи продления не роняет запрос", async () => {
  await renewChatGptToken(fakeSupabase({ error: { message: "boom" } }).client, "h", NOW);
  await renewChatGptToken(fakeSupabase("throw").client, "h", NOW);
});

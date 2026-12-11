import { assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { MCP_TOKEN_TTL_DAYS, mcpTokenExpiry, renewMcpToken } from "./mcp-token.ts";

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

Deno.test("личный MCP-токен выпускается на 3 месяца", () => {
  assertEquals(MCP_TOKEN_TTL_DAYS, 90);
  assertEquals(Date.parse(mcpTokenExpiry(NOW)) - NOW, 90 * DAY_MS);
});

Deno.test("продление моста ChatGPT: срок +3 месяца, только этот хэш, не чаще раза в сутки", async () => {
  const { client, calls } = fakeSupabase({ error: null });
  await renewMcpToken(client, "hash-abc", "chatgpt", NOW);
  assertEquals(calls.length, 1);
  assertEquals(calls[0].table, "allowed_users");
  assertEquals(calls[0].eq, ["chatgpt_mcp_token_hash", "hash-abc"]);
  assertEquals(calls[0].patch, { chatgpt_mcp_token_expires_at: new Date(NOW + 90 * DAY_MS).toISOString() });
  assertEquals(calls[0].lt, ["chatgpt_mcp_token_expires_at", new Date(NOW + 89 * DAY_MS).toISOString()]);
});

Deno.test("продление Claude Desktop пишет в колонки Claude", async () => {
  const { client, calls } = fakeSupabase({ error: null });
  await renewMcpToken(client, "hash-c", "claude", NOW);
  assertEquals(calls[0].eq, ["claude_mcp_token_hash", "hash-c"]);
  assertEquals(Object.keys(calls[0].patch), ["claude_mcp_token_expires_at"]);
  assertEquals(calls[0].lt[0], "claude_mcp_token_expires_at");
});

Deno.test("сбой записи продления не роняет запрос", async () => {
  await renewMcpToken(fakeSupabase({ error: { message: "boom" } }).client, "h", "chatgpt", NOW);
  await renewMcpToken(fakeSupabase("throw").client, "h", "claude", NOW);
});

import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { createClient } from "@supabase/supabase-js";
import { sha256 } from "../_shared/mcp-oauth/rules.ts";
import { CONNECTION_HELP_TOOL } from "./connection-help.ts";

for (const key of ["SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY"]) {
  if (!Deno.env.get(key)) throw new Error(`Set ${key} through scripts/with-local-db`);
}
type Handler = (request: Request) => Promise<Response>;
let handler: Handler;
const serve = Deno.serve;
Deno.serve = ((callback: Handler) => {
  handler = callback;
  return {};
}) as typeof Deno.serve;
try {
  await import("./index.ts");
} finally {
  Deno.serve = serve;
}
const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);

async function fixture() {
  const workspace = `qa-mcp-backlog-${crypto.randomUUID()}`;
  const actor = 8_000_000_000 + crypto.getRandomValues(new Uint32Array(1))[0];
  const token = `smcp_fixture_${crypto.randomUUID()}`;
  const { error: workspaceError } = await sb.from("workspaces").insert({ id: workspace, name: "MCP backlog fixture" });
  if (workspaceError) throw workspaceError;
  const { error } = await sb.from("allowed_users").insert({
    telegram_id: actor,
    group_id: workspace,
    added_by: actor,
    claude_mcp_token_hash: await sha256(token),
    claude_mcp_token_expires_at: new Date(Date.now() + 86_400_000).toISOString(),
  });
  if (error) {
    await sb.from("workspaces").delete().eq("id", workspace);
    throw error;
  }
  return {
    workspace,
    actor,
    token,
    async cleanup() {
      await sb.from("tasks").delete().eq("group_id", workspace);
      await sb.from("allowed_users").delete().eq("telegram_id", actor).eq("group_id", workspace);
      await sb.from("workspaces").delete().eq("id", workspace);
    },
  };
}

async function rpc(token: string | null, method: string, params?: Record<string, unknown>) {
  const headers = new Headers({ "Content-Type": "application/json" });
  if (token) headers.set("Authorization", `Bearer ${token}`);
  const response = await handler(
    new Request("https://mcp.test/", {
      method: "POST",
      headers,
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    }),
  );
  return { status: response.status, body: await response.json() };
}

Deno.test("MCP expired static token exposes recovery, keeps handshake and denies workspace tools", async () => {
  const f = await fixture();
  const originalFetch = globalThis.fetch;
  try {
    const expiry = await sb.from("allowed_users").update({ claude_mcp_token_expires_at: "2020-01-01T00:00:00Z" })
      .eq("telegram_id", f.actor);
    if (expiry.error) throw expiry.error;
    const reads: string[] = [];
    globalThis.fetch = (input, init) => {
      const url = new URL(input instanceof Request ? input.url : String(input));
      reads.push(url.pathname);
      assert(url.pathname.endsWith("/allowed_users") || url.pathname.endsWith("/mcp_oauth_take_rate"));
      return originalFetch(input, init);
    };
    for (const token of [f.token, "smcp_revoked_fixture", "smcp_gpt_revoked_fixture"]) {
      const initialized = await rpc(token, "initialize", { protocolVersion: "2025-03-26" });
      assertEquals(initialized.status, 200);
      assertEquals(initialized.body.result.serverInfo.name, "swarm-brain");
      const listed = await rpc(token, "tools/list");
      assertEquals(listed.body.result.tools.map((tool: { name: string }) => tool.name), [CONNECTION_HELP_TOOL]);
      const tool = listed.body.result.tools[0];
      assertEquals(tool.annotations.readOnlyHint, true);
      assertEquals(tool.annotations.destructiveHint, false);
      assertStringIncludes(tool.description, token.startsWith("smcp_gpt_") ? "ChatGPT" : "Claude Desktop");
      const help = await rpc(token, "tools/call", { name: CONNECTION_HELP_TOOL, arguments: {} });
      assertEquals(help.body.result.isError, true);
      assertStringIncludes(help.body.result.content[0].text, "Settings");
      const denied = await rpc(token, "tools/call", { name: "get_tasks", arguments: {} });
      assertEquals(denied.body.error.code, -32001);
    }
    assert(reads.length > 0);
    assertEquals((await rpc(null, "tools/list")).status, 401);
  } finally {
    globalThis.fetch = originalFetch;
    await f.cleanup();
  }
});

Deno.test("MCP confirmed delete verifies archival and reports database errors or zero changed rows", async () => {
  const f = await fixture();
  const originalFetch = globalThis.fetch;
  const previousSecret = Deno.env.get("MCP_CONFIRM_SECRET");
  Deno.env.set("MCP_CONFIRM_SECRET", "synthetic-confirmation-secret-for-backlog-test");
  try {
    const list = await rpc(f.token, "tools/list");
    assert(list.body.result.tools.some((tool: { name: string }) => tool.name === "delete_task"));
    assert(!list.body.result.tools.some((tool: { name: string }) => tool.name === CONNECTION_HELP_TOOL));
    const { data: task, error } = await sb.from("tasks").insert({
      group_id: f.workspace,
      title: "Synthetic archival fixture",
      status: "open",
      created_by_telegram_id: f.actor,
      confirmed: true,
      assignee_telegram_ids: [f.actor],
    }).select("id").single();
    if (error) throw error;
    const history = await sb.from("task_history").insert({
      task_id: task.id,
      group_id: f.workspace,
      changed_by: "Synthetic actor",
      field: "status",
      new_value: "open",
    });
    if (history.error) throw history.error;
    const first = await rpc(f.token, "tools/call", { name: "delete_task", arguments: { id: task.id } });
    assertEquals(first.body.result.structuredContent.status, "confirmation_required");
    const args = { id: task.id, confirmation_token: first.body.result.structuredContent.confirmation_token };
    const { data: before } = await sb.from("tasks").select("archived_at").eq("id", task.id).single();
    assert(before);
    assertEquals(before.archived_at, null);
    for (const failure of ["database_error", "zero_rows"]) {
      let mutations = 0;
      globalThis.fetch = (input, init) => {
        const request = input instanceof Request ? input : new Request(input, init);
        const url = new URL(request.url);
        if (
          url.pathname.endsWith("/tasks") && request.method === "PATCH" &&
          url.searchParams.get("id") === `eq.${task.id}`
        ) {
          mutations++;
          return Promise.resolve(
            failure === "database_error"
              ? Response.json({ code: "22023", message: "synthetic archive refusal" }, { status: 400 })
              : Response.json([]),
          );
        }
        return originalFetch(input, init);
      };
      const failed = await rpc(f.token, "tools/call", { name: "delete_task", arguments: args });
      assertEquals(mutations, 1);
      assertEquals(failed.body.error?.code, -32603);
      assertStringIncludes(failed.body.error.message, "task archive:");
      globalThis.fetch = originalFetch;
      const { data: unchanged } = await sb.from("tasks").select("archived_at").eq("id", task.id).single();
      assert(unchanged);
      assertEquals(unchanged.archived_at, null);
    }
    const archived = await rpc(f.token, "tools/call", { name: "delete_task", arguments: args });
    assertStringIncludes(archived.body.result.content[0].text, "✅");
    const { data: row } = await sb.from("tasks").select("archived_at,archived_by").eq("id", task.id).single();
    assert(row);
    assert(row.archived_at !== null);
    assertEquals(Number(row.archived_by), f.actor);
    const { count } = await sb.from("task_history").select("id", { count: "exact", head: true }).eq("task_id", task.id);
    assertEquals(count, 1);
    const listed = await rpc(f.token, "tools/call", { name: "get_tasks", arguments: {} });
    assert(!listed.body.result.content[0].text.includes("Synthetic archival fixture"));
  } finally {
    globalThis.fetch = originalFetch;
    if (previousSecret === undefined) Deno.env.delete("MCP_CONFIRM_SECRET");
    else Deno.env.set("MCP_CONFIRM_SECRET", previousSecret);
    await f.cleanup();
  }
});

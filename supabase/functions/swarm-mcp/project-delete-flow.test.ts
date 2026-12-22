import { assert, assertEquals, assertStringIncludes } from "jsr:@std/assert@1";
import { PROJECT_TEXTS, projectTexts } from "./tasks/project-texts.ts";
import { sha256 } from "../_shared/mcp-oauth/rules.ts";
import { NOTICE_LANGS } from "../_shared/notices.ts";

const fixtureUrl = "https://project-delete.invalid";
const variables = {
  SUPABASE_URL: fixtureUrl,
  SUPABASE_SERVICE_ROLE_KEY: "fixture-not-a-secret",
  MCP_CONFIRM_SECRET: "fixture-project-confirmation-secret",
};
const previous = Object.fromEntries(Object.keys(variables).map((key) => [key, Deno.env.get(key)]));
for (const [key, value] of Object.entries(variables)) Deno.env.set(key, value);

// Exercise the production MCP handler without opening a server or touching real data.
let handler: (request: Request) => Promise<Response>;
const originalServe = Deno.serve;
const importFetch = globalThis.fetch;
globalThis.fetch = (input) => {
  const url = new URL(input instanceof Request ? input.url : String(input));
  assertEquals(url.host, new URL(fixtureUrl).host);
  assert(url.pathname.endsWith("/model_usage"));
  return Promise.resolve(new Response(null, { status: 201 }));
};
Deno.serve = ((callback: typeof handler) => {
  handler = callback;
  return {};
}) as typeof Deno.serve;
try {
  await import("./index.ts");
} finally {
  Deno.serve = originalServe;
  globalThis.fetch = importFetch;
  for (const [key, value] of Object.entries(previous)) {
    if (value === undefined) Deno.env.delete(key);
    else Deno.env.set(key, value);
  }
}

const ROOT = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const CHILD = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const FOREIGN = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const ACTOR = 12345;

Deno.test("delete_project: confirmed MCP flow archives the visible tree, preserves tasks and enforces access", async () => {
  const originalFetch = globalThis.fetch;
  const token = "smcp_project_delete_fixture";
  const hash = await sha256(token);
  const rows = [
    {
      id: ROOT,
      group_id: "fixture",
      parent_id: null,
      is_private: false,
      created_by: ACTOR,
      archived_at: null as string | null,
    },
    {
      id: CHILD,
      group_id: "fixture",
      parent_id: ROOT,
      is_private: false,
      created_by: 54321,
      archived_at: null as string | null,
    },
    {
      id: FOREIGN,
      group_id: "other",
      parent_id: null,
      is_private: false,
      created_by: ACTOR,
      archived_at: null as string | null,
    },
  ];
  const writes: Array<{ table: string; value: Record<string, unknown> }> = [];
  let readFailed = false;
  globalThis.fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    assertEquals(url.host, new URL(fixtureUrl).host, "No requests may leave the fixture");
    const method = init?.method ?? (input instanceof Request ? input.method : "GET");
    const table = url.pathname.split("/").at(-1)!;
    const value = init?.body == null ? {} : JSON.parse(await new Response(init.body).text());
    if (table === "mcp_oauth_take_rate") return Response.json(true);
    if (table === "allowed_users" && method === "PATCH") return new Response(null, { status: 204 });
    if (table === "mcp_tool_journal" && method === "POST") return new Response(null, { status: 201 });
    if (table === "project_history" && method === "POST") {
      for (const row of value) writes.push({ table, value: row });
      return new Response(null, { status: 201 });
    }
    let data: unknown[];
    if (table === "allowed_users" && method === "GET") {
      data = (url.searchParams.get("select") ?? "").includes("claude_mcp_token_hash")
        ? [{ telegram_id: ACTOR, claude_mcp_token_hash: hash, claude_mcp_token_expires_at: "2099-01-01T00:00:00Z" }]
        : [{ group_id: "fixture", is_admin: false }];
    } else if (table === "master_admins" && method === "GET") data = [];
    else if (table === "tasks" && method === "GET") {
      assertEquals(url.searchParams.get("group_id"), "eq.fixture");
      data = [];
    } else if (table === "projects") {
      assertEquals(url.searchParams.get("group_id"), "eq.fixture");
      assertEquals(url.searchParams.get("archived_at"), "is.null");
      if (method === "GET" && readFailed) {
        return Response.json({ message: "fixture database unavailable" }, { status: 500 });
      }
      const selected = rows.filter((row) => row.group_id === "fixture" && row.archived_at === null).filter((row) => {
        for (const [key, filter] of url.searchParams) {
          if (filter.startsWith("eq.") && String(row[key as keyof typeof row]) !== filter.slice(3)) return false;
          if (filter === "is.null" && row[key as keyof typeof row] !== null) return false;
          if (filter.startsWith("in.(") && !filter.slice(4, -1).split(",").includes(row.id)) return false;
        }
        return true;
      });
      if (method === "PATCH") {
        assertEquals(value.archived_by, ACTOR);
        assert(typeof value.archived_at === "string");
        for (const row of selected) Object.assign(row, value);
        writes.push({ table, value });
      } else assertEquals(method, "GET");
      data = selected;
    } else throw new Error(`Unexpected request: ${method} ${table}; task writes are forbidden`);
    const accept = new Headers(init?.headers).get("accept") ?? "";
    return Response.json(accept.includes("vnd.pgrst.object") ? data[0] ?? null : data);
  };
  Deno.env.set("MCP_CONFIRM_SECRET", variables.MCP_CONFIRM_SECRET);
  async function rpc(method: string, params?: Record<string, unknown>, language = "en") {
    const response = await handler(
      new Request("https://fixture.invalid/mcp", {
        method: "POST",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json", "accept-language": language },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
      }),
    );
    return await response.json();
  }
  async function confirmed(id: string, language = "en") {
    const challenge = await rpc("tools/call", { name: "delete_project", arguments: { id } }, language);
    assertEquals(challenge.result.structuredContent.status, "confirmation_required");
    assertEquals(challenge.result.structuredContent.executed, false);
    return rpc("tools/call", {
      name: "delete_project",
      arguments: { id, confirmation_token: challenge.result.structuredContent.confirmation_token },
    }, language);
  }
  try {
    const discovery = await rpc("tools/list");
    const tool = discovery.result.tools.find((entry: { name: string }) => entry.name === "delete_project");
    assert(tool);
    assertEquals(tool.annotations.destructiveHint, true);
    assert(tool.inputSchema.properties.confirmation_token);
    assertEquals(tool.inputSchema.properties.requesting_user_id, undefined);

    const before = await rpc("tools/call", { name: "get_projects", arguments: {} });
    assertStringIncludes(JSON.stringify(before.result), ROOT);
    assertStringIncludes(JSON.stringify(before.result), CHILD);
    assert(!JSON.stringify(before.result).includes(FOREIGN));

    const challenge = await rpc("tools/call", { name: "delete_project", arguments: { id: ROOT } });
    assertEquals(challenge.result.structuredContent.executed, false);
    assertEquals(writes.length, 0, "First call must never archive a project");
    const archived = await rpc("tools/call", {
      name: "delete_project",
      arguments: { id: ROOT, confirmation_token: challenge.result.structuredContent.confirmation_token },
    });
    assertStringIncludes(JSON.stringify(archived.result), PROJECT_TEXTS.en.archived);
    assert(rows[0].archived_at);
    assertEquals(rows[1].archived_at, rows[0].archived_at);
    assertEquals(rows[2].archived_at, null);
    const after = await rpc("tools/call", { name: "get_projects", arguments: {} });
    assert(!JSON.stringify(after.result).includes(ROOT));
    assert(!JSON.stringify(after.result).includes(CHILD));
    const history = writes.filter((write) => write.table === "project_history");
    assertEquals(history.length, 2);
    assert(history.every((write) => write.value.group_id === "fixture"));

    const count = writes.length;
    assertStringIncludes(JSON.stringify(await confirmed(ROOT)), PROJECT_TEXTS.en.notFound);
    assertStringIncludes(JSON.stringify(await confirmed(FOREIGN)), PROJECT_TEXTS.en.notFound);
    rows[0].archived_at = null;
    rows[1].archived_at = null;
    rows[0].is_private = true;
    rows[0].created_by = 54321;
    assertStringIncludes(JSON.stringify(await confirmed(ROOT)), PROJECT_TEXTS.en.notFound);
    rows[0].is_private = false;
    rows[1].is_private = true;
    assertStringIncludes(JSON.stringify(await confirmed(ROOT, "ru-RU")), PROJECT_TEXTS.ru.privateChildren);
    assertEquals(writes.length, count, "Refused calls must not mutate the tree");

    readFailed = true;
    assertStringIncludes(JSON.stringify(await confirmed(ROOT)), PROJECT_TEXTS.en.failed);
    assertEquals(writes.length, count);
  } finally {
    globalThis.fetch = originalFetch;
    if (previous.MCP_CONFIRM_SECRET === undefined) Deno.env.delete("MCP_CONFIRM_SECRET");
    else Deno.env.set("MCP_CONFIRM_SECRET", previous.MCP_CONFIRM_SECRET);
  }
});

Deno.test("project dictionaries have matching non-empty keys and unknown languages use English", () => {
  assertEquals(Object.keys(PROJECT_TEXTS).sort(), [...NOTICE_LANGS].sort());
  for (const dictionary of Object.values(PROJECT_TEXTS)) {
    assertEquals(Object.keys(dictionary).sort(), Object.keys(PROJECT_TEXTS.en).sort());
    assert(Object.values(dictionary).every((value) => value.trim().length > 0));
  }
  assertEquals(projectTexts("zz-ZZ"), PROJECT_TEXTS.en);
  assertEquals(projectTexts("ru-RU, en;q=0.9"), PROJECT_TEXTS.ru);
});

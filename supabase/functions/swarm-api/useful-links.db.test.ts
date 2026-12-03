import { assert, assertEquals } from "@std/assert";
import { Client } from "postgres";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { handleUsefulLinkRoutes } from "./useful-links.ts";
import { handleQuickSearchRoutes } from "./quick-search.ts";
import { matchEntries } from "../_shared/search.ts";

const WS = "t_useful_links";
const OTHER = "t_useful_links_other";
const OWNER = 900_641;
const COLLEAGUE = 900_642;
const embedding = Array.from({ length: 1536 }, (_, i) => i === 0 ? 1 : 0);

Deno.test("useful links: save, categories, workspace/author access and shared web/MCP search", async () => {
  const base = Deno.env.get("SUPABASE_URL");
  const key = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  assert(base && key, "Use scripts/with-local-db for the remote test stand");
  const supabase = createClient(base, key);
  const db = new Client(Deno.env.get("SUPABASE_DB_URL") ?? "postgresql://postgres:postgres@127.0.0.1:54322/postgres");
  await db.connect();
  const cleanup = async () => {
    await db.queryArray`delete from entries where group_id in (${WS}, ${OTHER})`;
    await db.queryArray`delete from app_settings where starts_with(key, ${
      "useful-link-category:" + WS + ":"
    }) or starts_with(key, ${"useful-link-category:" + OTHER + ":"})`;
    await db.queryArray`delete from allowed_users where telegram_id in (${OWNER}, ${COLLEAGUE})`;
    await db.queryArray`delete from workspaces where id in (${WS}, ${OTHER})`;
  };
  const call = async (path: string, method = "GET", body?: unknown, user = OWNER, group = WS) => {
    const request = new Request(`https://api.test${path}`, {
      method,
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const response = await handleUsefulLinkRoutes(
      {
        supabase,
        telegramId: user,
        groupId: group,
        origin: "https://web.test",
        resolveNames: () => Promise.resolve(new Map([[OWNER, "Test author"]])),
        embed: () => Promise.resolve(embedding),
        preview: () => Promise.resolve(null),
      },
      request,
      new URL(request.url).pathname,
    );
    assert(response);
    return response;
  };
  const search = (group = WS) =>
    matchEntries(supabase, embedding, {
      groupId: group,
      requestingUserId: OWNER,
      queryText: "Telemetryatlas",
      limit: 20,
    });
  try {
    await cleanup();
    for (const id of [WS, OTHER]) await db.queryArray`insert into workspaces (id,name) values (${id}, ${id})`;
    for (const id of [OWNER, COLLEAGUE]) {
      await db.queryArray`insert into allowed_users (telegram_id, username, added_by, group_id) values (${id}, ${
        "test" + id
      }, 0, ${WS})`;
    }
    const cats = await (await call("/useful-links/categories")).json();
    assertEquals(cats.map((c: { id: string }) => c.id), ["technical", "dodo-is", "external", "other"]);
    const categoryResponse = await call("/useful-links/categories", "POST", { name: "Operations" });
    assertEquals(categoryResponse.status, 201);
    const category = await categoryResponse.json();
    assert((await (await call("/useful-links/categories")).json()).some((c: { id: string }) => c.id === category.id));
    assertEquals((await call("/useful-links/categories", "POST", { name: "operations" })).status, 409);
    const otherCats = await (await call("/useful-links/categories", "GET", undefined, OWNER, OTHER)).json();
    assert(!otherCats.some((c: { id: string }) => c.id === category.id));
    const input = {
      title: "Telemetryatlas dashboard",
      url: "https://example.com/reports/month",
      description: "Delivery health",
      category_id: category.id,
      owner_id: COLLEAGUE,
    };
    assertEquals((await call("/useful-links", "POST", input, OWNER, OTHER)).status, 400);
    assertEquals((await call("/useful-links", "POST", { ...input, url: "javascript:alert(1)" })).status, 400);
    const createdResponse = await call("/useful-links", "POST", input);
    assertEquals(createdResponse.status, 201, await createdResponse.clone().text());
    const created = await createdResponse.json();
    assertEquals(created.title, input.title);
    assertEquals(created.can_manage, true);
    assertEquals(created.owner_name, "Test author");
    await db.queryArray`insert into entries (content,source,entry_type,added_by,group_id,is_private,owner_id,metadata)
      values ('Incomplete import', 'useful-link', 'note', 'test', ${WS}, false, ${OWNER}, '{}'::jsonb)`;
    assertEquals((await (await call("/useful-links")).json()).links.length, 1);
    const listed = await (await call("/useful-links?q=Delivery")).json();
    assertEquals(listed.links.map((r: { id: string }) => r.id), [created.id]);
    assertEquals((await (await call("/useful-links?q=example.com")).json()).links.length, 1);
    assertEquals((await (await call("/useful-links?category=other")).json()).links.length, 0);
    assertEquals((await (await call("/useful-links", "GET", undefined, COLLEAGUE)).json()).links[0].can_manage, false);
    assertEquals((await (await call("/useful-links", "GET", undefined, OWNER, OTHER)).json()).links.length, 0);
    assertEquals((await call(`/useful-links/${created.id}`, "PATCH", input, COLLEAGUE)).status, 403);
    assertEquals((await call(`/useful-links/${created.id}`, "DELETE", undefined, COLLEAGUE)).status, 403);
    assertEquals((await call(`/useful-links/${created.id}`, "DELETE", undefined, OWNER, OTHER)).status, 404);
    const matched = await search();
    const hit = matched.find((r) => r.id === created.id);
    assert(hit);
    assert(hit.content.includes(input.url) && hit.content.includes("Operations"));
    assert(!(await search(OTHER)).some((r) => r.id === created.id));
    const quick = await handleQuickSearchRoutes(
      { supabase, groupId: WS, telegramId: OWNER, origin: "" },
      new Request("https://api.test/search/quick?q=Telemetryatlas"),
      "/search/quick",
    );
    assert(quick);
    assert((await quick.json()).notes.some((r: { id: string }) => r.id === created.id));
    assertEquals(
      (await call(`/useful-links/${created.id}`, "PATCH", {
        ...input,
        title: "Telemetryatlas updated",
        category_id: "technical",
      })).status,
      200,
    );
    const updated = (await search()).find((r) => r.id === created.id);
    assert(updated?.content.includes("Техническое состояние"));
    assertEquals((await call(`/useful-links/${created.id}`, "DELETE")).status, 200);
    assertEquals((await (await call("/useful-links")).json()).links.length, 0);
    assert(!(await search()).some((r) => r.id === created.id));
    assertEquals((await call(`/useful-links/${created.id}`, "PATCH", input)).status, 404);
  } finally {
    await cleanup();
    await db.end();
  }
});

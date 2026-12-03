// Browser transport over stdin/stdout: real route handlers and the documented remote test DB.
// No HTTP stand, production credentials or production rows are used.
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { Client } from "postgres";
import { Buffer } from "node:buffer";
import { handleUsefulLinkRoutes } from "../functions/swarm-api/useful-links.ts";

const GROUP = "t_useful_links_screen";
const OWNER = 900_643;
const dbUrl = Deno.env.get("SUPABASE_DB_URL") ?? "";
if (!/^postgres(ql)?:\/\/[^/]+@127\.0\.0\.1:54322\//.test(dbUrl)) throw new Error("Test DB tunnel required");
const db = new Client(dbUrl);
await db.connect();
const supabase = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
const ctx = {
  supabase, groupId: GROUP, telegramId: OWNER, origin: "https://swarm-team.app",
  embed: () => Promise.resolve(Array.from({ length: 1536 }, (_, i) => i === 0 ? 1 : 0)),
  resolveNames: () => Promise.resolve(new Map([[OWNER, "Тестовый автор"]])),
};
const write = (value: unknown) => console.log(JSON.stringify(value));
async function cleanup() {
  await db.queryArray`delete from entries where group_id = ${GROUP}`;
  await db.queryArray`delete from app_settings where starts_with(key, ${"useful-link-category:" + GROUP + ":"})`;
  await db.queryArray`delete from allowed_users where telegram_id = ${OWNER}`;
  await db.queryArray`delete from workspaces where id = ${GROUP}`;
}
try {
  await cleanup();
  await db.queryArray`insert into workspaces (id,name) values (${GROUP}, 'Resource screen test')`;
  await db.queryArray`insert into allowed_users (telegram_id,username,added_by,group_id) values (${OWNER}, 'test_resource_screen', 0, ${GROUP})`;
  for (const item of [
    { title: "Рабочие дашборды", url: "https://github.com/linkwarden/linkwarden", description: "Пример ресурса с публичным превью", category_id: "external" },
    { title: "Показатели доставки", url: "https://dashboards.example/delivery", description: "Сводка по ресторанам и скорости доставки", category_id: "technical" },
    { title: "Додо ИС — рабочий кабинет", url: "https://dodopizza.info", description: "Доступ к операционным показателям", category_id: "dodo-is" },
  ]) {
    const response = await handleUsefulLinkRoutes(ctx, new Request("https://api.test/useful-links", { method: "POST", body: JSON.stringify(item) }), "/useful-links");
    if (response?.status !== 201) throw new Error("Screen fixture seed failed");
  }
  write({ ready: true });
  let pending = "";
  for await (const chunk of Deno.stdin.readable.pipeThrough(new TextDecoderStream())) {
    pending += chunk;
    while (pending.includes("\n")) {
      const index = pending.indexOf("\n");
      const line = pending.slice(0, index);
      pending = pending.slice(index + 1);
      if (!line) continue;
      const call = JSON.parse(line);
      try {
        const url = new URL(call.url);
        const response = await handleUsefulLinkRoutes(ctx, new Request(url, {
          method: call.method, ...(call.body ? { body: call.body } : {}),
        }), url.pathname.replace(/^\/api/, ""));
        if (!response) throw new Error("Unknown screen route");
        const bytes = new Uint8Array(await response.arrayBuffer());
        write({ id: call.id, status: response.status, type: response.headers.get("Content-Type"), body: Buffer.from(bytes).toString("base64") });
      } catch { write({ id: call.id, status: 500, type: "application/json", body: '{"error":"test_transport_failed"}' }); }
    }
  }
} finally { await cleanup(); await db.end(); }

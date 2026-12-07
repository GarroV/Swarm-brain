import { assert, assertEquals } from "@std/assert";
import { createClient } from "@supabase/supabase-js";
import { parseCreateTaskCommand, parseTaskComment } from "../lib/intent.ts";
import { exactCountry } from "../../_shared/countries.ts";

for (const key of ["SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY"]) {
  if (!Deno.env.get(key)) throw new Error(`Set ${key} through scripts/with-local-db`);
}
Deno.env.set("TELEGRAM_BOT_TOKEN", "synthetic-forward-test-token");
const { FWD_WAIT, handleForwardForTask, handleTaskComment } = await import("./forward-task.ts");
const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);

Deno.test("forwarded task: country comment survives both updates, restricted markets and a repeated forward", async () => {
  const workspace = `qa-forward-${crypto.randomUUID()}`;
  const actor = 8_000_000_000 + crypto.getRandomValues(new Uint32Array(1))[0];
  const originalFetch = globalThis.fetch;
  const sent: unknown[] = [];
  try {
    const space = await sb.from("workspaces").insert({
      id: workspace,
      name: "Forward country fixture",
      allowed_markets: ["SI", "HU"],
    });
    if (space.error) throw space.error;
    const user = await sb.from("allowed_users").insert({ telegram_id: actor, group_id: workspace, added_by: actor });
    if (user.error) throw user.error;
    globalThis.fetch = async (input, init) => {
      const request = input instanceof Request ? input : new Request(input, init);
      const url = new URL(request.url);
      if (url.hostname === "api.telegram.org") {
        assertEquals(url.pathname, "/botsynthetic-forward-test-token/sendMessage");
        sent.push(await request.json());
        return Response.json({ ok: true, result: { message_id: sent.length } });
      }
      assertEquals(url.host, new URL(Deno.env.get("SUPABASE_URL")!).host);
      return originalFetch(input, init);
    };
    for (
      const [command, expected] of [
        ["создай задачу в Словению", ["SI"]],
        ["создай задачу по HU", ["HU"]],
        ["создай задачу в Сербию", []],
        ["создай задачу в Гондор", []],
      ] as const
    ) {
      const comment = parseTaskComment(command);
      assert(comment);
      let fallbackCalls = 0;
      const waiting = handleTaskComment(actor, comment.countryHint, () => {
        fallbackCalls++;
        return Promise.resolve();
      });
      for (let attempt = 0; attempt < 50; attempt++) {
        const { data } = await sb.from("sessions").select("action").eq("chat_id", actor).maybeSingle();
        if (data?.action === FWD_WAIT) break;
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      const message = {
        chat: { id: actor },
        forward_origin: { type: "hidden_user", sender_user_name: "Synthetic sender" },
      };
      const forwarded = await Promise.all([
        handleForwardForTask(actor, actor, workspace, message, "Synthetic forwarded title\nComplete body", FWD_WAIT),
        handleForwardForTask(actor, actor, workspace, message, "Synthetic forwarded title\nComplete body", FWD_WAIT),
      ]);
      await waiting;
      assertEquals(fallbackCalls, 0);
      assertEquals(forwarded.filter(Boolean).length, 1);
      const { data: tasks, error } = await sb.from("tasks").select(
        "title,description,countries,due_date,assignee_telegram_ids",
      )
        .eq("group_id", workspace);
      if (error) throw error;
      assertEquals(tasks?.length, 1);
      const task = tasks![0];
      assertEquals(task.title, "Synthetic forwarded title");
      assertEquals(task.countries, [...expected]);
      assert(task.due_date !== null);
      assertEquals(task.assignee_telegram_ids.map(Number), [actor]);
      assert(task.description.includes("Synthetic sender"));
      assert(task.description.includes("Complete body"));
      const removed = await sb.from("tasks").delete().eq("group_id", workspace);
      if (removed.error) throw removed.error;
    }
    assertEquals(sent.length, 8);
    for (
      const command of [
        "создай задачу по проверке меню",
        "добавь задачу в Jira",
        "создай задачу по Сербии проверить договор",
      ]
    ) {
      const comment = parseTaskComment(command);
      assert(comment?.countryHint);
      assertEquals(exactCountry(comment.countryHint), null);
      const original = parseCreateTaskCommand(command);
      assert(original);
      let fallbackTitle: string | null = null;
      await handleTaskComment(actor, comment.countryHint, () => {
        fallbackTitle = original.title;
        return Promise.resolve();
      });
      assertEquals(fallbackTitle, original.title);
      const session = await sb.from("sessions").select("context").eq("chat_id", actor).maybeSingle();
      assertEquals(session.data, null);
    }
    assertEquals(sent.length, 8);
  } finally {
    globalThis.fetch = originalFetch;
    await sb.from("sessions").delete().eq("chat_id", actor);
    await sb.from("tasks").delete().eq("group_id", workspace);
    await sb.from("people").delete().eq("group_id", workspace);
    await sb.from("allowed_users").delete().eq("telegram_id", actor).eq("group_id", workspace);
    await sb.from("workspaces").delete().eq("id", workspace);
  }
});

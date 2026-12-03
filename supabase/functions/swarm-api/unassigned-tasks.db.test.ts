import { assert, assertEquals } from "@std/assert";
import { createClient } from "@supabase/supabase-js";
import { createTask, listTasksWithTotal } from "../_shared/tasks/db.ts";
import { toolGetTasks } from "../swarm-mcp/tasks/tools.ts";
import { handleBoardRoutes } from "./board.ts";

for (const name of ["SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY"]) {
  if (!Deno.env.get(name)) throw new Error(`Missing ${name}: use scripts/with-local-db`);
}
const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);

Deno.test("unassigned tasks: two members see the same shared task in personal lists, board and MCP", async () => {
  const ws = `qa-shared-${crypto.randomUUID()}`;
  const foreign = `${ws}-other`;
  const a = 2_000_000_000 + crypto.getRandomValues(new Uint32Array(1))[0];
  const b = a + 1;
  const today = new Date().toISOString().slice(0, 10);
  const ok = async (query: PromiseLike<{ error: { message: string } | null }>) => {
    const { error } = await query;
    if (error) throw new Error(error.message);
  };
  try {
    await ok(sb.from("workspaces").insert([{ id: ws, name: ws }, { id: foreign, name: foreign }]));
    await ok(
      sb.from("allowed_users").insert([a, b].map((id) => ({
        telegram_id: id,
        group_id: ws,
        added_by: a,
        is_admin: false,
      }))),
    );
    const { data: project, error } = await sb.from("projects").insert({
      group_id: ws,
      name: "Private project",
      created_by: a,
      is_private: true,
    }).select("id").single();
    if (error) throw new Error(error.message);
    const common = await createTask({
      title: "QA shared unassigned",
      confirmed: true,
      created_by_telegram_id: a,
      due_date: today,
      countries: ["RS"],
    }, ws);
    assertEquals(common.assignee_telegram_ids, []);
    assertEquals(common.assignees, []);
    const assigned = await createTask({
      title: "QA assigned to A",
      confirmed: true,
      created_by_telegram_id: a,
      assignees: ["A"],
      assignee_telegram_ids: [a],
      due_date: today,
    }, ws);
    const account = await sb.from("allowed_users").select("id").eq("telegram_id", b).single();
    if (account.error) throw new Error(account.error.message);
    const person = await sb.from("people").upsert({
      group_id: ws,
      display_name: "B",
      source: "account",
      account_id: account.data.id,
    }, { onConflict: "account_id" }).select("id").single();
    if (person.error) throw new Error(person.error.message);
    const coassigned = await createTask({
      title: "QA coassigned to B",
      confirmed: true,
      assignees: ["A"],
      assignee_telegram_ids: [a],
      coassignee_person_ids: [person.data.id],
      due_date: today,
    }, ws);
    assertEquals(coassigned.coassignee_telegram_ids, [b]);
    const privateTask = await createTask({
      title: "QA private project task",
      confirmed: true,
      project_id: project.id,
      due_date: today,
    }, ws);
    const outside = await createTask({ title: "QA other workspace", confirmed: true, due_date: today }, foreign);
    for (const viewer of [a, b]) {
      // This is the personal query used by GET /tasks?mine=true and recorder boards.
      const options = { telegramId: viewer, viewerId: viewer, confirmed: true };
      const { tasks, total } = await listTasksWithTotal(options, ws);
      assert(tasks.some((t) => t.id === common.id), "Shared task missing from personal list");
      assertEquals(tasks.some((t) => t.id === assigned.id), viewer === a);
      assert(tasks.some((t) => t.id === coassigned.id));
      assertEquals(tasks.some((t) => t.id === privateTask.id), viewer === a);
      assert(!tasks.some((t) => t.id === outside.id));
      assertEquals(total, viewer === a ? 4 : 2);
      const delta = await listTasksWithTotal({ ...options, updatedAfter: "2000-01-01T00:00:00Z" }, ws);
      assertEquals(delta.tasks.map((t) => t.id).sort(), tasks.map((t) => t.id).sort());
      const future = await listTasksWithTotal({ ...options, updatedAfter: "2100-01-01T00:00:00Z" }, ws);
      assertEquals(future.tasks, []);

      const response = await handleBoardRoutes(
        {
          supabase: sb,
          telegramId: viewer,
          groupId: ws,
          isDemo: false,
          origin: "",
        },
        new Request(`https://test.invalid/board/today?date=${today}`),
        "/board/today",
      );
      assert(response);
      assertEquals(response.status, 200);
      const board = await response.json();
      assert(board.tasks.some((t: { id: string }) => t.id === common.id), "Shared task missing from board");
      assert(!board.tasks.some((t: { id: string }) => t.id === outside.id));
      assertEquals(board.tasks.some((t: { id: string }) => t.id === privateTask.id), viewer === a);

      const mcp = await toolGetTasks({ requesting_user_id: viewer });
      assert(mcp.includes(common.title), "Shared task missing from MCP");
      assert(!mcp.includes(outside.title));
      assertEquals(mcp.includes(privateTask.title), viewer === a);
    }
    // A scoped personal query must not quietly become an all-workspace query.
    const { tasks } = await listTasksWithTotal({ telegramId: b, viewerId: b, assigneeText: "A" }, ws);
    assertEquals(tasks.map((t) => t.id), [coassigned.id]);
  } finally {
    await ok(sb.from("tasks").delete().in("group_id", [ws, foreign]));
    await ok(sb.from("projects").delete().eq("group_id", ws));
    await ok(sb.from("allowed_users").delete().in("telegram_id", [a, b]));
    await ok(sb.from("workspaces").delete().in("id", [ws, foreign]));
  }
});

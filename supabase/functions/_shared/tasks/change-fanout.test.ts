// Запуск: deno test supabase/functions/_shared/tasks/change-fanout.test.ts
import { assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { draftChangeNotifications, type TaskChange } from "./change-fanout.ts";
import { newAssignees } from "./notify.ts";

const change = (over: Partial<TaskChange> = {}): TaskChange => ({
  taskId: "t1",
  groupId: "g",
  before: { status: "open", assignee_telegram_ids: [1], created_by_telegram_id: 9 },
  patch: {},
  actorTelegramId: 50,
  ...over,
});
const view = (c: TaskChange, subs = [] as Parameters<typeof draftChangeNotifications>[1]) =>
  draftChangeNotifications(c, subs).map((d) => `${d.type}:${d.recipient_telegram_id}`);

Deno.test("newAssignees: только добавленные, без назначавшего", () => {
  assertEquals(newAssignees([1], [1, 2, 50, 2], 50), [2]);
  assertEquals(newAssignees(null, [3], undefined), [3]);
});

Deno.test("назначение: уведомляется только новый исполнитель", () => {
  assertEquals(view(change({ patch: { assignee_telegram_ids: [1, 2] } })), ["task_assigned:2"]);
});

Deno.test("назначил сам себя — уведомления нет", () => {
  assertEquals(view(change({ patch: { assignee_telegram_ids: [1, 50] } })), []);
});

Deno.test("закрытие: исполнители и создатель, но не автор", () => {
  assertEquals(view(change({ patch: { status: "done" }, actorTelegramId: 1 })), ["task_status_changed:9"]);
  assertEquals(view(change({ patch: { status: "done" } })), ["task_status_changed:1", "task_status_changed:9"]);
});

Deno.test("прочие смены статуса и тот же статус — тишина", () => {
  assertEquals(view(change({ patch: { status: "in_progress" } })), []);
  const done = { status: "done", assignee_telegram_ids: [1], created_by_telegram_id: 9 };
  assertEquals(view(change({ before: done, patch: { status: "done" } })), []);
});

Deno.test("отписавшийся от задачи закрытие не получает", () => {
  assertEquals(
    view(change({ patch: { status: "done" } }), [{ telegram_id: 1, state: "muted" }]),
    ["task_status_changed:9"],
  );
});

Deno.test("назначили и закрыли одним патчем — назначенному одна строка", () => {
  assertEquals(
    view(change({ patch: { status: "done", assignee_telegram_ids: [1, 2] } })),
    ["task_assigned:2", "task_status_changed:1", "task_status_changed:9"],
  );
});

// Запуск: deno test supabase/functions/_shared/tasks/change-fanout.test.ts
import { assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { draftChangeNotifications, type TaskChange } from "./change-fanout.ts";
import { newAssignees } from "./notify.ts";

const change = (over: Partial<TaskChange> = {}): TaskChange => ({
  taskId: "t1",
  groupId: "g",
  projectId: null,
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

import { onlyProjectViewers } from "./change-fanout.ts";
import { loadNotificationFeed } from "../notifications/feed.ts";

Deno.test("приватный проект: член пространства без доступа строку не получает", async () => {
  Deno.env.set("SUPABASE_URL", "http://localhost");
  Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "x");
  const vis = (hidden: string[]) => () => Promise.resolve({ hidden, known: new Set(["p1"]) });
  const rows = [{ recipient_telegram_id: 1 }, { recipient_telegram_id: 2 }];
  const loader = (_g: string | undefined, id: number) => vis(id === 2 ? ["p1"] : [])();
  assertEquals(await onlyProjectViewers(rows, { groupId: "g", projectId: "p1" }, loader), [{
    recipient_telegram_id: 1,
  }]);
  assertEquals(await onlyProjectViewers(rows, { groupId: "g", projectId: null }, loader), rows);
  let failed = false;
  try {
    await onlyProjectViewers(rows, { groupId: "g", projectId: "p1" }, () => Promise.reject(new Error("db")));
  } catch {
    failed = true;
  }
  assertEquals(failed, true); // сбой проверки наверх; notifyTaskChange его ловит и не пишет ничего
});

Deno.test("лента: задача, перенесённая в скрытый проект, из ленты уходит", async () => {
  const row = (id: string, project_id: string | null) => ({
    id,
    type: "task_assigned",
    task_id: id,
    comment_id: null,
    actor_telegram_id: 5,
    read_at: null,
    created_at: "2026-12-31",
    payload: null,
    tasks: { title: "T", project_id },
    task_comments: null,
  });
  const db = {
    from: () => {
      const q: Record<string, unknown> = {};
      for (const m of ["select", "eq", "or", "order"]) q[m] = () => q;
      q.limit = () => Promise.resolve({ data: [row("a", "p1"), row("b", null)], error: null });
      return q;
    },
  } as never;
  const r = await loadNotificationFeed(
    db,
    2,
    30,
    "g",
    () => Promise.resolve({ hidden: ["p1"], known: new Set(["p1"]) }),
  );
  assertEquals(r.ok && r.rows.map((x) => x.id), ["b"]);
  const bad = await loadNotificationFeed(db, 2, 30, "g", () => Promise.reject(new Error("db")));
  assertEquals(bad.ok, false);
});

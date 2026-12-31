import type { SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2";
import { commentRecipients, isStatusNotifyTarget, newAssignees, type NotifiableTask } from "./notify.ts";
import { loadSubscribers } from "./comment-fanout.ts";
import { onlyWorkspaceMembers } from "./recipients-scope.ts";
import type { ProjectVisibility } from "./project-visibility.ts";

// Колокольчик о смене задачи: «тебя назначили» и «задачу закрыли» (беклог #213). Вызывается
// из `updateTask` (_shared/tasks/db.ts) — через неё ходят веб, бот и MCP, поэтому все
// поверхности уведомляют одинаково. Только строка в ленте, пуша в бота нет: сообщение
// человеку идёт отдельным решением владельца.
//
// Правило «кому» — чистые функции в ./notify.ts; здесь загрузка подписок, членство в
// воркспейсе и запись. Best-effort: задача к этому моменту уже сохранена, сбой рассылки её не роняет.

export type TaskChange = {
  taskId: string;
  groupId: string | null;
  /** Проект задачи после правки (из патча, иначе из снимка): от него зависит, кто её видит. */
  projectId: string | null;
  /** Состояние до правки (снимок). */
  before: NotifiableTask & { status: string };
  /** Патч, который записан. */
  patch: Record<string, unknown>;
  actorTelegramId: number | null;
};

export type NotificationDraft = {
  recipient_telegram_id: number;
  group_id: string | null;
  type: "task_assigned" | "task_status_changed";
  task_id: string;
  actor_telegram_id: number | null;
  payload: Record<string, unknown> | null;
};

/** Чистая часть: из изменения и круга подписчиков — что записать в ленту. */
export function draftChangeNotifications(
  change: TaskChange,
  subscribers: Parameters<typeof commentRecipients>[2] = [],
): NotificationDraft[] {
  const { before, patch, actorTelegramId } = change;
  const base = { group_id: change.groupId, task_id: change.taskId, actor_telegram_id: actorTelegramId };
  const out: NotificationDraft[] = [];

  const afterAssignees = "assignee_telegram_ids" in patch
    ? (patch.assignee_telegram_ids as number[] | null)
    : before.assignee_telegram_ids;
  const assigned = newAssignees(before.assignee_telegram_ids, afterAssignees, actorTelegramId);
  for (const id of assigned) {
    out.push({ ...base, recipient_telegram_id: id, type: "task_assigned", payload: null });
  }

  const nextStatus = patch.status;
  if (typeof nextStatus === "string" && nextStatus !== before.status && isStatusNotifyTarget(nextStatus)) {
    const task: NotifiableTask = {
      assignee_telegram_ids: afterAssignees,
      created_by_telegram_id: before.created_by_telegram_id,
    };
    // Только что назначенному «тебя назначили» уже есть — вторая строка о том же ходе лишняя.
    for (const id of commentRecipients(task, actorTelegramId ?? 0, subscribers)) {
      if (assigned.includes(id)) continue;
      out.push({ ...base, recipient_telegram_id: id, type: "task_status_changed", payload: { status: nextStatus } });
    }
  }
  return out;
}

type LoadVisibility = (groupId: string | undefined, viewerId: number) => Promise<ProjectVisibility>;

// Тест подменяет загрузку: настоящая ходит в базу собственным клиентом.
const defaultLoadVisibility: LoadVisibility = async (groupId, viewerId) =>
  (await import("./project-visibility.ts")).loadProjectVisibility(groupId, viewerId);

/**
 * Оставляет получателей, которым задача видна по её проекту (уведомления учитывают видимость
 * приватных проектов). Сбой проверки — никого: лучше без уведомления, чем показать чужую задачу.
 */
export async function onlyProjectViewers<T extends { recipient_telegram_id: number }>(
  rows: T[],
  change: Pick<TaskChange, "groupId" | "projectId">,
  loadVisibility: LoadVisibility = defaultLoadVisibility,
): Promise<T[]> {
  if (!change.projectId) return rows;
  const { projectVisible } = await import("./project-visibility.ts");
  const out: T[] = [];
  for (const r of rows) {
    const v = await loadVisibility(change.groupId ?? undefined, r.recipient_telegram_id);
    if (projectVisible(change.projectId, v)) out.push(r);
  }
  return out;
}

export async function notifyTaskChange(
  supabase: SupabaseClient,
  change: TaskChange,
  loadVisibility: LoadVisibility = defaultLoadVisibility,
): Promise<void> {
  try {
    const wantsStatus = isStatusNotifyTarget(change.patch.status) && change.patch.status !== change.before.status;
    const subscribers = wantsStatus ? await loadSubscribers(supabase, change.taskId) : [];
    const drafts = draftChangeNotifications(change, subscribers);
    if (drafts.length === 0) return;
    const members = new Set(
      await onlyWorkspaceMembers(supabase, change.groupId, drafts.map((d) => d.recipient_telegram_id)),
    );
    const rows = await onlyProjectViewers(
      drafts.filter((d) => members.has(d.recipient_telegram_id)),
      change,
      loadVisibility,
    );
    if (rows.length === 0) return;
    const { error } = await supabase.from("notifications").insert(rows);
    if (error) console.error("task change notifications insert failed:", error);
  } catch (e) {
    console.error("task change notifications failed:", e);
  }
}

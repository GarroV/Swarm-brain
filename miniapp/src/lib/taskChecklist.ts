import type { ChecklistItem } from "@/types";

// Чеклист задачи — чистые операции над списком (GarroV/backlog#1420). Сервер: `_shared/tasks/checklist.ts`.
// Каждая операция возвращает НОВЫЙ список, исходный не меняется.

/** Лимит пунктов — как на сервере (CHECKLIST_MAX). */
export const CHECKLIST_MAX = 50;

/** Свежий пункт; id генерирует вызывающий (crypto.randomUUID без дефисов в тесте не нужен). */
export function newItem(id: string): ChecklistItem {
  return { id, title: "", done: false, due_date: null };
}

export function addItem(items: readonly ChecklistItem[], id: string): ChecklistItem[] {
  return items.length >= CHECKLIST_MAX ? [...items] : [...items, newItem(id)];
}

export function patchItem(
  items: readonly ChecklistItem[],
  id: string,
  patch: Partial<Pick<ChecklistItem, "title" | "done" | "due_date">>,
): ChecklistItem[] {
  return items.map((it) => (it.id === id ? { ...it, ...patch } : it));
}

export function removeItem(items: readonly ChecklistItem[], id: string): ChecklistItem[] {
  return items.filter((it) => it.id !== id);
}

/** Сколько сделано из скольких: пустые (ещё без названия) пункты не считаются. */
export function progress(items: readonly ChecklistItem[]): { done: number; total: number } {
  const real = items.filter((it) => it.title.trim() !== "");
  return { done: real.filter((it) => it.done).length, total: real.length };
}

/** Просрочен ли пункт: срок раньше `today` (ГГГГ-ММ-ДД) и пункт не сделан. */
export function isOverdue(item: ChecklistItem, today: string): boolean {
  return !item.done && item.due_date !== null && item.due_date < today;
}

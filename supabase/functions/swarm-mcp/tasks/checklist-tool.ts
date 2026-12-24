// Чеклист задачи для MCP-инструментов (GarroV/backlog#1420): разбор аргумента update_task и строка
// прогресса в выдаче get_tasks. Схема пункта и лимиты — `_shared/tasks/checklist.ts`.
import { type ChecklistItem, parseChecklist } from "../../_shared/tasks/checklist.ts";

/** Описание аргумента `checklist` для inputSchema (один источник для update_task). */
export const CHECKLIST_ARG_SCHEMA = {
  type: "array",
  maxItems: 50,
  items: {
    type: "object",
    properties: {
      id: { type: "string", description: "id существующего пункта (из прошлой выдачи); без него создаётся новый" },
      title: { type: "string" },
      done: { type: "boolean" },
      due_date: { type: ["string", "null"], description: "YYYY-MM-DD или null" },
    },
    required: ["title"],
  },
  description:
    "Чеклист задачи — ПОЛНЫЙ новый список пунктов (заменяет прежний); [] — убрать чеклист. Пункт — не подзадача: название, галочка done и свой срок.",
} as const;

const newId = () => `c${crypto.randomUUID().replaceAll("-", "").slice(0, 12)}`;

/** Разбирает аргумент: пунктам без id выдаёт новый, дальше — общая проверка схемы. */
export function checklistFromArgs(raw: unknown): { ok: true; items: ChecklistItem[] } | { ok: false; error: string } {
  if (!Array.isArray(raw)) return { ok: false, error: "checklist — массив пунктов {title, done?, due_date?, id?}" };
  const withIds = raw.map((r) =>
    r && typeof r === "object" && !Array.isArray(r) && (r as { id?: unknown }).id === undefined
      ? { ...(r as Record<string, unknown>), id: newId() }
      : r
  );
  try {
    return { ok: true, items: parseChecklist(withIds) };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}

/** « | чеклист: 3 из 5» для строки задачи; пусто, если пунктов нет. Пункты без названия не считаются. */
export function checklistLine(items: unknown): string {
  if (!Array.isArray(items) || items.length === 0) return "";
  const real = (items as Array<{ title?: unknown; done?: unknown }>).filter((i) =>
    typeof i.title === "string" && i.title.trim()
  );
  if (real.length === 0) return "";
  return ` | чеклист: ${real.filter((i) => i.done === true).length} из ${real.length}`;
}

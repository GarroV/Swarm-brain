// Списочные поля тела задачи — ссылки и чеклист: общий разбор для создания и правки (PATCH).
// Выделен из swarm-api/index.ts: там строки считаются (реестр размера), а полей станет больше.
import { parseChecklist } from "./checklist.ts";
import { parseLinks } from "./links.ts";
import type { TaskInput } from "./types.ts";

/**
 * Берёт из тела только присланные поля `links` и `checklist` и проверяет их. Не прислали поле —
 * его нет в результате, и PATCH не затрёт сохранённое. Негодное бросает с понятным текстом (→ 400).
 */
export function parseListFields(body: Record<string, unknown>): Pick<TaskInput, "links" | "checklist"> {
  const out: Pick<TaskInput, "links" | "checklist"> = {};
  if ("links" in body) out.links = parseLinks(body.links);
  if ("checklist" in body) out.checklist = parseChecklist(body.checklist);
  return out;
}

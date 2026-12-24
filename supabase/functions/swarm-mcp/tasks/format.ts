// Форматирование ответов MCP по задачам и доскам. Чистые функции без сети — здесь живёт всё,
// что агент читает глазами, поэтому оно тестируется отдельно от резолва и запросов (format.test.ts).
//
// Правило этого файла: ответ обязан говорить, ЧТО получилось, а не «✅ готово». Молчаливый
// успех дороже ошибки — агент докладывает владельцу неправду и уходит дальше (issue #201).

import { taskCountriesText } from "../../_shared/tasks/countries.ts";
import { checklistLine } from "./checklist-tool.ts";

export type ProjectTreeRow = {
  id: string;
  name: string;
  parent_id: string | null;
  task_count: number;
  backlog_count: number;
  sprint_group?: boolean;
};

// Группа спринта — тоже проект, но на доске «Проекты» её нет: без пометки агент искал бы её
// там и докладывал, что её не существует.
const line = (r: ProjectTreeRow, indent: string) =>
  `${indent}• ${r.name}${
    r.sprint_group ? " (группа спринта)" : ""
  } (id: ${r.id}) — задач: ${r.task_count}, в бэклоге: ${r.backlog_count}`;

/**
 * Дерево досок воркспейса: проект → его подпроекты (issue #198). Порядок верхнего уровня —
 * как пришёл из listProjects (created_at), подпроекты идут сразу за своим родителем.
 *
 * Подпроект с недоступным родителем (родитель закрыт тумблером-глазом и отфильтрован
 * `canViewProject`) печатается верхним уровнем: потерять его молча нельзя — задачи в нём
 * человеку видны, и агент должен уметь туда положить.
 */
export function formatProjectTree(rows: ProjectTreeRow[]): string {
  if (!rows.length) return "В воркспейсе нет проектов, доступных тебе.";

  const ids = new Set(rows.map((r) => r.id));
  const kidsOf = new Map<string, ProjectTreeRow[]>();
  const roots: ProjectTreeRow[] = [];
  for (const r of rows) {
    if (r.parent_id && ids.has(r.parent_id)) {
      const kids = kidsOf.get(r.parent_id) ?? [];
      kids.push(r);
      kidsOf.set(r.parent_id, kids);
    } else {
      roots.push(r);
    }
  }

  const out: string[] = [];
  for (const root of roots) {
    out.push(line(root, ""));
    for (const kid of kidsOf.get(root.id) ?? []) out.push(line(kid, "  "));
  }
  return out.join("\n");
}

/**
 * Проект под фильтр не нашёлся (issue #199). Раньше фильтр молча игнорировался и агент получал
 * ВСЮ доску, считая её содержимым проекта — «проект не найден» было неотличимо от «в проекте
 * столько задач». Поэтому здесь отказ, а не выдача.
 */
export function projectNotFoundMessage(name: string, available: string[]): string {
  const head = `Проект «${name}» не найден — фильтр НЕ применён, задачи не показаны.`;
  const tail = "Полное дерево проектов и подпроектов с id — инструмент get_projects.";
  if (!available.length) return `${head} В воркспейсе нет проектов, доступных тебе. ${tail}`;
  return `${head} Доступные проекты: ${available.join(", ")}. ${tail}`;
}

/**
 * Отказ get_tasks, когда списка (личной метки) с таким именем нет у пользователя (issue #886).
 * Раньше фильтр молча снимался и отдавалась вся доска: «показаны 30 из 237» читается как
 * содержимое запрошенного списка. Отказ — как у `project`: со списком доступных имён.
 */
export function labelNotFoundMessage(name: string, available: string[]): string {
  const head = `Список «${name}» не найден — фильтр НЕ применён, задачи не показаны.`;
  const tail = "Свои списки с id — инструмент list_task_labels. Имя нужно точное (регистр не важен).";
  if (!available.length) return `${head} У тебя пока нет списков. ${tail}`;
  return `${head} Твои списки: ${available.join(", ")}. ${tail}`;
}

/**
 * Строка задачи в выдаче get_tasks. `confirmed: false` помечается явно: такая задача не видна
 * НИГДЕ в вебе (`fetchTasks` всегда просит `confirmed=true`), и без пометки агент видит «open»
 * и считает, что задача на доске (issue #201).
 *
 * id печатается ПОЛНЫМ uuid (issue #275): выдача была текстом без id, а `get_task_comments` и
 * `add_task_comment` принимают только uuid — цепочка «увидел изменившуюся задачу → прочитал её
 * комментарии» была разорвана, и агенту оставалось угадывать. Не префикс: резолва по префиксу
 * нет, короткий id вернул бы «задача не найдена».
 */
export function formatTaskLine(t: {
  id?: string;
  status: string;
  title: string;
  assignees?: string[] | null;
  due_date?: string | null;
  /** Пинг (#622): день напоминания; reminded_at заполнен — пинг уже отправлен и сгорел. */
  remind_date?: string | null;
  reminded_at?: string | null;
  country?: string | null;
  countries?: string[] | null;
  confirmed?: boolean;
  /** Подзадача (#478): родитель — названием, если он в той же выдаче, иначе id. */
  parent_id?: string | null;
  parent_title?: string | null;
  /** Родитель: сколько подзадач закрыто из всех, что видны спрашивающему. */
  subtasks?: { done: number; total: number } | null;
  hidden_from_hub?: boolean | null;
  /** Чеклист (#1420): печатается прогресс «N из M». */
  checklist?: unknown;
  /** Проект задачи (issue #626): имя, «без проекта» или null — проект зрителю не виден. */
  project_label?: string | null;
}): string {
  const who = t.assignees?.join(", ") || "—";
  const project = t.project_label ? ` | проект: ${t.project_label}` : "";
  const id = t.id ? ` (id: ${t.id})` : "";
  const due = t.due_date ? ` | дедлайн: ${t.due_date}` : "";
  // Без пометки «отправлен» агент принял бы сгоревший пинг за ещё ждущий.
  const ping = t.remind_date ? ` | пинг: ${t.remind_date}${t.reminded_at ? " (отправлен)" : ""}` : "";
  const country = taskCountriesText(t) ? ` | ${taskCountriesText(t)}` : "";
  const pending = t.confirmed === false ? " ⏳ на проверке (в вебе не видна)" : "";
  const parent = t.parent_id
    ? `\n  ↳ подзадача задачи ${t.parent_title ? `«${t.parent_title}» (id: ${t.parent_id})` : t.parent_id}`
    : "";
  const checklist = checklistLine(t.checklist);
  const kids = t.subtasks?.total ? `\n  Подзадачи: ${t.subtasks.done} из ${t.subtasks.total} закрыто` : "";
  // Флаг печатается только включённым: в выдаче он редок, и строка «не скрыта» у каждой задачи
  // была бы шумом. Без пометки агент не узнал бы, почему задачи нет на хабе (issue #562).
  const hidden = t.hidden_from_hub === true ? " 🙈 скрыта с хаба" : "";
  return `• [${t.status}] ${t.title}${id}${pending}${hidden}\n  Исполнитель: ${who}${due}${ping}${country}${project}${checklist}${parent}${kids}`;
}

/**
 * Итог add_task. Дефолт — задача сразу на доске (решение владельца 2026-09-03), поэтому в
 * обычном пути про Telegram-бота не сказано ни слова: уводить человека в бота за подтверждением
 * своей же задачи — тупик, особенно для того, кто задачи в телеграме не ведёт.
 * Про бота говорим только когда задачу осознанно положили в очередь `confirmed: false` — там он
 * действительно единственный вход, очереди задач в вебе нет.
 */
export function addTaskOutcome(o: { id: string; confirmed: boolean; warning?: string }): string {
  const w = o.warning ?? "";
  if (o.confirmed) return `✅ Задача создана и уже на доске (id: ${o.id})${w}.`;
  return `✅ Задача создана, но ЖДЁТ ПОДТВЕРЖДЕНИЯ (id: ${o.id})${w}. ` +
    "В вебе её не видно — очередь «На проверке» есть только в Telegram-боте (/tasks → ⏳ На проверке). " +
    "Чтобы задача сразу попадала на доску, создавай её без confirmed: false.";
}
/** Комментарий-апдейт в выдаче get_recent_comments, уже с резолвленным автором. */
export type RecentCommentRow = {
  task_id: string;
  task_title: string;
  author: string;
  created_at: string;
  content: string;
};

/**
 * Свежие комментарии одной выдачей, сгруппированные по задаче (issue #276): дайджест читает
 * «что нового по задачам», а не плоскую ленту, поэтому задача печатается один раз с id — им
 * дотягиваются остальные комментарии через get_task_comments.
 *
 * `truncated` — читали с потолком и он сработал: об этом говорим ПРЯМО. Молча обрезанная выдача
 * неотличима от «больше ничего не было», и дайджест уходит владельцу с потерянными апдейтами.
 */
export function formatRecentComments(
  rows: RecentCommentRow[],
  opts: { sinceISO: string; truncated?: boolean },
): string {
  if (!rows.length) return `Новых комментариев с ${opts.sinceISO} нет.`;

  const byTask = new Map<string, RecentCommentRow[]>();
  for (const r of rows) {
    const list = byTask.get(r.task_id) ?? [];
    list.push(r);
    byTask.set(r.task_id, list);
  }

  const out: string[] = [];
  for (const [taskId, list] of byTask) {
    const lines = list.map((r) => `  [${r.created_at.slice(0, 16).replace("T", " ")}] ${r.author}: ${r.content}`);
    out.push(`• ${list[0].task_title} (id: ${taskId})\n${lines.join("\n")}`);
  }

  const head = `Комментарии с ${opts.sinceISO}: ${rows.length} в ${byTask.size} задачах.`;
  const tail = opts.truncated
    ? "\n\n⚠️ Выдача обрезана лимитом — свежих комментариев БОЛЬШЕ, чем показано. Подними limit или сузь since."
    : "";
  return `${head}\n\n${out.join("\n\n")}${tail}`;
}

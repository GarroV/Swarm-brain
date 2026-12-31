import { serverLocale } from "../../_shared/i18n/registry.ts";
import { sendInlineMessage } from "../lib/telegram.ts";
import type { Task } from "./types.ts";
import { taskCountriesText } from "../../_shared/tasks/countries.ts";
export { taskCountriesText };
import { recurrenceLabelRu } from "../../_shared/tasks/recurrence.ts";

export const STATUS_LABEL: Record<string, string> = {
  open: "📌",
  in_progress: "🔄",
  done: "✅",
  cancelled: "❌",
  draft: "📝",
};

function formatDue(due: string | null): string {
  if (!due) return "";
  const d = new Date(due + "T12:00:00");
  return `📅 до ${d.toLocaleDateString(serverLocale(), { day: "numeric", month: "long" })}`;
}

// Регулярная задача обязана быть видна ДО нажатия «Готово»: галочка её не закроет, а перенесёт
// на следующий раз, и без пометки человек жмёт кнопку с неверным ожиданием. Подпись — правило
// словами («каждые 2 недели: ср», «каждый 3-й понедельник месяца»), тем же модулем, что веб.
function formatRecur(task: Task): string {
  const label = recurrenceLabelRu(task);
  return label ? `🔁 ${label}` : "";
}

// Название задачи приходит от людей (в том числе из пересланного сообщения): без экранирования
// «<» в тексте ломает разбор HTML у Telegram, и карточка не доходит.
function escapeHtml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

export function formatTaskLine(task: Task): string {
  const country = taskCountriesText(task) ? `🌍 ${taskCountriesText(task)}` : "";
  const due = formatDue(task.due_date);
  const meta = [country, due, formatRecur(task)].filter(Boolean).join(" | ");
  return [`📌 <b>${escapeHtml(task.title)}</b>`, meta].filter(Boolean).join("\n");
}

export async function sendTaskCard(chatId: number, task: Task): Promise<void> {
  const who = task.assignees?.length ? `👤 ${task.assignees.join(", ")}` : "";
  const country = taskCountriesText(task) ? `🌍 ${taskCountriesText(task)}` : "";
  const due = formatDue(task.due_date);
  const meta = [who, country, due, formatRecur(task)].filter(Boolean).join(" | ");
  const text = [`📌 <b>${escapeHtml(task.title)}</b>`, meta].filter(Boolean).join("\n");

  await sendInlineMessage(chatId, text, [[
    { text: "✅ Завершить задачу", callback_data: `ts_${task.id}_done` },
  ], [
    { text: "🗑 Удалить", callback_data: `tdc_${task.id}` },
    { text: "📅 Дедлайн", callback_data: `tdate_${task.id}` },
  ]]);
}

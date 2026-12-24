// Чеклист задачи: разбор и проверка на входе (GarroV/backlog#1420).
//
// Пункт — название, галочка «сделано» и необязательный срок (ГГГГ-ММ-ДД). Это не подзадача:
// у пункта нет исполнителя, статуса и карточки. Хранится массивом в `tasks.checklist`.
// Чистая логика без сети: проверяется тестом, как `links.ts`.

/** Больше пятидесяти пунктов — это уже не чеклист, а проект. */
export const CHECKLIST_MAX = 50;
/** Название длиннее трёхсот знаков ломает строку; режем, но пункт не теряем. */
export const CHECKLIST_TITLE_MAX = 300;

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

export interface ChecklistItem {
  id: string;
  title: string;
  done: boolean;
  due_date: string | null;
}

function validDate(raw: string): boolean {
  if (!DATE_RE.test(raw)) return false;
  const d = new Date(`${raw}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === raw;
}

/**
 * Разбирает поле `checklist` из тела запроса. Пустое название — пункт отбрасывается (человек
 * нажал «+» и ничего не вписал), повтор id — ошибка, чтобы клиент не склеил два пункта в один.
 * Остальное бросает с номером негодного пункта.
 */
export function parseChecklist(input: unknown): ChecklistItem[] {
  if (input === undefined || input === null) return [];
  if (!Array.isArray(input)) throw new Error("Чеклист передаётся списком");
  if (input.length > CHECKLIST_MAX) {
    throw new Error(`Слишком много пунктов: ${input.length}, принимается не больше ${CHECKLIST_MAX}`);
  }
  const out: ChecklistItem[] = [];
  const ids = new Set<string>();
  input.forEach((raw, i) => {
    const at = i + 1;
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      throw new Error(`Пункт ${at}: ожидается объект {id, title, done, due_date}`);
    }
    const r = raw as Record<string, unknown>;
    if (typeof r.id !== "string" || !ID_RE.test(r.id)) {
      throw new Error(`Пункт ${at}: нужен id из букв, цифр, «-» и «_» (до 64 знаков)`);
    }
    if (ids.has(r.id)) throw new Error(`Пункт ${at}: id ${JSON.stringify(r.id)} уже есть в чеклисте`);
    ids.add(r.id);
    const title = typeof r.title === "string" ? r.title.trim().slice(0, CHECKLIST_TITLE_MAX) : "";
    if (title === "") return;
    if (r.done !== undefined && typeof r.done !== "boolean") {
      throw new Error(`Пункт ${at}: done должно быть true или false`);
    }
    let due: string | null = null;
    if (r.due_date !== undefined && r.due_date !== null && r.due_date !== "") {
      if (typeof r.due_date !== "string" || !validDate(r.due_date)) {
        throw new Error(`Пункт ${at}: срок — дата в виде ГГГГ-ММ-ДД, а пришло ${JSON.stringify(r.due_date)}`);
      }
      due = r.due_date;
    }
    out.push({ id: r.id, title, done: r.done === true, due_date: due });
  });
  return out;
}

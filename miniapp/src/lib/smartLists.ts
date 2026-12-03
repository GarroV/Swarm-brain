// Смарт-списки задач в стиле macOS Reminders (Direction C из design_handoff_roy).
// Чистая логика без React: фильтрация, счётчики и группировка по рынкам.
// Дизайн-решения и семантика — docs/superpowers/specs/2026-06-18-tasks-reminders-list-design.md

import type { Task, Me } from "@/types";
import type { RoyIconName } from "@/lib/royIcons";
import { taskCountryCodes } from "@/lib/countries";
import { inRange, dayOf, rangeIncludesDay, type DateRange } from "@/lib/dateRange";
import { toISO } from "@/lib/calendar";

export type SmartListId = "today" | "upcoming" | "all" | "recurring" | "frozen";
// Линза = ось «чьи задачи»: «mine» — назначенные на меня и общие; «team» — ОБЩИЕ (без конкретного
// исполнителя); «all» — «мои + командные» (владелец 2026-08-20: «линза "все" показывает свои
// задачи и задачи команды, чужие задачи не показывает»); «staff» — АДМИНСКИЙ оверсайт «буквально
// все, включая назначенные на коллег», в переключателе его НЕТ: он включается только тумблером
// «Все сотрудники» (см. effLens в useReminderTasks) и только у админа. Приватных задач нет
// (решение владельца 09.10.2026): чьи задачи видно, решает только линза.
// «По рынкам» и «Все сотрудники» — НЕ значения линзы, а независимые тумблеры-модификаторы
// отображения (см. LensToggle/useReminderTasks) — применяются К ТЕКУЩЕЙ линзе, группируя её
// результат, а не подменяя охват (решение владельца 2026-08-19: «тумблер сортировки "по рынкам"
// не должен зависеть от того, в каком разделе сейчас юзер»).
export type Lens = "mine" | "team" | "all" | "staff";

// Линзе нужен только telegram_id смотрящего — поэтому принимаем узкий тип, а не весь `Me`:
// главный экран держит в зависимостях useMemo примитивный `meId`, а не объект `me`.
export type Viewer = Pick<Me, "telegram_id">;

// ── Ось «статус» (issue #216) ────────────────────────────────────────────────
// Независимый мультивыбор ПОВЕРХ оси времени: «все задачи» можно разложить по статусам
// (владелец 03.09.2026: «фильтры статусов идут поверх настроек все, сегодня и ближайшие»).
// До этого «Готовые» были четвёртым пунктом оси времени и взаимно исключали остальные —
// отсюда шло непонимание, что этот пункт вообще делает.
export type StatusFilter = "open" | "in_progress" | "done";
export type StatusSet = ReadonlySet<StatusFilter>;

// Подписи и цвета НЕ дублируем — они живут в STATUS_META (components/roy/ui.tsx), чтобы чип
// фильтра и точка статуса в строке задачи не разъехались. Здесь только порядок оси.
export const STATUS_FILTERS: readonly StatusFilter[] = ["open", "in_progress", "done"] as const;

// Дефолт — незакрытое: экран выглядит как до появления фильтра, пока человек его не тронул.
export const DEFAULT_STATUSES: StatusSet = new Set<StatusFilter>(["open", "in_progress"]);

// Замьюченных статусов НЕТ — любой статус виден в разделе «Задачи» (решение владельца
// 21.09.2026: «задачи все и всегда должны быть в разделе задач. он для этого и нужен чтобы
// там отслеживать вообще все»). Мьют `backlog` от 03.09.2026 снят: карточка из колонки
// «Бэклог задач» выпадала из списков, поиска И счётчиков разом — задача существовала, была
// видна на главной и не находилась в разделе задач ничем (issue #440).
// НЕЗНАКОМЫЙ статус попадает в «Открыто», а не выбрасывается: иначе значение, добавленное
// в базу завтра, молча исчезнет с экрана — ровно так и получился #208.
export function statusBucket(task: Task): StatusFilter {
  const status = normStatus(task.status);
  // «Отменена» — тоже закрытая: в боте у неё кнопка «Переоткрыть», значит задача живая.
  if (status === "done" || status === "cancelled") return "done";
  if (status === "in_progress") return "in_progress";
  return "open";
}

// Смотрят ТОЛЬКО закрытые задачи. Меняет тон пустого состояния («всё разобрано» вместо
// «здесь пусто») и убирает быстрое добавление: созданная задача открытая, в этот вид не попадёт.
export function isOnlyDone(statuses: StatusSet): boolean {
  return statuses.size === 1 && statuses.has("done");
}

// Проходит ли задача ось статуса. Пустой набор = фильтра нет.
function matchesStatus(task: Task, statuses: StatusSet): boolean {
  return statuses.size === 0 || statuses.has(statusBucket(task));
}

export type SmartListDef = { id: SmartListId; label: string; labelEn: string; icon: RoyIconName };

// Единый источник правды для порядка/подписей/иконок смарт-списков — это ось ВРЕМЕНИ.
// Статус («Открыто»/«В работе»/«Готово») — отдельная ось (STATUS_FILTERS ниже), «По рынкам» и
// «Все сотрудники» — независимые тумблеры (см. Lens). Всё это накладывается на выбранный список.
export const SMART_LISTS: SmartListDef[] = [
  { id: "today", label: "Сегодня", labelEn: "Today", icon: "clock" },
  { id: "upcoming", label: "Ближайшие", labelEn: "Upcoming", icon: "cal" },
  { id: "all", label: "Все", labelEn: "All", icon: "task" },
  { id: "frozen", label: "Замороженные", labelEn: "Frozen", icon: "clock" },
  // «Регулярные» — единственный список, который ПРЯЧЕТСЯ при нулевом счётчике (решение
  // владельца 2026-08-27: «если задач таких нет, то список скрывается»). Скрытие живёт в
  // SmartListNav, здесь список объявлен всегда — иначе счётчик было бы негде взять.
  { id: "recurring", label: "Регулярные", labelEn: "Recurring", icon: "repeat" },
];

// Списки, исчезающие из навигации, когда в них нечего показать.
export const HIDE_WHEN_EMPTY: ReadonlySet<SmartListId> = new Set<SmartListId>(["recurring"]);

export function isRecurring(task: Task): boolean {
  return task.recur_freq != null;
}

export const HIGH_PRIORITY = "high";
const PRI_RANK: Record<string, number> = { high: 3, med: 2, low: 1 };

// Поддерживаем оба написания статуса в данных: "progress" и "in_progress".
export function normStatus(status: string): string {
  return status === "progress" ? "in_progress" : status;
}
// «Закрыта» = done ИЛИ cancelled (см. statusBucket). Отменённая задача завершена так же,
// как сделанная: держать её среди активных значит обещать работу, которой не будет.
/** Незакрытые статусы для `fetchTasks({ statuses })`: экранам без «Готово» закрытые не везём (#111). */
export const OPEN_STATUSES = ["open", "in_progress", "backlog"] as const;
export function isDone(task: Task): boolean {
  return statusBucket(task) === "done";
}

/**
 * Ожидающий пинг задачи — «YYYY-MM-DD» или null. Ждущим пинг считается, пока задача не закрыта и
 * он не сработал (`reminded_at`): сгоревшая дата вводила бы в заблуждение — «напомнят», хотя уже
 * напомнили. Одно правило для мобильной строки, колонки «Пинг» и главной.
 */
export function pendingPingDay(task: Task): string | null {
  if (!task.remind_date || task.reminded_at || isDone(task)) return null;
  return task.remind_date.slice(0, 10);
}

// Локальная полночь переданной даты (день без времени), в часовом поясе устройства.
function midnight(d: Date): number {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
}
// Полночь срока задачи. null — если срока нет или дата не парсится.
function dueMidnight(task: Task): number | null {
  if (!task.due_date) return null;
  const d = new Date(task.due_date);
  return isNaN(d.getTime()) ? null : midnight(d);
}

export function isTaskFrozen(task: { frozen_at?: string | null; task_frozen?: boolean }): boolean {
  return task.task_frozen === true || task.frozen_at != null;
}

export function isOverdue(task: Task, now: Date = new Date()): boolean {
  const due = dueMidnight(task);
  return due != null && !isTaskFrozen(task) && !isDone(task) && due < midnight(now);
}

// Задача «моя», если я исполнитель или соисполнитель (#874). Соисполнители с аккаунтом лежат в
// coassignee_telegram_ids — производной колонке, которую держит база.
export function isAssignedTo(
  task: Pick<Task, "assignee_telegram_ids" | "coassignee_telegram_ids">,
  telegramId: number,
): boolean {
  return (task.assignee_telegram_ids?.includes(telegramId) ?? false) ||
    (task.coassignee_telegram_ids?.includes(telegramId) ?? false);
}

// ЕДИНЫЙ источник правды о линзе: экспортируется, потому что тем же правилом живёт главный экран
// (dash/myTasks.ts → блоки «Мои задачи»/«Задачи команды»). Своя копия правила там разошлась с
// этой и тащила в «команду» задачи, назначенные на коллег, — не повторять, звать matchesLens.
export function matchesLens(task: Task, lens: Lens, me: Viewer | null): boolean {
  // «Все сотрудники» (админский тумблер) — ЕДИНСТВЕННЫЙ охват, где видно задачи, назначенные
  // только на коллег.
  if (lens === "staff") return true;
  // «Команда» = ОБЩИЕ задачи: без конкретного исполнителя (формулировка владельца — «командная
  // задача = общая, у которой нет определённого юзера»). Назначенные на кого-либо (в т.ч. на
  // меня) сюда НЕ попадают. Общие также видны в «Мои» у каждого участника пространства.
  // Общую задачу создаёшь, выбрав в
  // исполнителе «Общие» (без конкретного человека). Задача на человеке без входа (#874) тоже
  // здесь: аккаунта у исполнителя нет, и иначе её не увидел бы никто.
  const isTeam = (task.assignee_telegram_ids?.length ?? 0) === 0;
  if (lens === "team") return isTeam;
  const isMine = me != null && isAssignedTo(task, me.telegram_id);
  if (lens === "mine") return isMine || isTeam;
  // «Все» = мои + командные, НЕ «буквально все»: задача, назначенная только на коллегу, — его
  // дело (владелец 2026-08-20). Оверсайт руководителя живёт в отдельной линзе «staff».
  return isMine || isTeam;
}

// Сравнение по сроку: сначала ближайший, задачи без срока — в конец.
function byDueAsc(a: Task, b: Task): number {
  const da = dueMidnight(a);
  const db = dueMidnight(b);
  if (da == null && db == null) return 0;
  if (da == null) return 1;
  if (db == null) return -1;
  return da - db;
}
function byPriorityDesc(a: Task, b: Task): number {
  return (PRI_RANK[b.priority ?? ""] ?? 0) - (PRI_RANK[a.priority ?? ""] ?? 0);
}
function byCreatedDesc(a: Task, b: Task): number {
  return (b.created_at ?? "").localeCompare(a.created_at ?? "");
}
function byUpdatedDesc(a: Task, b: Task): number {
  const ua = a.updated_at ?? a.created_at ?? "";
  const ub = b.updated_at ?? b.created_at ?? "";
  return ub.localeCompare(ua);
}
// Композиция компараторов: первый ненулевой результат побеждает.
function chain(...cmps: Array<(a: Task, b: Task) => number>) {
  return (a: Task, b: Task): number => {
    for (const cmp of cmps) {
      const r = cmp(a, b);
      if (r !== 0) return r;
    }
    return 0;
  };
}

// Дата, по которой задача живёт на оси времени и в периоде. Для ЗАКРЫТОЙ это дата закрытия
// (completed_at; updated_at и created_at — запасные варианты для старых строк), для остальных — срок.
// ⚠️ updated_at в списочном ответе НЕ приходит (выброшен из TASK_LIST_COLUMNS), поэтому до
// появления completed_at этот расчёт молча падал на created_at и «Сегодня + Готово» показывал
// созданные сегодня вместо закрытых — issue #268.
// Решение владельца 03.09.2026 («ось времени да, давай как ты предложил»): поэтому
// «Сегодня + Готово» = «что я закрыл сегодня», а не «закрытые со сроком сегодня».
function axisDay(task: Task): string | null {
  return isDone(task) ? dayOf(task.completed_at ?? task.updated_at ?? task.created_at) : dayOf(task.due_date);
}

// Период (модификатор «Эта неделя»/«Этот месяц»/произвольный) — пересечение со списком, а не
// расширение: задача обязана попасть И в список, И в диапазон. Задача без нужной даты в период
// не попадает.
// Исключение — ПРОСРОЧКА (issue #902, владелец 12.10.2026: «куда-то потерялись все просроченные»):
// открытая задача со сроком ДО начала периода остаётся видимой, если период содержит сегодня
// («Эта неделя» в понедельник начинается сегодня — без этого весь долг исчезал). Прошлый и
// будущий периоды живут только своими датами. Закрытые — только своими датами. Без срока — как раньше
// (в период не попадает). Единое правило для списков, счётчиков и меток.
export function inPeriodOrOverdue(task: Task, range: DateRange | null, now: Date = new Date()): boolean {
  if (!range) return true;
  if (inRange(axisDay(task), range)) return true;
  if (isDone(task)) return false;
  const due = dayOf(task.due_date);
  return due != null && due < range.from && rangeIncludesDay(range, toISO(now));
}

// Базовый предикат «принадлежит списку» (без линзы и сортировки).
// Экспортируется как `matchesList`: тем же правилом проверяется только что созданная задача —
// если она не попадает в активный вид, экран задач переключает его, иначе задача «пропадает»
// (создал без срока → вернулся в «Сегодня» → пусто; найдено аудитом мобилки 2026-08-22).
// Период прокидывается насквозь: с включённым «Эта неделя» задача вне диапазона так же невидима.
export function matchesList(task: Task, listId: SmartListId, now: Date = new Date(), range: DateRange | null = null, statuses: StatusSet = DEFAULT_STATUSES): boolean {
  return inList(task, listId, now, range, statuses);
}

function inList(task: Task, listId: SmartListId, now: Date, range: DateRange | null = null, statuses: StatusSet = DEFAULT_STATUSES): boolean {
  // Ось статуса — первой: она дешевле остальных проверок.
  if (!matchesStatus(task, statuses)) return false;
  if (!inPeriodOrOverdue(task, range, now)) return false;
  if (listId === "frozen") return isTaskFrozen(task);
  if (listId === "all") return true;
  if (listId === "recurring") {
    // Регулярные НЕ убираются из остальных списков (решение владельца 2026-08-27): задача
    // с сегодняшним сроком по-прежнему видна в «Сегодня», здесь она показана дополнительно.
    return isRecurring(task);
  }
  const today = midnight(now);
  if (isDone(task)) {
    // Закрытая живёт на оси времени по дате ЗАКРЫТИЯ: «Сегодня» = закрыл сегодня.
    // «Ближайшие» для закрытых смысла не имеют — в будущем задачи не закрывают.
    if (listId === "upcoming") return false;
    const day = dayOf(task.completed_at ?? task.updated_at ?? task.created_at);
    return day != null && parseDay(day) === today;
  }
  const due = dueMidnight(task);
  switch (listId) {
    case "today":
      return due != null && due <= today;
    case "upcoming":
      return due != null && due > today;
  }
}

// Полночь ISO-дня «YYYY-MM-DD» в локальном поясе — чтобы сравнивать с midnight(now).
function parseDay(day: string): number {
  const [y, m, d] = day.split("-").map(Number);
  return new Date(y, m - 1, d).getTime();
}

// Сортировка зависит от набора статусов, а не от имени списка: когда смотрят ТОЛЬКО закрытые,
// интересен порядок закрытия (свежие сверху); в любом смешанном наборе — по сроку.
function sorterFor(statuses: StatusSet): (a: Task, b: Task) => number {
  if (statuses.size === 1 && statuses.has("done")) return byUpdatedDesc;
  return chain(byDueAsc, byPriorityDesc, byCreatedDesc);
}

// Отфильтрованный и отсортированный список задач для смарт-списка под линзой.
export function filterTasks(tasks: Task[], listId: SmartListId, lens: Lens, me: Me | null, now: Date = new Date(), range: DateRange | null = null, statuses: StatusSet = DEFAULT_STATUSES): Task[] {
  return tasks
    .filter((t) => matchesLens(t, lens, me) && inList(t, listId, now, range, statuses))
    .sort(sorterFor(statuses));
}

// Счётчики для всех списков (для рельса/чипов).
export function countLists(tasks: Task[], lens: Lens, me: Me | null, now: Date = new Date(), range: DateRange | null = null, statuses: StatusSet = DEFAULT_STATUSES): Record<SmartListId, number> {
  const counts = {} as Record<SmartListId, number>;
  for (const def of SMART_LISTS) {
    counts[def.id] = tasks.filter((t) => matchesLens(t, lens, me) && inList(t, def.id, now, range, statuses)).length;
  }
  return counts;
}

// Счётчики самих чипов статуса: сколько задач добавит каждый чип к текущему виду. Считаются
// с ОДНИМ включённым статусом — иначе цифра зависела бы от других чипов и «прыгала».
export function countStatuses(tasks: Task[], listId: SmartListId, lens: Lens, me: Me | null, now: Date = new Date(), range: DateRange | null = null): Record<StatusFilter, number> {
  const counts = {} as Record<StatusFilter, number>;
  for (const id of STATUS_FILTERS) {
    const only: StatusSet = new Set<StatusFilter>([id]);
    counts[id] = tasks.filter((t) => matchesLens(t, lens, me) && inList(t, listId, now, range, only)).length;
  }
  return counts;
}

export type MarketGroup = { country: string | null; label: string; tasks: Task[] };

// Бакетирует УЖЕ отфильтрованный список по рынку — общий слой для groupByMarket (плоская
// группировка) и groupByAssigneeThenMarket (вложенная, ниже) — DRY, своей фильтрации нет.
function bucketByMarket(inScope: Task[]): MarketGroup[] {
  const map = new Map<string | null, Task[]>();
  for (const t of inScope) {
    // Нормализуем страну к ISO-коду (countryCode): иначе «SI» и «Словения» (или «RS»/«Сербия»)
    // попадают в РАЗНЫЕ группы — один рынок задваивается. Код объединяет любые формы записи.
    const key = taskCountryCodes(t)[0] ?? null; // несколько стран — по первой, чтобы строка не дублировалась
    const bucket = map.get(key);
    if (bucket) bucket.push(t);
    else map.set(key, [t]);
  }
  return [...map.entries()]
    .map(([country, list]) => ({ country, label: country ?? "Без рынка", tasks: list }))
    .sort((a, b) => {
      if (a.country === null) return 1;
      if (b.country === null) return -1;
      if (b.tasks.length !== a.tasks.length) return b.tasks.length - a.tasks.length;
      return a.label.localeCompare(b.label);
    });
}

// Группировка задач АКТИВНОГО смарт-списка ПОД ТЕКУЩЕЙ линзой по рынку — тумблер "По рынкам"
// (владелец 2026-08-19: должен группировать ТО, что уже выбрано, "Мои"/"Команда" тоже, не
// только "Все"). Для "показать буквально всех" линзу переопределяет вызывающий (effectiveLens
// в useReminderTasks, когда включён отдельный тумблер "Все сотрудники").
export function groupByMarket(tasks: Task[], listId: SmartListId, lens: Lens, me: Me | null, now: Date = new Date(), range: DateRange | null = null, statuses: StatusSet = DEFAULT_STATUSES): MarketGroup[] {
  return bucketByMarket(filterTasks(tasks, listId, lens, me, now, range, statuses));
}

export type StaffGroup = { name: string; label: string; tasks: Task[] };

// Группировка задач АКТИВНОГО смарт-списка по ИСПОЛНИТЕЛЮ — все владельцы (админский вид «все сотрудники»).
// Задача с несколькими исполнителями попадает в секцию каждого (полная картина «у кого что»).
// Без исполнителя → «Без исполнителя», в конец. Группы по убыванию размера, затем по имени.
export function groupByAssignee(tasks: Task[], listId: SmartListId, lens: Lens, me: Me | null, now: Date = new Date(), range: DateRange | null = null, statuses: StatusSet = DEFAULT_STATUSES): StaffGroup[] {
  const inScope = filterTasks(tasks, listId, lens, me, now, range, statuses);
  // Сентинел-ключ «без исполнителя»: имя пользователя таким начаться не может.
  // Записан ЭСКЕЙПОМ намеренно — сырой байт 0x00 в исходнике делает файл бинарным
  // для file(1), после чего grep пропускает все 265 строк МОЛЧА (код возврата 1,
  // без «Binary file matches»), и поиск потребителей matchesLens даёт ложный ноль (issue #129).
  const NONE = "\u0000none";
  const map = new Map<string, Task[]>();
  for (const t of inScope) {
    const names = (t.assignees ?? []).filter(Boolean);
    const keys = names.length ? names : [NONE];
    for (const k of keys) {
      const bucket = map.get(k);
      if (bucket) bucket.push(t);
      else map.set(k, [t]);
    }
  }
  return [...map.entries()]
    .map(([name, list]) => ({ name, label: name === NONE ? "Без исполнителя" : name, tasks: list }))
    .sort((a, b) => {
      if (a.name === NONE) return 1;
      if (b.name === NONE) return -1;
      if (b.tasks.length !== a.tasks.length) return b.tasks.length - a.tasks.length;
      return a.label.localeCompare(b.label);
    });
}

export type NestedStaffGroup = StaffGroup & { marketGroups: MarketGroup[] };

// Оба тумблера разом ("Все сотрудники" + "По рынкам"): сначала по сотруднику, внутри каждого -
// по рынку (владелец: "группировка по сотруднику, а под ней - по рынкам"). Независимые измерения
// одной и той же задачи - конфликта нет, задача просто попадает в [свой исполнитель][свой рынок].
export function groupByAssigneeThenMarket(tasks: Task[], listId: SmartListId, lens: Lens, me: Me | null, now: Date = new Date(), range: DateRange | null = null, statuses: StatusSet = DEFAULT_STATUSES): NestedStaffGroup[] {
  return groupByAssignee(tasks, listId, lens, me, now, range, statuses)
    .map((sg) => ({ ...sg, marketGroups: bucketByMarket(sg.tasks) }));
}

// ── Персональные смарт-метки (личные списки) ────────────────────────────────
// Список метки авто-собирает незавершённые задачи с этой меткой. Сортировка — как today/upcoming/all.
const inLabel = (t: Task, labelId: string, range: DateRange | null, now: Date): boolean =>
  statusBucket(t) === "open" || statusBucket(t) === "in_progress"
    ? (t.label_ids?.includes(labelId) ?? false) && inPeriodOrOverdue(t, range, now)
    : false;

export function filterByLabel(tasks: Task[], labelId: string, range: DateRange | null = null, now: Date = new Date()): Task[] {
  return tasks
    .filter((t) => inLabel(t, labelId, range, now))
    .sort(chain(byDueAsc, byPriorityDesc, byCreatedDesc));
}

export function countByLabel(tasks: Task[], labelId: string, range: DateRange | null = null, now: Date = new Date()): number {
  return tasks.filter((t) => inLabel(t, labelId, range, now)).length;
}

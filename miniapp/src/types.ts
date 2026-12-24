// ⚠️ Поля, помеченные , СПИСОЧНЫЙ GET /tasks не отдаёт (проекция TASK_LIST_COLUMNS,
// issue #116): вес строки задачи — во многом имена 35 полей JSON, 1146 Б против 583 Б.
//  здесь значит «не загружено», а не «пусто» — пусто это .
// Полную задачу даёт fetchTask(id); маршруты taskDetail/newTask (TaskRoute) и NotificationsBell так и делают.
// Редактор получает объект ИЗ СПИСКА, поэтому у него отдельная защита: пока
// , запись заблокирована (см. isPartial в TaskModal) — иначе
// автосейв отправил бы  и стёр реальный текст.
export type Task = {
  id: string;
  title: string;
  description?: string | null;
  assignees: string[];
  assignee_telegram_ids: number[];
  // Справочник людей (#874): исполнитель без входа и соисполнители (id из GET /people).
  // coassignee_telegram_ids — производная для «Мои задачи», её пишет база.
  assignee_person_id?: string | null;
  coassignee_person_ids?: string[];
  coassignee_telegram_ids?: number[];
  due_date: string | null;
  // Пинг — ручное напоминание, независимое от срока: «дедлайн 20-го, вспомнить 1-го».
  // `reminded_at` NOT NULL = пинг уже отзвонил и сгорел (одноразовый, решение владельца 2026-08-26).
  remind_date: string | null;
  reminded_at: string | null;
  tags?: string[];
  /** Первая из `countries` (серверное зеркало до снятия колонки, #1262). Читать — `taskCountryCodes`. */
  country: string | null;
  /** ISO-коды стран задачи; нет поля — строка до раскатки #1262, тогда читается `country`. */
  countries?: string[];
  task_role?: string | null;
  priority: string | null;
  source?: string;
  status: string;
  created_at: string;
  updated_at?: string | null;
  /** Момент архивации (#427); приходит только в ответе архива `GET /tasks/archived` (#489). */
  archived_at?: string | null;
  /** Independent task pause; status, dates and recurrence remain unchanged. */
  frozen_at?: string | null;
  frozen_by?: number | null;
  /** Момент закрытия (done/cancelled). У задач, закрытых до 08.09.2026 — прокси из updated_at. */
  completed_at?: string | null;
  meeting_id: string | null;
  url?: string | null;
  group_id?: string | null;
  created_by_name: string | null;
  /** Автор задачи: убрать файл из карточки может он, исполнитель или админ. */
  created_by_telegram_id?: number | null;
  // Модуль задач (Рой):
  start_date: string | null;
  timeline_position?: number | null;
  sprint_id: string | null;
  label_ids: string[];
  project_id: string | null;
  project_linked: boolean;
  parent_id: string | null;
  tree_x: number | null;
  tree_y: number | null;
  // Цикличность: null = обычная задача. День недели, число и месяц по умолчанию берутся из
  // due_date. recur_anchor_dom помнит исходное число месяца. Правило #823 (словарь RRULE
  // колонками, канон — lib/recurrenceRule.ts): каждые N; дни недели ISO 1–7 (только weekly);
  // n-й/последний (-1) день недели срока в месяце (только monthly). Необязательны в типе:
  // оптимистичные заготовки задач (доска проектов) их не заполняют, читатели берут умолчания.
  recur_freq: string | null;
  recur_anchor_dom: number | null;
  recur_interval?: number;
  recur_weekdays?: number[] | null;
  recur_setpos?: number | null;
  /**
   * Ссылки на материалы задачи: макет, документ, переписка. Отдельным полем, а не строкой в
   * описании, — чтобы их можно было открыть, не открывая карточку. Списочный GET их не отдаёт.
   */
  links?: TaskLink[];
  /** Чеклист (как и `links`, только в карточке, списочный GET его не отдаёт). */
  checklist?: ChecklistItem[];
};

/** Пункт чеклиста задачи. Схема и проверки — `_shared/tasks/checklist.ts`. */
export type ChecklistItem = {
  id: string;
  title: string;
  done: boolean;
  due_date: string | null;
};

/** Ссылка задачи. Схема и проверки — `_shared/tasks/links.ts` (только http/https). */
export type TaskLink = {
  title: string | null;
  url: string;
};

export type SprintStatus = "planned" | "active" | "completed";

// Одна таблица под две сущности: `board_tab` — вкладка доски «Проекты», `space` — пространство
// раздела «Спринты». Разведены 21.09.2026 (issue #423): пространство, показанное вкладкой в
// проектах, оставило раздел пустым у всех пользователей.
export type SprintKind = "board_tab" | "space";

export type Sprint = {
  id: string;
  group_id: string;
  name: string;
  start_date: string;
  end_date: string;
  status: SprintStatus;
  // Необязательное: старый ответ API (до раскатки функций) поля не содержит — читаем как board_tab.
  kind?: SprintKind;
  created_at: string;
};

// ── Спринты (`sprint_cycles`) ─────────────────────────────────────────────────
// ⚠️ `Sprint` выше — это ВКЛАДКА доски проектов (таблица `sprints`, имя историческое).
// Спринт как период работы — `SprintCycle` (таблица `sprint_cycles`, роуты `/sprint-cycles`).
export type CycleStatus = "draft" | "active" | "accepted";

/** Зеркало `_shared/tasks/sprint-stats.ts`: считает сервер на приёмке, веб только показывает. */
export type SprintStats = {
  plan: number;
  planDone: number;
  planPercent: number;
  extra: number;
  extraDone: number;
  /** Незакрытые на момент приёмки — они уезжают в следующий спринт. */
  carried: number;
  /** Из них помечены человеком «к переносу» (с причиной). */
  carried_manual: number;
  /** Из них уехали сами: спринт кончился, а задача нет. */
  carried_auto: number;
  /** Отменённые — отдельной цифрой, вне процента (решение владельца 18.09.2026). */
  cancelled: number;
  /** Упоминания удалённых задач: в составе видны, в счёте не участвуют. */
  removed: number;
  /**
   * Плановые, снятые из идущего спринта (#576): входят в `plan` невыполненными. У итогов,
   * посчитанных до #576, ключа нет.
   */
  withdrawn?: number;
  /** Ушли переносом в другой спринт (снимки, 22.10.2026). У итогов, посчитанных раньше, ключа нет. */
  moved?: number;
  check_ok: number;
  check_risk: number;
  check_problem: number;
  unassigned: number;
  byPerson: { name: string; plan: number; done: number }[];
  byProject: { name: string | null; total: number; done: number }[];
  byDay: { day: string; done: number }[];
};

export type SprintCycle = {
  id: string;
  group_id: string;
  name: string;
  start_date: string;
  end_date: string;
  /**
   * Пространство спринта — вкладка доски (`Sprint.id`). null = «Без вкладки»: спринты,
   * заведённые до пространств. Живой спринт в пространстве ровно один — это держит база.
   */
  tab_id: string | null;
  /** День сверки в середине спринта; null — ритуал не назначен. */
  check_date: string | null;
  status: CycleStatus;
  created_by: string | null;
  started_at: string | null;
  accepted_at: string | null;
  accepted_by: string | null;
  summary: string | null;
  /** Итоги считаются один раз на приёмке и хранятся в строке — у живого спринта null. */
  stats: SprintStats | null;
  created_at: string;
};

/** Отметка сверки: как идут дела у задачи в середине спринта. */
export type CheckStatus = "ok" | "risk" | "problem";

/** Задача в составе спринта: до приёмки — живая, после — из клона (`frozen`). */
export type SprintCycleItem = {
  id: string;
  task_id: string | null;
  in_plan: boolean;
  added_at: string;
  title: string;
  status: string;
  assignees: string[];
  project_id: string | null;
  project: string | null;
  completed_at: string | null;
  due_date: string | null;
  frozen: boolean;
  /** Task freeze: live flag before acceptance, stored flag afterwards. Old snapshots default false. */
  task_frozen?: boolean;
  check_status: CheckStatus | null;
  check_note: string | null;
  check_at: string | null;
  check_by: string | null;
  to_carry: boolean;
  carry_reason: string | null;
  /** Сколько раз задача уже переезжала: с двух показываем «×N». */
  carry_count: number;
  carried_manual: boolean | null;
  /** Source item FK; optional for older API responses. This is not a cycle id. */
  carried_from?: string | null;
  /** Verified source cycle; unavailable sources keep their existing carry count only. */
  carried_from_cycle?: { id: string; name: string } | null;
  /**
   * Сколько у задачи комментариев и ссылок. В списке важно ЧИСЛО, а не содержимое: видно,
   * где шло обсуждение и где лежит материал, не открывая карточку. У скрытой приватной — 0.
   */
  comment_count: number;
  link_count: number;
  /** Задача удалена: строка осталась упоминанием и в счёт не идёт. */
  removed: boolean;
  removed_at: string | null;
  /** Когда задачу сняли из идущего спринта (#576); в составе (`items`) всегда null. */
  withdrawn_at?: string | null;
  /**
   * Задача ушла переносом (22.10.2026): строка — снимок на момент ухода (`title`, `status`,
   * `due_date` тогдашние). В составе (`items`) всегда null; снимки — в `SprintCycleDetail.moved`.
   */
  moved?: SprintMovedInfo | null;
  /**
   * Устарело (09.10.2026): приватных задач больше нет, сервер шлёт false или не шлёт вовсе.
   * Клиент поле не читает; оставлено необязательным, чтобы не сломаться о старый ответ.
   */
  hidden?: boolean;
};

/** Куда и почему ушла задача — зеркало `MovedInfo` из `_shared/tasks/sprint-items.ts`. */
export type SprintMovedInfo = {
  /** Спринт-цель; null — цель удалена («перенесена (спринт удалён)»). */
  to_cycle_id: string | null;
  to_cycle_name: string | null;
  at: string;
  /** Кто перенёс; null — автоматика (сменили срок в карточке). */
  by: number | null;
  /** Причина; null — ещё не вписали. */
  reason: string | null;
  /** Срок задачи сейчас («срок A → B»). */
  due_now: string | null;
};

/** Событие журнала пространства: кто и что сделал. Пишется не в таблицу — собирается из
 *  истории задач, комментариев и состава спринтов (`swarm-api/space-journal.ts`). */
export type JournalKind =
  | "task_change"
  | "comment"
  | "item_added"
  | "check"
  | "carry"
  | "removed"
  | "cycle_started"
  | "cycle_accepted";

export type JournalEvent = {
  at: string;
  kind: JournalKind;
  actor: string | null;
  task_id: string | null;
  task_title: string | null;
  /** Готовая строка по-русски от сервера — запасной вариант, когда `params` нет. */
  text: string;
  /** Части события для сборки строки на языке интерфейса (`lib/journalText.ts`, issue #459). */
  params?: { cycle?: string | null; percent?: number; status?: string; reason?: string | null };
};

/** GET /sprint-cycles/:id отдаёт спринт вместе с составом — экран без него бесполезен. */
export type SprintCycleDetail = SprintCycle & {
  items: SprintCycleItem[];
  /**
   * Снятые из идущего спринта (#576): в составе их нет, но плановые из них остаются в
   * знаменателе процента. Старый сервер поля не отдаёт — тогда считаем без них.
   */
  withdrawn?: SprintCycleItem[];
  /** Ушли переносом (22.10.2026): блок «Ушли из спринта». Старый сервер поля не отдаёт. */
  moved?: SprintCycleItem[];
};

/**
 * Доска спринтов (22.10.2026): ответ GET /sprint-cycles/board — зеркало `BoardData` из
 * `_shared/tasks/sprint-board-load.ts`. Мастер-план — группы пространства с их задачами; у каждой
 * задачи `cycle_ids` — спринты, в которых она живёт (по порядку начала, снимки не считаются).
 */
export type BoardPlanTask = {
  frozen_at?: string | null;
  id: string;
  title: string;
  status: string;
  due_date: string | null;
  assignees: string[];
  assignee_telegram_ids: number[];
  /** Подзадача сидит под родителем той же группы; иначе — своей строкой. */
  parent_id: string | null;
  created_at: string;
  cycle_ids: string[];
  /** Сколько раз задачу переносили между спринтами. */
  moves: number;
};

export type BoardPlanGroup = { id: string; name: string; tasks: BoardPlanTask[] };

export type SprintBoardCycle = {
  cycle: SprintCycle;
  items: SprintCycleItem[];
  /** Снимки ушедших переносом. */
  moved: SprintCycleItem[];
  /** Снятые из идущего спринта — нужны шапке для процента от плана старта. */
  withdrawn: SprintCycleItem[];
  /** false — состав не загружен (принятый спринт): итоги в `cycle.stats`, состав по запросу. */
  loaded: boolean;
};

/** «Ход задачи» (GET /sprint-tasks/:id/journey): путь задачи по спринтам. */
export type JourneyOutcome =
  | { kind: "done"; at: string; onTime: boolean | null }
  | { kind: "cancelled"; at: string | null }
  | { kind: "moved" | "withdrawn" | "continued" | "inProgress" | "planned" | "open" };

export type JourneyStep = {
  cycle: { id: string; name: string; start_date: string; end_date: string; status: string };
  dueIn: string | null;
  dueOut: string | null;
  comments: { id: string; content: string; added_by: string; created_at: string }[];
  move: { toName: string | null; reason: string | null; by: string | null; at: string } | null;
  planReason: string | null;
  outcome: JourneyOutcome;
};

export type SprintJourney = {
  summary: { sprints: number; moves: number; updates: number; daysInWork: number; lateDays: number | null };
  steps: JourneyStep[];
};

export type SprintBoardData = {
  plan: { groups: BoardPlanGroup[] };
  /** Спринты пространства слева направо по времени. */
  cycles: SprintBoardCycle[];
};

export type Project = {
  id: string;
  group_id: string;
  name: string;
  color: string | null;
  emoji: string | null;
  parent_id: string | null;
  // Вкладка-владелец проекта (Sprint.id). Проект принадлежит одной вкладке; подпроект — вкладке родителя.
  sprint_id: string | null;
  created_by: number | null;
  created_at: string;
  // Тумблер приватности: есть и у проекта, и у подпроекта (решение владельца 2026-08-24 —
  // доска общая, закрывается точечно глазом). Закрытая строка видна только своему created_by,
  // админского обхода нет; закрытая группа уносит вниз все свои подпроекты.
  is_private: boolean;
  // Группа спринта (01.10.2026): собрана перетаскиванием задачи на задачу в списке спринта.
  // Сервер отдаёт такие строки только экрану спринта (`fetchProjects({ sprintGroups: true })`);
  // доска «Проекты» и селекторы их не видят, пока группу не пробросили «В проекты».
  // Необязательное — до раскатки миграции сервер поля не отдаёт.
  sprint_group?: boolean;
  // Поля инициативы (доска инициатив): у направления и подпроекта одинаковые, смысл разный —
  // у инициативы это «кто ведёт и до какого числа», у направления обычно пусто.
  owner_telegram_id: number | null;
  start_date: string | null;
  end_date: string | null;
  // Порядок в списке братьев (один родитель), общий для команды: меньше — выше. Двигается
  // перетаскиванием на доске; расчёт новой позиции — miniapp/src/lib/projectOrder.ts.
  // null — строка ещё не размещена, показывается в хвосте по дате создания.
  position: number | null;
  // Справка «О проекте» (всплывашка ⓘ в шапке проекта на доске, 27.09.2026). До раскатки
  // миграции сервер этих полей не отдаёт — поэтому необязательные.
  goal?: string | null;
  description?: string | null;
  links?: ProjectLink[];
  // Отдаётся из GET /projects (агрегаты):
  task_count?: number;
  backlog_count?: number;
};

/** Ссылка на артефакт проекта. url — только http(s), сервер проверяет. */
export type ProjectLink = { title: string; url: string };

// Человек воркспейса из справочника (GET /people, #874). telegram_id null — без входа в Swarm.
export type Person = {
  id: string;
  name: string;
  email: string | null;
  telegram_id: number | null;
  /** Фото из Google-входа; null — нет фото или нет аккаунта */
  avatar_url?: string | null;
};

// Стикеры-задания на главной (GET /stickers). Зеркало ответа supabase/functions/swarm-api/stickers.ts.
export type StickerKind = "task" | "notice";
export type StickerTone = "yellow" | "pink" | "blue" | "green" | "paper";

export type StickerAddressee = {
  person_id: string;
  name: string;
  /** null — человек без входа в Swarm */
  telegram_id: number | null;
  /** задание — его задача закрыта; объявление — нажал «Понятно» */
  done: boolean;
  acked_at: string | null;
  task_id: string | null;
  task_due: string | null;
};

export type BoardSticker = {
  id: string;
  kind: StickerKind;
  title: string;
  body: string;
  due_at: string | null;
  tone: StickerTone;
  link: string | null;
  created_by: number;
  created_at: string;
  /** вызывающий среди адресатов */
  mine: boolean;
  addressees: StickerAddressee[];
};

/** Тело POST /stickers: адресаты — `all` или `person_ids`. */
export type NewSticker = {
  kind: StickerKind;
  title: string;
  body: string;
  due_at: string | null;
  tone: StickerTone;
  link: string | null;
  all: boolean;
  person_ids: string[];
};

export type User = {
  telegram_id: number;
  name: string;
  username: string | null;
  role: string | null;
  markets: string[];
  /** Фото из Google-входа; null — нет */
  avatar_url?: string | null;
};

export type Me = {
  telegram_id: number;
  name: string;
  username: string | null;
  group_id: string;
  language: string | null;
  role: string | null;
  markets: string[];
  is_admin: boolean;
  is_demo?: boolean;
  /** Telegram привязан (номер и есть Telegram или привязан из веба, #92). Нет поля — сервер до #92. */
  telegram_linked?: boolean;
  /** Суперадмин: разделы всей системы (расход модели, #311). */
  is_superadmin?: boolean;
  /** Задник веба (lib/backdrop.ts); null — по умолчанию. Нет поля — сервер до #backdrop. */
  ui_backdrop?: string | null;
  /** Цветовая схема веба (lib/scheme.ts); null — по умолчанию (swarm). Нет поля — сервер до #ui_scheme. */
  ui_scheme?: string | null;
  /** Второй шаг входа — палец (ключ доступа, #955). Нет поля — сервер до #955. */
  second_step?: {
    /** Шаг применим к этой сессии (настоящий вход, не демо и не короткий токен). */
    applies: boolean;
    /** Пройден в этой сессии. */
    done: boolean;
    /** Действует ли замок обязательности сейчас (SECOND_STEP_REQUIRED в swarm-api). */
    required: boolean;
    /** Дата ISO, с которой замок начинает действовать; null/нет поля — даты нет (сервер до 19.10.2026). */
    required_from?: string | null;
    /** Момент входа (секунды): по нему браузер помнит, что за этот вход уже пробовали. */
    session: number | null;
  };
};

export type AdminWorkspace = {
  id: string;
  name: string;
  allowed_markets: string[] | null;
  user_count: number;
};

export type AdminUser = {
  // Ожидающие приглашения (добавлены по @username, ещё не вошли в бота) имеют telegram_id=null
  // и pending=true; удаляются по username. id — PK строки allowed_users.
  id?: string;
  telegram_id: number | null;
  pending?: boolean;
  name: string;
  username: string | null;
  is_admin: boolean;
  role: string | null;
  markets: string[];
  first_name: string | null;
  last_name: string | null;
  email: string | null;
  phone: string | null;
  notes: string | null;
  created_at: string;
};

export type Entry = {
  id: string;
  content: string;
  summary: string | null;
  added_by: string;
  // Имя импортёра (резолв added_by_telegram_id/owner_id → user_profiles на сервере, GET /meetings).
  // null, если не из профилей. added_by — это источник ("granola"), НЕ человек.
  importer_name?: string | null;
  source: string;
  metadata: Record<string, unknown>;
  countries: string[];
  entry_type: string;
  entry_date: string | null;
  group_id: string | null;
  is_private: boolean;
  owner_id: number | null;
  // С кем разделена личная запись — второй участник встречи 1-1 (#641). У общей пусто.
  shared_with?: number[] | null;
  created_at: string;
  // true — сервер НЕ создал запись, а привязал черновик к уже существующей встрече
  // (кросс-источниковый дедуп, issue #170). Значит запись в базе общая, и интерфейс обязан
  // сказать, что именно произошло, а не «опубликовано».
  duplicate?: boolean;
  // true — версия публикующего оказалась ПОЛНЕЕ и стала содержимым общей записи
  // («в базу по дефолту идёт самая полная встреча», issue #176). false — в базе осталась
  // прежняя версия; причина в arbitration.
  replaced?: boolean;
  arbitration?: "incoming_richer" | "incoming_has_transcript" | "published_edited" | "incoming_edited" | "not_richer";
  // true — запись пришла из СПИСОЧНОГО ответа GET /meetings, где content/summary урезаны
  // до превью (issue #102: иначе 230 встреч = ~10 МБ в браузер). Полный текст надо
  // до-загрузить через fetchMeeting(id). Экран НЕ должен показывать урезанный транскрипт
  // как полный и тем более извлекать из него задачи.
  truncated?: boolean;
};

export type Integration = {
  service: string;
  last_polled_at: string | null;
  skipped_note_ids: string[];
  /** Причина последнего отказа сервиса (#175), null — последний опрос прошёл. */
  last_error?: string | null;
  last_error_at?: string | null;
};

export type GranolaNote = {
  id: string;
  title: string;
  created_at: string;
  calendar_event?: { scheduled_start_time?: string };
  attendees?: Array<{ name?: string; email?: string }>;
};

// ── Swarm Meetings (desktop-agent) ──────────────────────────────────────────────

// Участник встречи из календаря (Google Calendar, собирается рекордером при claim).
// Аудио-диаризации нет — это список из календарного события, не «кто что сказал».
export type Attendee = { name?: string; email?: string };

export type TranscriptSegment = { start: number; end: number; text: string; speaker?: string };

export type RecorderRef = { telegram_id: number; claimed_at: string; role: string };

// Подсказка рынков на экране вычитки (GET /agent-meetings/:id/market-suggestion, issue #73).
// source — откуда взялась: название встречи / общий рынок участников / классификатор по тезисам.
// null + пустой список = сигналов не нашлось, человек решает с нуля («Общее»).
export type MarketSuggestion = {
  markets: string[];
  source: "title" | "participants" | "notes" | null;
};

export type AgentMeeting = {
  manual_merge_target_id?: string | null;
  id: string;
  title: string | null;
  source: string;
  identity_kind: string;
  started_at: string | null;
  ended_at: string | null;
  status: "awaiting_review" | "in_base";
  // Состояние генерации тезисов: тезисы готовятся / готовы / не удалось обработать.
  // Опционально: старые ответы списка его не отдавали; с 05.10.2026 приходит и в списке
  // GET /agent-meetings (нужно, чтобы опознать пустой слот бота встреч, #788), и в детали.
  summary_status?: "processing" | "done" | "failed";
  // Чья запись в стенограмме (#788): bot — бот встреч, recorder — рекордер на Mac; null — ещё не
  // расшифровано. Подпись источника — через recordedByOf()/meetingSourceLabel(), не напрямую.
  recorded_by?: "bot" | "recorder" | null;
  // Бот встреч пишет встречу прямо сейчас (флаг + свежий удар по часам сервера, #1026): «Идёт
  // запись» и плашка ON AIR вместо «Готовим тезисы…». Считает сервер (isBotRecordingNow), не клиент.
  recording_now?: boolean;
  // Секунды записи (heartbeat бота растит их по ходу встречи).
  recorded_seconds?: number | null;
  // Кто завёл строку: у бота встреч — scriba-<сборка>.
  agent_version?: string | null;
  // Текст тезисов — только в ДЕТАЛИ. В списке вместо него признак наличия (issue #108).
  // Проверять готовность — через hasDraftNotes() из lib/agentMeeting.ts, а не напрямую:
  // `draft_notes_md === null` на списочной форме даёт ложное «готовим тезисы…».
  draft_notes_md?: string | null;
  has_draft_notes?: boolean;
  // Участники из календаря (детальный GET /agent-meetings/:id, select *). Может быть пусто
  // для ручных записей без календарного события.
  attendees?: Attendee[] | null;
  /** Resolved microphone owner of a confirmed merged recording; never the canonical owner fallback. */
  transcript_origin_owner_name?: string | null;
  /** Derived by the server from an immutable applied transcript version. */
  transcript_origin_verified?: boolean;
  // transcript присутствует только в детальном GET /agent-meetings/:id
  // quality — честный сигнал качества распознавания (#75); у записей до его появления поля нет.
  transcript?: {
    language?: string;
    model?: string;
    segments?: TranscriptSegment[];
    manual_merge_origin?: { meeting_id?: string | null; started_at?: string | null; claim_owner?: number | null; recorders?: Array<{ telegram_id: number }> | null } | null;
    quality?: { version: number; flag: "ok" | "poor"; reasons: ("repeats" | "low_confidence")[]; repeat_share: number; low_conf_share: number | null; skipped_gaps?: { track: "sys" | "mic"; start: number; end: number | null }[] };
  } | null;
  recorders: RecorderRef[] | null;
  // Совладельцы черновика — участники встречи с аккаунтом SWARM (решение 2026-09-25). Видят и
  // вычитывают, но не удаляют; при нескольких владельцах публикация только в общую базу.
  co_owners?: number[] | null;
  // Имена записавших (резолв recorders[].telegram_id → user_profiles на сервере). Уникальные,
  // фолбэк «#id». Отдаётся всеми ответами /agent-meetings (список и деталь).
  recorder_names?: string[] | null;
  entry_id: string | null;
  // Эта же встреча уже лежит в базе (её опубликовал другой участник) — приходит в ДЕТАЛИ
  // GET /agent-meetings/:id. Нужно, чтобы человек видел это ДО публикации: встреча общая,
  // и в базу пойдёт самая полная версия (решение владельца 2026-08-28).
  in_base_duplicate?: { id: string; title: string; source: string } | null;
  // Встреча 1-1 (#641): ровно двое, оба в SWARM — тогда «Личное» сохраняет ОДНУ запись, видную
  // обоим. Приходит в ДЕТАЛИ GET /agent-meetings/:id; партнёр — второй участник для смотрящего.
  // При публикации сервер решает заново и клиенту не верит.
  one_on_one?: { partner_id: number; partner_name: string | null } | null;
  // Когда человек правил тезисы черновика руками (meetings.notes_edited_at). Автоматика такой
  // текст не перезаписывает — ни его версией чужой, ни чужой его.
  notes_edited_at?: string | null;
  created_at: string;
};

// Живая пометка «на полях», сделанная в виджете рекордера во время записи (таблица
// meeting_live_notes). offset_sec — смещение от старта записи, когда пометку набрали.
export type MeetingLiveNote = {
  id: string;
  offset_sec: number;
  text: string;
  author_id: number;
  created_at: string;
  // Кто написал пометку (резолв author_id → user_profiles на сервере). Приходит в заметках
  // записи (GET /meetings/:id/notes), где пометки собраны со ВСЕХ участников встречи.
  author_name?: string | null;
  meeting_id?: string;
  // offset_sec is relative to this original recording, never rebased after an association.
  recording_started_at?: string | null;
};

// Заметки участников встречи-записи (GET /meetings/:id/notes). Одну встречу пишут несколько
// человек, у каждого своя строка meetings со своими пометками — экран собирает их вместе
// (решение владельца 2026-08-28: «заметки сохраняем все, с разбивкой по пользователям»).
// live — командные пометки «на полях» с автором; personal — ТОЛЬКО свои личные (они приватны).
export type MeetingNotes = {
  versions: number;
  live: MeetingLiveNote[];
  personal: Array<{ id: string; content: string; created_at: string }>;
};

// «Анализ рынка» — ответ GET /market/:cc (CountryBundle в supabase/functions/_shared/market/db.ts).
export type MarketVerification = "official" | "confirmed" | "corrected" | "added" | "unverified" | "internal";
export type MarketChain = {
  key: string;
  name: string;
  slot: number;
  segment: string;
  is_bakery: boolean;
  origin: string | null;
  operator: string | null;
  first_entry: string | null;
  notes: string | null;
  hist: Array<{ year: number; count: number; source: string | null }> | null;
};
export type MarketLocation = {
  id: string;
  chain_key: string;
  ext_key: string;
  name: string;
  city: string | null;
  address: string | null;
  lat: number;
  lng: number;
  placement: string | null;
  opened: string | null;
  opened_estimated: boolean;
  status: "open" | "closed" | "planned" | "paused";
  closed: string | null;
  format: string | null;
  source: string | null;
  source_kind: "snapshot" | "dodo" | "osm" | "manual";
  verification: MarketVerification;
  verification_note: string | null;
  missing_weeks: number;
  first_seen_at: string;
  last_seen_at: string | null;
};
export type MarketCompany = {
  id: string;
  chain_key: string | null;
  name: string;
  reg_id: string | null;
  owner: string | null;
  notes: string | null;
};
export type MarketFinancial = {
  company_id: string;
  year: number;
  revenue_eur: number | null;
  employees: number | null;
  source: string | null;
  verification: MarketVerification;
  note: string | null;
};
export type MarketPrice = {
  chain_key: string;
  item: string;
  item_type: string | null;
  size_cm: number | null;
  price_eur: number;
  channel: string | null;
  source: string | null;
  seen_on: string | null;
};
export type MarketFact = {
  topic: "delivery" | "market" | "deal" | "timeline" | "insight" | "commentary";
  date: string | null;
  text: string;
  value: string | null;
  source: string | null;
};
export type MarketDodoMonth = {
  month: string;
  revenue_local: number | null;
  currency: string | null;
  revenue_eur: number | null;
  units: number | null;
  orders: Record<string, unknown> | null;
  complete: boolean;
};
export type MarketRun = {
  source: string;
  status: "ok" | "failed";
  started_at: string;
  finished_at: string;
  stats: Record<string, number>;
  error: string | null;
};
export type MarketSource = {
  adapter: string;
  chain_key: string;
  feeds: "locations" | "financials" | "dodo" | "prices" | "facts" | "editorial";
  cadence: "weekly" | "monthly" | "yearly" | "manual";
  mode: "auto" | "manual" | "blocked";
  reason: string | null;
  last_ok_at: string | null;
};
export type MarketBundle = {
  country: string;
  chains: MarketChain[];
  locations: MarketLocation[];
  companies: MarketCompany[];
  financials: MarketFinancial[];
  prices: MarketPrice[];
  facts: MarketFact[];
  dodo: MarketDodoMonth[];
  runs: MarketRun[];
  sources: MarketSource[];
  pending: number;
  /** Ручная часть страны по блокам эталона (mkt_editorial); разбирает lib/marketEditorial.ts. */
  editorial?: Record<string, unknown>;
};
export type MarketCandidate = {
  id: string;
  kind: "new_location" | "maybe_closed" | "financial_update";
  source: string;
  payload: { key: string; row?: Record<string, unknown> };
  target_id: string | null;
  created_at: string;
};

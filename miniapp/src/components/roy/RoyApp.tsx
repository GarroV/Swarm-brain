"use client";
import { SWARM_STORAGE, readStored, writeStored, clearStored } from "@/lib/browserStorage";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import type { Me, Task } from "@/types";
import { TaskModal } from "@/components/TaskModal";
import { cn } from "@/lib/utils";
import { getDeepLinkMeetingId, getDeepLinkTaskId } from "@/lib/deepLink";
import { fetchAgentMeetings, fetchMeetings, logout, subscribeDataRevalidated } from "@/lib/api";
import { purgeExpiredRecordings } from "@/lib/webRecorder";
import { RecorderProvider } from "./record/RecorderProvider";
import { RecordingPill } from "./record/RecordingPill";
import { OPEN_MEETING_EVENT } from "@/lib/single-tab";
import { queryToState, stateToPath } from "@/lib/royUrl";
import {
  type RoyNav,
  RoyNavContext,
  type RoyRoute,
  type RoyTab,
  useDt,
  useRoyNav,
} from "./nav";
import type { Lens, SmartListId } from "@/lib/smartLists";
import { Avatar, DetailPanelContext, NavHeader, ROY_TABS, RoyHeader, RoyTabBar, SHELL_BAR_H } from "./ui";
import { HeaderActions } from "./HeaderActions";
import { PanelHostContext, SidePanelFrame } from "./SidePanel";
import { WidePaneContext } from "./WidePane";
import { initials } from "./dash/shared";
import { DESKTOP_QUERY, useIsDesktop } from "./useIsDesktop";
import { SearchScreen } from "./screens/SearchScreen";
import { AnswerScreen } from "./screens/AnswerScreen";
import { RecordDetail } from "./screens/RecordDetail";
import { RoyTasksScreen } from "./screens/RoyTasksScreen";
import { RoyProjectsScreen } from "./screens/RoyProjectsScreen";
import { ProjectTasksScreen } from "./screens/ProjectTasksScreen";
import { TaskRoute } from "./screens/TaskRoute";
import { StatsDesk } from "@/components/stats/StatsDesk";
import { UsefulLinksPage } from "@/components/tools/UsefulLinksPage";
import { ToolsDesk } from "@/components/tools/ToolsDesk";
import { RoyBaseScreen } from "./screens/RoyBaseScreen";
import { NewEntry } from "./screens/NewEntry";
import { RoyMeetingsScreen } from "./screens/RoyMeetingsScreen";
import { MeetingDetail } from "./screens/MeetingDetail";
import { RoyDashboard } from "./RoyDashboard";
import { FeedbackDialog } from "./FeedbackFab";
import { MeetingReview } from "@/components/MeetingReview";
import { TasksScreen } from "@/components/tasks/TasksScreen";
import { MarketScreen } from "@/components/market/MarketScreen";
import { TasksTable } from "@/components/tasks/table/TasksTable";
import { TeamScreen } from "@/components/TeamScreen";
import { SettingsRoute } from "@/components/settings/SettingsDesk";
import { AdminRoute } from "@/components/admin/AdminDesk";
import { CalendarContextCard } from "./screens/MeetingContextCard";
import { MeetAdminScreen } from "./screens/MeetAdminScreen";
import { type RailId, RoyRail } from "./RoyRail";
import { useOverdueCount } from "./useOverdueCount";
import { NotificationsBell } from "./NotificationsBell";
import { NotificationsProvider } from "./NotificationsProvider";
import { DeployNoticeBar, HeaderNotice } from "./DeployNoticeBar";
import { KeyHealthBar } from "./KeyHealthBar";
import { AnswerModal } from "./AnswerModal";
import { PasskeyStep } from "./PasskeyStep";

// Каркас «Рой»: корневые разделы + push-стек.
// МОБАЙЛ (решение владельца 2026-08-22, docs/decisions/2026-08-22-mobile-nav.md): нижний таб-бар
// «Задачи · Встречи · Ещё» (+ «Проекты» шагом 4), дом — задачи. Поиск не таб, а иконка в шапке
// любого корневого экрана → push-роут `ask` (тот же SearchScreen/AnswerScreen). База — пункт
// «Ещё» → push-роут `base`. Настройки/Команда/Админ/Карта живут в «Ещё» и потому доступны с
// ЛЮБОГО таба (до этого — только из шапки «Поиска», т.е. с одного экрана из четырёх).
// ДЕСКТОП (lg+) не менялся: дом — дашборд (`search`), «Задачи» — полный TasksScreen, база — `book`.

export function RoyApp({ me }: { me: Me | null }) {
  const [tab, setTabState] = useState<RoyTab>("search");
  // Язык документа — по языку интерфейса. В разметке он зашит как "ru", а демо-сессия
  // рендерится по-английски: скринридер читал бы английский текст русским голосом, а даты
  // форматировались бы по русской локали посреди английского экрана (issue #389).
  // Остатки записей встреч старше 3 дней чистятся при старте приложения (любого владельца).
  useEffect(() => { void purgeExpiredRecordings(); }, []);
  useEffect(() => {
    if (typeof document === "undefined" || !me) return;
    document.documentElement.lang = me.is_demo ? "en" : "ru";
  }, [me]);

  const [stack, setStack] = useState<RoyRoute[]>([]);
  // Контейнер правой панели: SidePanel экранов вроде «Настроек» порталится сюда (PanelHostContext).
  const [panelHost, setPanelHost] = useState<HTMLElement | null>(null);
  // Экран просит снять потолок ширины рабочей области (доска спринтов, WidePane).
  const [widePane, setWidePane] = useState(false);
  const [toastMsg, setToastMsg] = useState<string | null>(null);
  // Единое окно-редактор задачи (открывается по клику откуда угодно) + ревизия для рефреша списков.
  const [taskModalTask, setTaskModalTask] = useState<Task | null>(null);
  const [tasksVersion, setTasksVersion] = useState(0);
  // Кэш данных (#492) отдал устаревшее и в фоне получил другое: разделы, что грузят при монтировании
  // и не смотрят на tasksVersion (Проекты, Спринты), перемонтируются по этому ключу; остальные
  // перечитывают данные по tasksVersion — теперь уже из свежего кэша, без сети.
  const [dataEpoch, setDataEpoch] = useState(0);
  useEffect(() => subscribeDataRevalidated(() => {
    setDataEpoch((v) => v + 1);
    setTasksVersion((v) => v + 1);
  }), []);
  // Контекстное окно ответа (десктоп). На мобайле openAnswer уходит в push (см. ниже).
  const [answerQuery, setAnswerQuery] = useState<string | null>(null);
  // Стартовая линза доски задач при входе из панелей дашборда (Мои/Команда). null = дефолт.
  const [taskView, setTaskView] = useState<
    { lens: Lens; list?: SmartListId } | null
  >(null);
  const isDesktop = useIsDesktop();
  const visited = useVisitedTabs(tab);
  // Сколько черновиков встреч ждёт вычитки — для бейджа на табе «Встречи». Ошибку глотаем:
  // эндпоинт /agent-meetings может быть недоступен, и это не повод ронять каркас (та же
  // намеренная деградация, что в AgentReviewQueue).
  const [reviewCount, setReviewCount] = useState(0);
  // Мои просроченные — кружок на «Задачи» (issue #903); пересчёт при смене таба и правке задачи.
  const overdueCount = useOverdueCount(me, `${tab}:${stack.length}:${tasksVersion}`);
  // Стек восстановлен из sessionStorage? До этого не персистим, иначе начальный [] затрёт сохранённый.
  const hydrated = useRef(false);
  // Состояние только что пришло ИЗ адреса (popstate или разбор при загрузке) — значит
  // синхронизатор не должен класть новую запись в историю: иначе «назад» встанет в петлю.
  const fromUrl = useRef(false);

  const setTab = useCallback((t: RoyTab) => {
    setTaskView(null); // обычный переход по табу → доска задач с дефолтной линзой
    setStack([]);
    setTabState(t);
    // Запоминаем вкладку, чтобы рефреш страницы не сбрасывал на «Поиск».
    try {
      writeStored(sessionStorage, SWARM_STORAGE.tab, t);
    } catch { /* приватный режим */ }
  }, []);
  // Открыть доску задач с заданной линзой (из панелей «Мои»/«Команда» дашборда).
  const openTasks = useCallback((lens: Lens, list?: SmartListId) => {
    setTaskView({ lens, list });
    setStack([]);
    setTabState("task");
    try {
      writeStored(sessionStorage, SWARM_STORAGE.tab, "task");
    } catch { /* приватный режим */ }
  }, []);
  const push = useCallback((r: RoyRoute) => setStack((s) => [...s, r]), []);
  // Десктоп — ответ контекстным окном поверх дашборда; мобайл — полноэкранный push.
  const openAnswer = useCallback((query: string) => {
    if (isDesktop) setAnswerQuery(query);
    else setStack((s) => [...s, { view: "answer", params: { query } }]);
  }, [isDesktop]);
  // Адрес больше не чистим здесь: им владеет синхронизатор ниже (issue #31). Раньше эта
  // строка была единственным местом, где менялся URL, и делала ровно одно — стирала
  // ?meeting=, чтобы «назад» не открывал встречу снова.
  const pop = useCallback(() => setStack((s) => s.slice(0, -1)), []);
  const toast = useCallback((msg: string) => setToastMsg(msg), []);

  // Списочный GET /tasks не отдаёт description и task_role (проекция TASK_LIST_COLUMNS,
  // issue #116), а редактор получает объект ИЗ СПИСКА. Окно открываем сразу — заголовок,
  // срок, исполнитель и метки в списочной строке уже есть, так что пустоты не видно, — а
  // полную задачу догружаем по id и подменяем: эффект сброса формы в TaskModal зависит от
  // самого объекта, поэтому форма переинициализируется на полных данных. До подмены запись
  // в TaskModal заблокирована (isPartial), иначе автосейв стёр бы описание.
  // Просто открываем. Полную версию задачи догружает сам TaskModal, если пришла урезанная
  // (issue #145): держать это здесь значило требовать того же от каждой новой точки входа —
  // четыре из пяти уже не выполняли требование и молча теряли правки.
  const openTask = useCallback((t: Task) => setTaskModalTask(t), []);

  // Открыть вычитку встречи в этом инстансе: вкладка Встречи + push вычитки.
  // Дёргается и из начального deep-link, и по событию roy:open-meeting (когда встречу
  // передала другая вкладка/лаунч PWA — см. lib/single-tab.ts).
  const openMeeting = useCallback((id: string) => {
    setTabState("cal");
    setStack([{ view: "meetingReview", params: { id } }]);
  }, []);

  // Бейдж «на вычитке»: считаем при монтировании и при каждой смене таба на «Встречи»
  // (разобрал очередь → вернулся на другой таб → счётчик обновится при следующем заходе).
  useEffect(() => {
    let alive = true;
    // Та же очередь, что у стикера «Вычитай встречи» на главной: черновики рекордера на
    // вычитке + свои неподтверждённые встречи (#903). Упал один источник — считаем по другому.
    Promise.allSettled([fetchAgentMeetings("awaiting_review"), fetchMeetings({ confirmed: false })])
      .then(([review, pending]) => {
        if (!alive) return;
        const n = (r: PromiseSettledResult<unknown[]>) => (r.status === "fulfilled" ? r.value.length : 0);
        setReviewCount(n(review) + n(pending));
      });
    return () => {
      alive = false;
    };
  }, [tab, stack.length]);

  useEffect(() => {
    if (!toastMsg) return;
    const id = setTimeout(() => setToastMsg(null), 1900);
    return () => clearTimeout(id);
  }, [toastMsg]);

  // Deep-link из уведомления «тезисы готовы» → открыть вычитку.
  // Иначе — восстанавливаем последнюю вкладку (рефреш не должен кидать на «Поиск»).
  useEffect(() => {
    const id = getDeepLinkMeetingId();
    if (id) {
      openMeeting(id);
      hydrated.current = true;
      return;
    }
    // Deep-link из пуша о комментарии → сразу карточка задачи.
    const taskId = getDeepLinkTaskId();
    if (taskId) {
      setTabState("task");
      setStack([{ view: "taskDetail", params: { id: taskId } }]);
      hydrated.current = true;
      return;
    }
    // Адрес важнее сохранённой сессии: если человеку прислали ссылку, открыть надо ЕЁ экран,
    // а не тот, на котором он сам остановился вчера (issue #31).
    const fromAddress = queryToState(window.location.search);
    if (fromAddress.tab || fromAddress.route) {
      fromUrl.current = true;
      if (fromAddress.tab) setTabState(fromAddress.tab);
      setStack(fromAddress.route ? [fromAddress.route] : []);
      hydrated.current = true;
      return;
    }
    try {
      const saved = readStored(sessionStorage, SWARM_STORAGE.tab);
      // Валидируем по ПОЛНОМУ союзу, а не по ROY_TABS: в баре мобильные табы, а `search`/`book` —
      // десктопные разделы. На мобайле сохранённые десктопные значения мигрируем, иначе человек с
      // живой сессией после деплоя попал бы на экран, которого в баре нет (подсветки таба нет).
      const valid = saved &&
          (["search", "task", "projects", "sprints", "market", "book", "cal", "more"] as const)
            .includes(saved as RoyTab)
        ? (saved as RoyTab)
        : null;
      const desktop = window.matchMedia(DESKTOP_QUERY).matches;
      const initial: RoyTab = desktop
        ? (valid ?? "search")
        : valid === null || valid === "search"
        ? "task"
        : valid === "book"
        ? "more"
        : valid;
      setTabState(initial);
      // Восстанавливаем и push-стек (открытую деталь), чтобы рефреш не сбрасывал на корень таба.
      // Валидируем не только view, но и ОБЯЗАТЕЛЬНЫЕ params (битый/усечённый storage → роут без id
      // ушёл бы в fetch(undefined) и белый экран). Любой невалидный роут → стек не восстанавливаем.
      const rawStack = readStored(sessionStorage, SWARM_STORAGE.stack);
      if (rawStack) {
        const parsed = JSON.parse(rawStack);
        const needsId = new Set([
          "record",
          "taskDetail",
          "meetingDetail",
          "meetingReview",
          "calendarMeeting",
          "project",
        ]);
        const valid = (
          r: { view?: unknown; params?: { id?: unknown; query?: unknown } },
        ) => {
          if (!r || typeof r.view !== "string") return false;
          if (r.view === "answer") return typeof r.params?.query === "string";
          if (needsId.has(r.view)) {
            return typeof r.params?.id === "string" && r.params.id.length > 0;
          }
          return true;
        };
        if (Array.isArray(parsed) && parsed.length > 0 && parsed.every(valid)) {
          setStack(parsed as RoyRoute[]);
        }
      }
    } catch { /* приватный режим / битый JSON — стартуем с корня */ }
    hydrated.current = true;
  }, [openMeeting]);

  // ── Адресная строка (issue #31) ───────────────────────────────────────────────
  // Состояние → адрес. Каждый переход кладёт запись в историю, поэтому «назад» браузера
  // возвращает на предыдущий экран приложения, а не уводит с сайта. Ссылку можно скопировать
  // и отправить коллеге, средний клик открывает экран в новой вкладке.
  useEffect(() => {
    if (!hydrated.current || typeof window === "undefined") return;
    // Пришли из popstate или из разбора адреса — своей записи в историю не добавляем.
    if (fromUrl.current) {
      fromUrl.current = false;
      return;
    }
    const path = stateToPath(
      tab,
      stack[stack.length - 1] ?? null,
      window.location.pathname,
    );
    if (path === window.location.pathname + window.location.search) return;
    window.history.pushState({}, "", path);
  }, [tab, stack]);

  // Адрес → состояние. Срабатывает на «назад»/«вперёд» браузера и на правку адреса руками.
  useEffect(() => {
    const onPop = () => {
      const next = queryToState(window.location.search);
      fromUrl.current = true;
      setTabState(next.tab ?? "search");
      setStack(next.route ? [next.route] : []);
    };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);

  // Персист push-стека рядом с roy_tab: после рефреша остаёмся на текущей детали.
  // (Если восстановленная деталь по id уже удалена — её экран мягко покажет ошибку загрузки.)
  useEffect(() => {
    if (!hydrated.current) return;
    try {
      if (stack.length) {
        writeStored(sessionStorage, SWARM_STORAGE.stack, JSON.stringify(stack));
      } else clearStored(sessionStorage, SWARM_STORAGE.stack);
    } catch { /* приватный режим */ }
  }, [stack]);

  // Встреча, переданная из другой вкладки (дедуп) или из лаунча установленного PWA.
  useEffect(() => {
    const handler = (e: Event) => {
      const id = (e as CustomEvent<{ id: string }>).detail?.id;
      if (id) openMeeting(id);
    };
    window.addEventListener(OPEN_MEETING_EVENT, handler);
    return () => window.removeEventListener(OPEN_MEETING_EVENT, handler);
  }, [openMeeting]);

  const nav: RoyNav = {
    me,
    tab,
    setTab,
    push,
    pop,
    toast,
    openTask,
    openAnswer,
    tasksVersion,
    bumpTasks: () => setTasksVersion((v) => v + 1),
    taskView,
    openTasks,
  };
  const top = stack[stack.length - 1];
  // Десктоп по стенду (detail.js): карточки встречи и записи — панель справа поверх раздела,
  // раздел под ней остаётся на месте. Только когда в стеке одни карточки: из «Команды»,
  // «Настроек» и прочих push-экранов карточка открывается как раньше, экраном.
  const panelMode = isDesktop && stack.length > 0 && stack.every((r) => PANEL_VIEWS.has(r.view));
  const mainRoute = panelMode ? undefined : top;
  // На десктопе домашняя вкладка («Поиск») — бенто-дашборд во всю ширину; на мобайле и в
  // push-стеке остаётся центрированная колонка.
  const isDashboard = isDesktop && tab === "search" && !mainRoute;

  // Левая рейка (десктоп): разделы — это табы, а Команда/Настройки/Админ — push-экраны,
  // которые рейка кладёт единственными в стек (повторный клик не наращивает «назад»).
  const RAIL_TAB: Partial<Record<RailId, RoyTab>> = {
    home: "search",
    tasks: "task",
    projects: "projects",
    sprints: "sprints",
    market: "market",
    meetings: "cal",
    base: "book",
  };
  const RAIL_PUSH: Partial<Record<RailId, "team" | "stats" | "tools" | "settings" | "admin">> = {
    team: "team",
    stats: "stats",
    tools: "tools",
    settings: "settings",
    admin: "admin",
  };
  const railSelect = (id: RailId) => {
    const t = RAIL_TAB[id];
    if (t) return setTab(t);
    const v = RAIL_PUSH[id];
    if (v) setStack([{ view: v }]);
  };
  const pushed = stack[0]?.view === "usefulLinks" ? "tools" : stack[0]?.view;
  const railActive: RailId | null =
    pushed === "team" || pushed === "stats" || pushed === "tools" || pushed === "settings" || pushed === "admin"
      ? pushed
      : (Object.keys(RAIL_TAB) as RailId[]).find((k) => RAIL_TAB[k] === tab) ?? null;
  const SECTION_TITLE: Partial<Record<RoyTab, [string, string]>> = {
    task: ["Задачи", "Tasks"],
    projects: ["Проекты", "Projects"],
    sprints: ["Спринты", "Sprints"],
    market: ["Анализ рынка", "Market analysis"],
    book: ["База", "Knowledge"],
    cal: ["Встречи", "Meetings"],
    more: ["Ещё", "More"],
  };
  const sectionTitle = SECTION_TITLE[tab];
  // Провайдер навигации ниже по дереву, поэтому useDt() тут не работает — язык прямо из me.
  const shellDt = (ru: string, en: string) => (me?.is_demo ? en : ru);

  return (
    <RoyNavContext.Provider value={nav}>
      <NotificationsProvider>
      <RecorderProvider>
      <div className="roy-shell flex flex-col h-[100dvh] bg-background text-foreground">
        {/* Плашка «скоро обновление»: на десктопе — в шапке экрана (HeaderNotice), здесь только
            мобайл и десктопные экраны без такой шапки. См. шапку DeployNoticeBar.tsx. */}
        <DeployNoticeBar />
        {/* Сбой ключа к нейронке — только админам пространства и мастер-админу (#233). */}
        <KeyHealthBar />
        {/* Второй шаг входа — палец (ключ доступа, #955): сам просит Touch ID после Google/Telegram. */}
        <PasskeyStep me={me} />
        {me?.is_demo && (
          <div
            className="flex shrink-0 flex-wrap items-center justify-center gap-x-3 gap-y-1 bg-primary px-4 py-1.5 text-primary-foreground"
            style={{ fontSize: 13 }}
          >
            <span className="font-semibold">🎬 Demo mode</span>
            <span className="hidden opacity-90 sm:inline">
              — a Swarm Brain showcase, not a real workspace
            </span>
            <button
              type="button"
              onClick={async () => {
                try {
                  await logout();
                } finally {
                  window.location.href = "/login";
                }
              }}
              className="rounded-full bg-[color-mix(in_srgb,currentColor_20%,transparent)] px-3 py-0.5 font-semibold transition-colors hover:bg-[color-mix(in_srgb,currentColor_30%,transparent)]"
            >
              Exit demo
            </button>
          </div>
        )}
        <div className="relative flex min-h-0 flex-1 overflow-hidden">
          {isDesktop && (
            <RoyRail
              active={railActive}
              onSelect={railSelect}
              badges={{ meetings: reviewCount, tasks: overdueCount }}
            />
          )}
          <div ref={setPanelHost} className="relative flex min-h-0 flex-1 flex-col overflow-hidden">
            <PanelHostContext.Provider value={panelHost}>
            <WidePaneContext.Provider value={setWidePane}>
            <div
              className={cn(
                "roy-pane relative mx-auto flex min-h-0 w-full flex-1 flex-col overflow-hidden lg:ml-0 min-[1497px]:border-r min-[1497px]:border-line",
                // Десктоп — единая оптимальная ширина (во всю ширину получалось «дерьмо»: строки/текст
                // растягивались на весь монитор), прижатая к рейке: свободное место уходит вправо, а не
                // пустой полосой между рейкой и полем (владелец 2026-09-25). Когда справа есть свободное место
                // (≥ 216 рейки + 1280 поля), поле закрыто тонкой линией — иначе правая колонка выглядит обрезанной.
                // Мобайл — узкая колонка по центру.
                isDashboard
                  ? "max-w-[1280px]"
                  : cn("max-w-[480px]", widePane ? "lg:max-w-none" : "lg:max-w-[1280px]"),
              )}
            >
              {mainRoute ? <PushScreen route={mainRoute} /> : (
                <>
                  {
                    /* Десктоп: разделы переключает левая рейка, здесь — только заголовок раздела
                    и колокольчик. Дом (дашборд) держит свою шапку, «Спринты» — тоже: у них в строке
                    заголовка вкладки (стенд). Мобайл — нижний таб-бар. */
                  }
                  {isDesktop && tab !== "search" && tab !== "sprints" && (
                    <div className="flex shrink-0 items-center justify-between border-b border-line px-5" style={{ height: SHELL_BAR_H }}>
                      <h1 className="font-semibold text-ink" style={{ fontSize: 16, letterSpacing: "-0.01em" }}>
                        {sectionTitle ? shellDt(sectionTitle[0], sectionTitle[1]) : null}
                      </h1>
                      <HeaderNotice className="px-4" />
                      <NotificationsBell />
                    </div>
                  )}
                  <div className="min-h-0 flex-1 overflow-hidden">
                    <KeptTab id="search" tab={tab} visited={visited}>
                      {isDashboard ? <RoyDashboard /> : <SearchScreen />}
                    </KeptTab>
                    <KeptTab id="task" tab={tab} visited={visited}>
                      {isDesktop ? <TasksTable /> : <RoyTasksScreen />}
                    </KeptTab>
                    {
                      /* Десктоп своей доской проектов уже владеет (TasksScreen → вид «Проекты»),
                      мобильный экран — отдельный: список проектов → задачи внутри. */
                    }
                    {tab === "projects" &&
                      (isDesktop ? <TasksScreen key={dataEpoch} only="sprint" /> : <RoyProjectsScreen key={dataEpoch} />)}
                    {tab === "sprints" && <TasksScreen key={dataEpoch} only="sprints" />}
                    <KeptTab id="market" tab={tab} visited={visited}><MarketScreen /></KeptTab>
                    <KeptTab id="book" tab={tab} visited={visited}><RoyBaseScreen /></KeptTab>
                    <KeptTab id="cal" tab={tab} visited={visited}><RoyMeetingsScreen /></KeptTab>
                    {tab === "more" && <MoreScreen root />}
                  </div>
                  <RoyTabBar
                    active={tab === "sprints" || tab === "market" ? "more" : tab}
                    onChange={(id) => setTab(id as RoyTab)}
                    className="lg:hidden"
                    badges={{ cal: reviewCount, task: overdueCount }}
                  />
                </>
              )}

              {toastMsg && (
                <div
                  role="status"
                  className="roy-pop absolute bottom-[110px] left-1/2 z-50 -translate-x-1/2 rounded-[8px] bg-ink px-4 py-2.5 text-sm text-surface shadow-[0_10px_30px_rgba(0,0,0,.3)]"
                >
                  {toastMsg}
                </div>
              )}
            </div>
            </WidePaneContext.Provider>
            </PanelHostContext.Provider>
            {panelMode && top && <DetailPanel route={top} depth={stack.length} section={sectionTitle ? shellDt(sectionTitle[0], sectionTitle[1]) : shellDt("Главная", "Home")} onClose={() => setStack([])} />}
            {
              /* Профиль/управление на десктопе — пункты левой рейки (Команда/Настройки/Админ),
              поповер ProfileMenu в углу больше не нужен. На мобайле — «Ещё» в таб-баре. */
            }
          </div>
        </div>
      </div>

      {
        /* Единое окно-редактор задачи — рендерится один раз в корне, открывается openTask() из
          любого места. onSaved бампает tasksVersion → списки задач перезапрашиваются. */
      }
      <TaskModal
        task={taskModalTask ?? undefined}
        open={taskModalTask !== null}
        onClose={() => setTaskModalTask(null)}
        onSaved={() => setTasksVersion((v) => v + 1)}
      />
      {answerQuery !== null && (
        <AnswerModal
          query={answerQuery}
          onClose={() => setAnswerQuery(null)}
        />
      )}
      {
        /* На мобайле «?» была вторым FAB под «+» и спорила с главным действием экрана —
          фидбек переехал пунктом в «Ещё» (аудит мобилки 2026-08-22). */
      }
      <RecordingPill />
      </RecorderProvider>
      </NotificationsProvider>
    </RoyNavContext.Provider>
  );
}

// Разделы, которые после первого открытия остаются смонтированными (скрыты, пока не выбраны):
// переход между ними не перезапрашивает всё с нуля на глазах (решение владельца 2026-09-25 —
// «при переключениях между вкладками долго грузятся другие вкладки каждый раз»). Свежесть —
// через tasksVersion, как и раньше; «Рынок» обновляется раз в неделю и после первого открытия не
// перезапрашивает страну (#492). «Проекты», «Спринты» и «Ещё» сюда не входят: доска проектов —
// защищённая поверхность, и у неё свои глобальные обработчики клавиш, которые в скрытом виде
// продолжали бы ловить нажатия.
const KEEP_ALIVE_TABS = new Set<RoyTab>(["search", "task", "book", "cal", "market"]);

function useVisitedTabs(tab: RoyTab): Set<RoyTab> {
  const [visited, setVisited] = useState<Set<RoyTab>>(() => new Set([tab]));
  useEffect(() => {
    setVisited((v) => (v.has(tab) ? v : new Set([...v, tab])));
  }, [tab]);
  return visited;
}

function KeptTab({ id, tab, visited, children }: { id: RoyTab; tab: RoyTab; visited: Set<RoyTab>; children: ReactNode }) {
  const active = tab === id;
  if (!active && !(KEEP_ALIVE_TABS.has(id) && visited.has(id))) return null;
  return <div hidden={!active} className="h-full">{children}</div>;
}

const PANEL_VIEWS = new Set<RoyRoute["view"]>(["meetingDetail", "record", "meetingReview", "calendarMeeting"]);

// Панель карточки справа (десктоп): каркас, Esc и клик мимо — общие, `SidePanelFrame`.
function DetailPanel({ route, depth, section, onClose }: { route: RoyRoute; depth: number; section: string | null; onClose: () => void }) {
  const dt = useDt();
  return (
    <SidePanelFrame label={dt("Карточка", "Card")} onClose={onClose}>
      <DetailPanelContext.Provider value={{ section, canBack: depth > 1, onClose }}>
        <PushScreen key={JSON.stringify(route)} route={route} />
      </DetailPanelContext.Provider>
    </SidePanelFrame>
  );
}

function PushScreen({ route }: { route: RoyRoute }) {
  const dt = useDt();
  if (route.view === "meetingReview") {
    return <MeetingReviewScreen id={route.params.id} />;
  }
  if (route.view === "answer") {
    return <AnswerScreen query={route.params.query} />;
  }
  if (route.view === "record") return <RecordDetail id={route.params.id} />;
  // Оба маршрута — только вход в единый редактор TaskModal (#600), отдельных экранов задачи нет.
  if (route.view === "taskDetail") return <TaskRoute id={route.params.id} />;
  if (route.view === "newTask") return <TaskRoute id={route.params?.id} />;
  if (route.view === "newEntry") return <NewEntry />;
  if (route.view === "calendarMeeting") return <CalendarContextCard id={route.params.id} />;
  if (route.view === "meetingDetail") {
    return <MeetingDetail id={route.params.id} />;
  }
  if (route.view === "more") return <MoreScreen />;
  if (route.view === "ask") return <AskScreen />;
  if (route.view === "base") return <BaseScreen />;
  if (route.view === "project") {
    return <ProjectTasksScreen id={route.params.id} />;
  }
  if (route.view === "map") return <MapScreen />;
  if (route.view === "settings") {
    return (
      <Wrapped title={dt("Настройки", "Settings")}>
        <SettingsRoute />
      </Wrapped>
    );
  }
  if (route.view === "stats") {
    return (
      <Wrapped title={dt("Статистика", "Stats")}>
        <StatsDesk />
      </Wrapped>
    );
  }
  if (route.view === "usefulLinks") return <Wrapped title={dt("Полезные ссылки", "Useful links")}><UsefulLinksPage /></Wrapped>;
  if (route.view === "tools") {
    return (
      <Wrapped title={dt("Полезности", "Tools")}>
        <ToolsDesk />
      </Wrapped>
    );
  }
  if (route.view === "team") {
    return (
      <Wrapped title={dt("Команда", "Team")}>
        <TeamScreen />
      </Wrapped>
    );
  }
  if (route.view === "admin") {
    return (
      <Wrapped title={dt("Админ", "Admin")}>
        <AdminRoute />
      </Wrapped>
    );
  }
  if (route.view === "meetAdmin") {
    return <MeetAdminScreen initialMode={route.params?.mode} />;
  }
  return null;
}

function MeetingReviewScreen({ id }: { id: string }) {
  const { pop, bumpTasks } = useRoyNav();
  // Раздел под панелью остаётся смонтированным — бамп заставляет список встреч перечитаться
  // после публикации/правки, иначе черновик висел бы в нём до перезагрузки.
  return <MeetingReview id={id} onClose={pop} onChanged={bumpTasks} />;
}

// Интерактивная карта системы — самодостаточный HTML (canvas) в public/system-map.html,
// встраиваем как iframe (своя физика/зум/пан внутри). Отдаётся Cloudflare Pages по /system-map.html.
function MapScreen() {
  const { pop } = useRoyNav();
  return (
    <div className="roy-pop flex h-full flex-col">
      <NavHeader onBack={pop} title="Карта системы" />
      <iframe
        src="/system-map.html"
        title="Карта системы Swarm Brain"
        className="min-h-0 w-full flex-1 border-0 bg-[#0a0b07]"
      />
    </div>
  );
}

// Поиск как push-экран: таба «Поиск» на мобайле нет, вход — иконка в шапке (SearchBtn).
// Тот же SearchScreen (поле, недавние запросы, «Продолжить»), только с «Назад» вместо лого.
function AskScreen() {
  const { pop } = useRoyNav();
  return <SearchScreen onBack={pop} />;
}

// База как push-экран из «Ещё» — тот же RoyBaseScreen, с «Назад» вместо заголовка-хедера.
function BaseScreen() {
  const { pop } = useRoyNav();
  return <RoyBaseScreen onBack={pop} />;
}

function Wrapped(
  { title, children }: { title: string; children: React.ReactNode },
) {
  const { pop } = useRoyNav();
  const isDesktop = useIsDesktop();
  return (
    <div className="roy-pop flex h-full flex-col">
      {/* Десктоп: раздел из левой рейки — та же полоса заголовка, что у табов, без «Назад»
          (рейка всегда на экране, стенд). Мобайл — push-экран с «Назад». */}
      {isDesktop ? (
        <div className="relative z-30 flex shrink-0 items-center justify-between border-b border-line px-5" style={{ height: SHELL_BAR_H }}>
          <h1 className="font-semibold text-ink" style={{ fontSize: 16, letterSpacing: "-0.01em" }}>{title}</h1>
          <HeaderNotice className="px-4" />
          <NotificationsBell />
        </div>
      ) : (
        <NavHeader onBack={pop} title={title} />
      )}
      <div className="min-h-0 flex-1 overflow-y-auto">{children}</div>
    </div>
  );
}

// «Ещё» — корневой таб на мобайле (root) и push-экран на десктопе (из шапки дашборда).
// Здесь живёт всё, что не заслужило таба: профиль, база, команда, настройки, админка, карта.
// Именно это закрывает главный блокер навигации — раньше вход был только из шапки «Поиска».
function MoreScreen({ root = false }: { root?: boolean }) {
  const { me, push, pop, setTab } = useRoyNav();
  const dt = useDt();
  const [feedback, setFeedback] = useState(false);
  // «Спринты» — вкладка, а не роут стека: в нижнем баре места нет, поэтому дорога с телефона
  // живёт здесь, а бар подсвечивает «Ещё», пока открыт спринт (issue #682).
  const rowClass =
    "flex w-full items-center justify-between rounded-[10px] border border-line bg-surface px-4 py-3.5 text-left font-semibold text-ink transition-transform active:scale-[0.98]";
  const rows: { label: string; route: RoyRoute }[] = [
    { label: dt("База", "Knowledge base"), route: { view: "base" } },
    { label: dt("Команда", "Team"), route: { view: "team" } },
    { label: dt("Статистика", "Stats"), route: { view: "stats" } },
    { label: dt("Полезности", "Tools"), route: { view: "tools" } },
    { label: dt("Настройки", "Settings"), route: { view: "settings" } },
    { label: dt("Карта системы", "System map"), route: { view: "map" } },
  ];
  if (me?.is_admin) {
    rows.push({ label: dt("Админ", "Admin"), route: { view: "admin" } });
  }
  return (
    <div className="roy-pop flex h-full flex-col">
      {root
        ? <RoyHeader title={dt("Ещё", "More")} right={<HeaderActions />} />
        : <NavHeader onBack={pop} title={dt("Ещё", "More")} />}
      {me && (
        <div className="flex shrink-0 items-center gap-3 px-4 pb-3">
          <Avatar size={44}>{initials(me.name)}</Avatar>
          <div className="min-w-0">
            <div
              className="truncate font-semibold text-ink"
              style={{ fontSize: 15 }}
            >
              {me.name}
            </div>
            {me.username && (
              <div className="truncate text-ink-mute" style={{ fontSize: 13 }}>
                @{me.username}
              </div>
            )}
          </div>
        </div>
      )}
      <div className="min-h-0 flex-1 space-y-2.5 overflow-y-auto px-4 py-3">
        <button type="button" onClick={() => setTab("sprints")} className={rowClass} style={{ fontSize: 15 }}>
          {dt("Спринты", "Sprints")}
        </button>
        <button type="button" onClick={() => setTab("market")} className={rowClass} style={{ fontSize: 15 }}>
          {dt("Анализ рынка", "Market analysis")}
        </button>
        {rows.map((r) => (
          <button
            key={r.label}
            type="button"
            onClick={() => push(r.route)}
            className="flex w-full items-center justify-between rounded-[10px] border border-line bg-surface px-4 py-3.5 text-left font-semibold text-ink transition-transform active:scale-[0.98]"
            style={{ fontSize: 15 }}
          >
            {r.label}
          </button>
        ))}
        <button
          type="button"
          onClick={() => setFeedback(true)}
          className="flex w-full items-center justify-between rounded-[10px] border border-line bg-surface px-4 py-3.5 text-left font-semibold text-ink transition-transform active:scale-[0.98]"
          style={{ fontSize: 15 }}
        >
          {dt("Оставить фидбек", "Send feedback")}
        </button>
        <FeedbackDialog open={feedback} onOpenChange={setFeedback} />
      </div>
    </div>
  );
}

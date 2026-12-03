"use client";
import { flushSync } from "react-dom";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useDt, useLang, useRoyNav } from "../nav";
import type { DashboardData } from "../dash/useDashboardData";
import { StickerCard, stickerTransitionName } from "./StickerCard";
import { StickerCreate } from "./StickerCreate";
import { fmtDue } from "./stickerUi";
import { StickerAction, StickerTile } from "./StickerTile";
import styles from "./stickers.module.css";
import { ackSticker, archiveSticker, fetchStickers, fetchTask } from "@/lib/api";
import { recall, remember } from "@/lib/lastSeen";
import { deadlineLabel, deadlineShort, STEP_DONE_EVENT, STEP_REQUEST_EVENT, stepReminder } from "@/lib/passkeyStep";
import { isHotDue, myAddressee, orderStickers, stickerProgress } from "@/lib/stickers";
import { withViewTransition } from "@/lib/viewTransition";
import { isOverdue } from "@/lib/smartLists";
import type { BoardSticker } from "@/types";

// Доска стикеров главной. Три живых стикера считаются на месте («Вычитай встречи», «Разбери
// просрочку», «Привяжите вход по Touch ID» — только тому, у кого второй шаг входа не пройден; закрыть
// его нельзя, он гаснет сам после привязки), остальные — настоящие, с сервера (GET /stickers): задание или объявление от админа.

type LiveSticker = { key: string; tone: "blue" | "green" | "pink"; kind: string; title: string; body: string; due: string; hot?: boolean; action: string; onClick: () => void };

export function BoardWidget({ data, compact = false }: { data: DashboardData; compact?: boolean }) {
  const dt = useDt();
  const lang = useLang();
  const { me, setTab, openTasks, openTask, tasksVersion } = useRoyNav();
  const meId = me?.telegram_id ?? null;
  const isAdmin = !!me?.is_admin && !me?.is_demo;

  // Повторный заход — сразу с прошлыми стикерами, обновление в фоне (#906).
  const [stickers, setStickers] = useState<BoardSticker[] | null>(() => recall<BoardSticker[]>("home:stickers"));
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [open, setOpen] = useState<string | null>(null);
  // Стикер, который сейчас «превращается» в карточку или обратно: только у него есть
  // viewTransitionName, иначе одинаковые имена у двух элементов отменяют переход.
  const [morph, setMorph] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const pendingAcks = useRef(new Map<string, Promise<void>>());
  const finishedSummary = useRef<HTMLElement>(null);
  useEffect(() => { if (stickers) remember("home:stickers", stickers); }, [stickers]);
  // Палец привязан прямо сейчас: /me ещё старый, но напоминание уже не нужно.
  const [stepDone, setStepDone] = useState(false);
  useEffect(() => {
    const onDone = () => setStepDone(true);
    window.addEventListener(STEP_DONE_EVENT, onDone);
    return () => window.removeEventListener(STEP_DONE_EVENT, onDone);
  }, []);
  const reminder = stepDone ? null : stepReminder(me);

  useEffect(() => {
    let alive = true;
    fetchStickers()
      .then((list) => { if (alive) { setStickers(list); setFailed(false); } })
      .catch(() => { if (alive) setFailed(true); });
    return () => { alive = false; };
  }, [attempt, tasksVersion]);
  const reload = useCallback(() => setAttempt((n) => n + 1), []);

  const ordered = useMemo(() => orderStickers(stickers ?? [], meId), [stickers, meId]);
  const current = ordered.find((s) => s.id === open) ?? null;

  const review = data.reviewCount + data.pendingMeetings;
  const overdue = data.mine.filter((t) => isOverdue(t)).length;
  const live: LiveSticker[] = [
    ...(reminder ? [{
      key: "touchid", tone: "pink" as const, kind: dt("Напоминание · вход", "Reminder · sign-in"),
      title: dt("Привяжите вход по Touch ID", "Set up Touch ID sign-in"),
      body: reminder.required
        ? dt("Без него в Swarm не войти. Это займёт полминуты.", "You can't sign in to Swarm without it. It takes half a minute.")
        : dt(`${deadlineLabel(reminder.from, "ru")}, без него в Swarm не войти. Это займёт полминуты.`, `${deadlineLabel(reminder.from, "en")}, you won't be able to sign in to Swarm without it. It takes half a minute.`),
      due: deadlineShort(reminder.from, lang), hot: reminder.required, action: dt("Привязать", "Set up"),
      onClick: () => window.dispatchEvent(new Event(STEP_REQUEST_EVENT)),
    }] : []),
    ...(review > 0 ? [{ key: "review", tone: "blue" as const, kind: dt("Задание · сейчас", "Task · now"), title: dt("Вычитай встречи", "Review meetings"), body: dt(`${review} в очереди на вычитку.`, `${review} waiting for review.`), due: dt(`${review} в очереди`, `${review} queued`), action: dt("Вычитать", "Review"), onClick: () => setTab("cal") }] : []),
    ...(overdue > 0 ? [{ key: "overdue", tone: "green" as const, kind: dt("Задание · задачи", "Task · tasks"), title: dt("Разбери просрочку", "Clear overdue"), body: dt(`${overdue} задач со сроком в прошлом.`, `${overdue} tasks are past due.`), due: dt("сегодня", "today"), hot: true, action: dt("Открыть", "Open"), onClick: () => openTasks("mine", "all") }] : []),
  ];

  // Раскрытие: имя перехода ставим на стикер ДО снимка «было», в колбэке меняем на карточку.
  const expand = (id: string) => {
    flushSync(() => setMorph(id));
    withViewTransition(() => setOpen(id));
  };
  const collapse = () => {
    const id = open;
    withViewTransition(() => { setOpen(null); setMorph(id); });
  };

  const onAck = (id: string): Promise<void> => {
    const pending = pendingAcks.current.get(id);
    if (pending) return pending;
    const initiator = document.activeElement;
    const request = ackSticker(id).then(() => {
      const ackedAt = new Date().toISOString();
      const restoreFocus = !document.querySelector('[aria-modal="true"]') && (document.activeElement === initiator || document.activeElement === document.body);
      flushSync(() => setStickers((list) => list?.map((s) => s.id === id ? { ...s, addressees: s.addressees.map((a) => a.telegram_id === meId ? { ...a, done: true, acked_at: ackedAt } : a) } : s) ?? null));
      if (restoreFocus) finishedSummary.current?.focus({ preventScroll: true });
      reload();
    }).finally(() => { pendingAcks.current.delete(id); });
    pendingAcks.current.set(id, request);
    return request;
  };
  const onArchive = async (id: string) => {
    await archiveSticker(id);
    setOpen(null);
    reload();
  };
  const onOpenTask = async (taskId: string) => {
    const known = data.mine.find((t) => t.id === taskId);
    const task = known ?? await fetchTask(taskId).catch(() => null);
    setOpen(null);
    if (task) openTask(task);
    else openTasks("mine", "all");
  };

  const none = stickers != null && ordered.length === 0 && live.length === 0;
  const completed = (s: BoardSticker) => {
    const mine = myAddressee(s, meId);
    const { done, total } = stickerProgress(s);
    return mine ? mine.done : total > 0 && done === total;
  };
  const assignments = ordered.filter((s) => !completed(s) && s.kind === "task");
  const notices = ordered.filter((s) => !completed(s) && s.kind === "notice");
  const finished = ordered.filter(completed);
  const tile = (s: BoardSticker) => {
    const mine = myAddressee(s, meId);
    const doneForMe = completed(s);
    const { done, total } = stickerProgress(s);
    const hot = isHotDue(s.due_at, doneForMe);
    const kind = s.kind === "task" ? dt("Задание", "Assignment") : dt("Объявление", "Notice");
    return <StickerTile key={s.id} title={s.title} tone={s.tone} meta={s.due_at ? fmtDue(s.due_at, lang) : kind} hot={hot} completed={doneForMe}
      transitionName={morph === s.id && open !== s.id ? stickerTransitionName(s.id) : undefined}>
      {s.body && <p className={styles.body}>{s.body}</p>}
      <p className={styles.progress}>{kind}{mine ? ` · ${dt("для вас", "for you")}` : ""} · {doneForMe ? "✓ " : ""}{s.kind === "task" ? dt(`${done}/${total} выполнили`, `${done}/${total} done`) : dt(`${done}/${total} прочитали`, `${done}/${total} read`)}</p>
      <div className={styles.actions}>
        {s.kind === "task" && mine?.task_id && <StickerAction onClick={() => onOpenTask(mine.task_id!)}>{dt("Открыть задачу", "Open task")}</StickerAction>}
        {s.kind === "notice" && mine && !mine.done && <StickerAction onClick={() => onAck(s.id)}>{dt("Понятно", "Got it")}</StickerAction>}
        <button type="button" className={styles.more} aria-haspopup="dialog" onClick={() => expand(s.id)}>{dt("Участники и детали", "People and details")}</button>
      </div>
    </StickerTile>;
  };
  return (
    <div data-cockpit-compact={compact || undefined} className={styles.board}>
      {stickers == null && !failed && <div className={styles.grid}>{[0, 1].map((i) => <div key={i} className="roy-shim h-24 rounded-md" />)}</div>}
      <div className={styles.grid}>
        {live.map((s) => <StickerTile key={s.key} title={s.title} tone={s.tone} meta={s.due} hot={s.hot}>
          <p className={styles.body}>{s.body}</p>
          <div className={styles.actions}><StickerAction onClick={s.onClick}>{s.action}</StickerAction></div>
        </StickerTile>)}
        {assignments.map(tile)}
        {notices.map(tile)}
        {isAdmin && <button type="button" onClick={() => setCreating(true)} className={styles.add}>{dt("+ Добавить стикер", "+ Add sticker")}</button>}
      </div>
      {finished.length > 0 && <details className={styles.finished}><summary ref={finishedSummary}>{dt("Выполнено и прочитано", "Completed and read")} · {finished.length}</summary><div className={styles.grid}>{finished.map(tile)}</div></details>}
      {failed && stickers == null && <div className={styles.status} role="status">{dt("Стикеры не загрузились", "Stickers failed to load")}&nbsp;<button type="button" onClick={reload} className="font-medium text-primary hover:underline">{dt("Повторить", "Retry")}</button></div>}
      {none && !isAdmin && <div className={styles.status}>{dt("Стикеров пока нет", "No stickers yet")}</div>}
      {current && (
        <StickerCard sticker={current} meTelegramId={meId} isAdmin={isAdmin} onClose={collapse} onAck={onAck} onArchive={onArchive} onOpenTask={onOpenTask} />
      )}
      {creating && <StickerCreate onClose={() => setCreating(false)} onCreated={() => { setCreating(false); reload(); }} />}
    </div>
  );
}

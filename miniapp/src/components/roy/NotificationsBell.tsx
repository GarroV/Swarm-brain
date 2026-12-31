"use client";
import { useEffect, useState } from "react";
import { useRoyNav, useDt } from "./nav";
import { RoyIcon } from "./icons";
import { cn } from "@/lib/utils";
import { fetchTask, type SwarmNotification } from "@/lib/api";
import { useNotifications } from "./NotificationsProvider";
import { PresenceStrip } from "@/components/presence/PresenceStrip";
import { freezeNoticeText, freezeWindow } from "@/lib/maintenance";

// Колокольчик уведомлений: бейдж непрочитанных + поповер-лента, клик по строке открывает
// задачу. Поведение и оформление поповера — как у ProfileMenu (клик-вне, Esc, тот же попап),
// чтобы в оболочке было два одинаковых угловых контрола, а не два разных.

// Данные и опрос общие для всех экземпляров: NotificationsProvider в оболочке RoyApp.
const BADGE_MAX = 9;

function fmtWhen(iso: string, dt: (ru: string, en: string) => string): string {
  const then = new Date(iso).getTime();
  if (Number.isNaN(then)) return "";
  const mins = Math.floor((Date.now() - then) / 60_000);
  if (mins < 1) return dt("только что", "just now");
  if (mins < 60) return dt(`${mins} мин`, `${mins}m`);
  const hours = Math.floor(mins / 60);
  if (hours < 24) return dt(`${hours} ч`, `${hours}h`);
  const days = Math.floor(hours / 24);
  if (days === 1) return dt("вчера", "yesterday");
  if (days < 7) return dt(`${days} дн`, `${days}d`);
  return new Date(iso).toLocaleDateString(dt("ru-RU", "en-GB"), { day: "numeric", month: "short" });
}

export function NotificationsBell({ className }: { className?: string }) {
  const { openTask, toast } = useRoyNav();
  const dt = useDt();
  const [open, setOpen] = useState(false);
  const { items, unread, refresh: load, markRead } = useNotifications();
  const [loading, setLoading] = useState(false);
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open]);

  const toggle = () => {
    const next = !open;
    setOpen(next);
    if (next) void load();   // открыли — показываем свежее, а не то, что осталось с прошлого тика
  };

  const markAllRead = async () => {
    if (unread === 0) return;
    try {
      await markRead();
    } catch {
      toast(dt("Не удалось отметить прочитанным", "Could not mark as read"));
    }
  };

  const openFromNotification = async (n: SwarmNotification) => {
    setOpen(false);
    if (!n.read_at) void markRead([n.id]).catch(() => {});
    if (!n.task_id) return;
    setLoading(true);
    try {
      openTask(await fetchTask(n.task_id));
    } catch {
      toast(dt("Задача недоступна", "Task unavailable"));
    } finally {
      setLoading(false);
    }
  };

  const badge = unread > BADGE_MAX ? `${BADGE_MAX}+` : String(unread);
  const locale = dt("ru-RU", "en-GB");

  return (
    // Полоска присутствия стоит слева от колокольчика: колокольчик рендерится в шапке каждого
    // экрана, так полоска появляется везде без правки каждой шапки. Внешний div — раскладка
    // (className вызывающего), внутренний relative — якорь поповера, как было.
    <div className={cn("flex items-center gap-3", className)}>
      {/* Отступ от колокольчика — примерно полкружка (владелец 19.10): полоска не липнет к нему. */}
      <PresenceStrip className="mr-4" />
      <div className="relative">
      {open && (
        <>
          <button
            type="button"
            aria-label={dt("Закрыть уведомления", "Close notifications")}
            className="fixed inset-0 z-40 cursor-default"
            onClick={() => setOpen(false)}
          />
          <div
            role="dialog"
            aria-label={dt("Уведомления", "Notifications")}
            className={cn(
              "z-50 flex flex-col overflow-hidden rounded-[10px] border border-line bg-[var(--popover)] shadow-[0_24px_64px_-18px_rgba(0,0,0,.5)] dark:backdrop-blur-xl",
              // Мобайл: кнопка стоит у правого края, и поповер шириной 380px, привязанный к ней,
              // уезжает за ЛЕВЫЙ край экрана. Поэтому во всю ширину с полями; top — высота
              // мобильной шапки SearchScreen (pt-3 + аватар 36 + pb-2 = 56) плюс зазор.
              "fixed inset-x-3 top-[58px]",
              // Десктоп (lg+ — там живут полоса «← Главная» и дашборд): обычный поповер от кнопки.
              "lg:absolute lg:inset-x-auto lg:right-0 lg:top-full lg:mt-2 lg:w-[380px]",
            )}
            style={{ maxHeight: "min(520px, 70vh)" }}
          >
            <div className="flex shrink-0 items-center justify-between border-b border-line px-4 py-2.5">
              <span className="font-semibold text-ink" style={{ fontSize: 14 }}>
                {dt("Уведомления", "Notifications")}
              </span>
              {unread > 0 && (
                <button
                  type="button"
                  onClick={markAllRead}
                  className="font-semibold text-primary transition-opacity hover:opacity-70"
                  style={{ fontSize: 12 }}
                >
                  {dt("Прочитать все", "Mark all read")}
                </button>
              )}
            </div>

            <div className="min-h-0 flex-1 overflow-y-auto">
              {items.length === 0 ? (
                <p className="px-4 py-8 text-center text-ink-mute" style={{ fontSize: 13 }}>
                  {dt("Пока ничего нет", "Nothing yet")}
                </p>
              ) : (
                items.map((n) => (
                  <button
                    key={n.id}
                    type="button"
                    disabled={loading}
                    onClick={() => void openFromNotification(n)}
                    className={cn(
                      "flex w-full items-start gap-2.5 border-b border-line px-4 py-3 text-left transition-colors last:border-b-0 hover:bg-surface-2 disabled:opacity-60",
                      !n.read_at && "bg-primary/5",
                    )}
                  >
                    {/* Точка непрочитанного держит колонку и у прочитанных — иначе текст «прыгает». */}
                    <span
                      aria-hidden
                      className={cn("mt-1.5 size-2 shrink-0 rounded-full", n.read_at ? "bg-transparent" : "bg-primary")}
                    />
                    <span className="min-w-0 flex-1">
                      <span className="flex items-baseline justify-between gap-2">
                        <span className="truncate font-semibold text-ink" style={{ fontSize: 13 }}>
                          {n.type === "maintenance"
                            ? dt("Технические работы", "Scheduled maintenance")
                            : (n.task_title || dt("Задача", "Task"))}
                        </span>
                        <span className="shrink-0 text-ink-mute" style={{ fontSize: 11 }}>
                          {fmtWhen(n.created_at, dt)}
                        </span>
                      </span>
                      {/* Две строки максимум: лента остаётся сканируемой, полный текст — в задаче.
                          line-clamp именно на этом span, а не на вложенном: вложенный становится
                          -webkit-box и уносит текст на строку ниже имени автора. */}
                      {/* У работ — три строки: время + свой текст в две не влезают на мобилке. */}
                      <span
                        className={cn("mt-0.5 text-ink-soft", n.type === "maintenance" ? "line-clamp-3" : "line-clamp-2")}
                        style={{ fontSize: 12.5 }}
                      >
                        {/* У пинга нет автора и текста: событие системное, и «— : » выглядело бы поломкой. */}
                        {n.type === "maintenance" ? (
                          <MaintenanceLine n={n} dt={dt} locale={locale} />
                        ) : n.type === "task_reminder" || n.type === "task_due_soon" ? (
                          <span className="inline-flex items-center gap-1 font-semibold text-accent-ink">
                            <RoyIcon name="bell" size={11} />
                            {n.type === "task_due_soon"
                              ? dt("Срок завтра", "Due tomorrow")
                              : dt("Напоминание, которое ты поставил", "The reminder you set")}
                          </span>
                        ) : n.type === "task_assigned" || n.type === "task_status_changed" ? (
                          <>
                            <span className="font-semibold">{n.actor_name}</span>{" "}
                            {n.type === "task_assigned"
                              ? dt("назначил(а) тебя исполнителем", "assigned you to this task")
                              : dt("закрыл(а) задачу", "marked the task done")}
                          </>
                        ) : (
                          <>
                            <span className="font-semibold">{n.actor_name}</span>{": "}{n.content}
                          </>
                        )}
                      </span>
                    </span>
                  </button>
                ))
              )}
            </div>
          </div>
        </>
      )}

      <button
        type="button"
        onClick={toggle}
        aria-label={
          unread > 0
            ? dt(`Уведомления, непрочитанных: ${unread}`, `Notifications, ${unread} unread`)
            : dt("Уведомления", "Notifications")
        }
        aria-expanded={open}
        className={cn(
          "relative flex size-10 items-center justify-center rounded-full border border-line bg-surface shadow-[0_4px_14px_-8px_rgba(27,32,40,.25)] transition-colors hover:bg-surface-2 active:scale-[0.97] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]",
          // Пульсирующее кольцо, пока есть непрочитанные (issue #803); без анимации при reduced-motion.
          unread > 0 && "roy-bell-pulse",
        )}
      >
        {/* Покачивание при непрочитанном (issue #609): раз в ~9 с, короткое — привлекает взгляд,
            но не дёргает постоянно. «Уменьшить движение» гасит его целиком (globals.css). */}
        <RoyIcon
          name="bell"
          size={20}
          className={cn("text-ink-soft", unread > 0 && "roy-bell-nudge")}
        />
        {unread > 0 && (
          <span
            className="absolute -right-1 -top-1 flex min-w-[17px] items-center justify-center rounded-full bg-primary px-1 font-bold text-primary-foreground"
            style={{ fontSize: 10, height: 17, lineHeight: "17px" }}
          >
            {badge}
          </span>
        )}
      </button>
      </div>
    </div>
  );
}

// Строка «плановые работы»: когда, на сколько и свой текст. Время — местное, у смотрящего.
function MaintenanceLine({
  n,
  dt,
  locale,
}: {
  n: SwarmNotification;
  dt: (ru: string, en: string) => string;
  locale: string;
}) {
  const w = freezeWindow(n.payload, locale);
  const text = dt(n.payload?.message_ru ?? "", n.payload?.message_en ?? "");
  const when = !w
    ? ""
    : w.phase === "cancelled"
    ? dt("Отменено", "Cancelled")
    : dt(
      `${w.start}–${w.end}, ${w.minutes} мин${w.phase === "running" ? " · идут сейчас" : w.phase === "over" ? " · завершены" : ""}`,
      `${w.start}–${w.end}, ${w.minutes} min${w.phase === "running" ? " · in progress" : w.phase === "over" ? " · done" : ""}`,
    );
  return (
    <>
      <span className="inline-flex items-center gap-1 font-semibold text-accent-ink">
        <RoyIcon name="warn" size={11} />
        {when || dt("Время уточняется", "Time to be confirmed")}
      </span>
      {" "}
      {/* Без своего текста — шаблон владельца (lib/maintenance, тот же у плашки). Без окна
          времени шаблон не собрать — тогда прежняя общая фраза. */}
      {text || (w
        ? dt(freezeNoticeText(w).ru, freezeNoticeText(w).en)
        : dt(
          "Изменения на время работ не принимаются — чтение работает.",
          "Changes are paused during the work — reading still works.",
        ))}
    </>
  );
}

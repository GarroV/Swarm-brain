// Подстановки текстов уведомлений бота. Сами тексты — в словарях `i18n/locales/*.ts`
// (ключи `notice.*`): правятся там, ядро их только рендерит. Часть профиля бота (bot-profile.ts, D029).
//
// Правило проекта: новый пользовательский текст заводится сразу в каждом словаре, английский
// приоритетный. Пустая строка = пустое сообщение в Telegram, то есть ровно тот молчаливый отказ,
// против которого блок и заведён; полноту держат i18n/i18n.test.ts и notices.test.ts.
//
// Подстановки: {title} (название встречи), {bot} (имя бота из профиля), {door_wait} (сколько
// секунд бот ждёт у двери, из профиля), {guest_wait} (сколько минут бот ждёт открытия комнаты
// Контур.Толка для гостей, из профиля) — имя и тайминги в текст не вписываются, иначе разъедутся
// с профилем молча. Техническая причина (`detail`) добавляется отдельной строкой в renderNotice.
// Разметка — HTML (parse_mode: "HTML"): допустимы <b>, <i>, <code>.
import { BOT_PROFILE } from "./bot-profile.ts";
import type { MessageKey } from "./i18n/locales/index.ts";
import type { Lang } from "./i18n/registry.ts";
import { type Params, t } from "./i18n/translate.ts";
import type { NoticeKind } from "./notices.ts";

/** Ключ текста. Отличается от kind только у двери: у неё первое сообщение и последнее — разные. */
export type NoticeTextKey = NoticeKind | "door_waiting_last";

/** Ключ словаря для вида отказа. */
export function noticeMessageKey(key: NoticeTextKey): MessageKey {
  return `notice.${key}`;
}

/** Подстановки из профиля бота: имя и тайминги двери/гостевой комнаты. {title} остаётся рендеру. */
export function botParams(): Params {
  return {
    bot: BOT_PROFILE.name,
    door_wait: BOT_PROFILE.door.waitSeconds,
    guest_wait: BOT_PROFILE.guestRoom.waitMinutes,
  };
}

/** Чем заменить название встречи, когда его нет. */
export function noTitle(lang: Lang): string {
  return t(lang, "notice.no_title");
}

/** Подпись к технической причине, которая приписывается отдельной строкой. */
export function detailLabel(lang: Lang): string {
  return t(lang, "notice.detail_label");
}

/**
 * Сторож оборванной записи (swarm-bot/lib/recording-watchdog.ts): бот замолчал посреди встречи.
 * `title` — уже экранированный для HTML.
 */
export function botSilentAlert(lang: Lang, title: string | null): string {
  return t(lang, "notice.bot_silent", { ...botParams(), title: title ?? noTitle(lang) });
}

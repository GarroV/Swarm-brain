// Блок notices. Здесь проверяется то, за что блок отвечает целиком: молчаливых отказов не бывает,
// а поток уведомлений человеку конечен.
//
// Блокирующие по смыслу, а не по стилю:
//   • «потолок считает сервер» — решение принимается ТОЛЬКО по журналу отправок. Пока номер
//     попытки брался из тела запроса, потолка не было вовсе: зацикленный контейнер шлёт
//     «попытка 1» сколько угодно раз, и человек получает поток сообщений в личку.
//   • «у каждого отказа есть текст на обоих языках» — структурный. Добавить kind и забыть текст
//     легко, и наружу это выходит пустым сообщением в Telegram, то есть тем самым молчаливым
//     отказом, ради которого блок и заведён.
import { assert, assertEquals, assertThrows } from "https://deno.land/std@0.224.0/assert/mod.ts";
import {
  DOOR_MAX_ATTEMPTS,
  DOOR_REPEAT_SECONDS,
  DOOR_WAIT_SECONDS,
  isPreMeetingKind,
  MAX_DETAIL_CHARS,
  MAX_PER_MEETING,
  MAX_PER_RECIPIENT_PER_DAY,
  MAX_TITLE_CHARS,
  MAX_UNBOUND_PER_RECIPIENT_PER_DAY,
  NOTICE_KINDS,
  NOTICE_LANGS,
  NOTICE_LIMITS,
  NoticeError,
  parseNotice,
  PRE_MEETING_KINDS,
  renderNotice,
  scheduleAfter,
  STALE_SENDING_SECONDS,
} from "./notices.ts";
import { botParams, noticeMessageKey, type NoticeTextKey, noTitle } from "./bot-notice-texts.ts";
import { t } from "./i18n/translate.ts";
import { BOT_PROFILE } from "./bot-profile.ts";

/** Языки, чьи формулировки проверяются по смыслу (регулярками): пробный третий язык — заглушка, смысл не проверяем. */
const REVIEWED_LANGS = ["en", "ru"] as const;

const MEETING_ID = "5f0c6b1e-8a2d-4c3f-9b7e-1d2a3c4b5e6f";
const KEY = "abc123@google.com:2026-09-23";

/** Тело запроса нужной формы: у встречных видов — meeting_id, у до-встречных — ключ календаря. */
function body(over: Record<string, unknown> = {}): Record<string, unknown> {
  const kind = (over.kind ?? "door_waiting") as string;
  const base = (PRE_MEETING_KINDS as readonly string[]).includes(kind)
    ? { kind, meeting_key: KEY, title: "Weekly sync" }
    : { kind, meeting_id: MEETING_ID };
  return { ...base, ...over };
}

function notice(over: Record<string, unknown> = {}) {
  return parseNotice(body(over));
}

// ── Дверь и потолки ───────────────────────────────────────────────────────────
//
// Решение «отправлять или хватит» принимает база (meeting_notice_reserve), потому что только
// там счёт и вставка идут одной транзакцией. Здесь — величины, которые ей передаются, и что
// бот делает после отправки. Сами потолки под параллельным натиском держит живой смоук
// (scripts/scriba-notices-smoke.ts).

Deno.test("дверь: после первого уведомления — ждать повтора 3 минуты", () => {
  assertEquals(scheduleAfter("door_waiting", 1), { shouldLeave: false, nextReminderInSeconds: DOOR_REPEAT_SECONDS });
});

Deno.test("БЛОКИРУЮЩИЙ: после повтора у двери — уходить, третьего напоминания не обещано", () => {
  assertEquals(scheduleAfter("door_waiting", DOOR_MAX_ATTEMPTS), { shouldLeave: true, nextReminderInSeconds: null });
});

Deno.test("терминальные отказы велят уйти сразу и повтора не обещают", () => {
  for (const kind of NOTICE_KINDS.filter((k) => k !== "door_waiting" && k !== "guest_access_waiting")) {
    assertEquals(scheduleAfter(kind, 1), { shouldLeave: true, nextReminderInSeconds: null }, kind);
  }
});

Deno.test("дверь: расписание — 90 секунд до сигнала, 180 до повтора, всего две попытки", () => {
  assertEquals(DOOR_WAIT_SECONDS, 90);
  assertEquals(DOOR_REPEAT_SECONDS, 180);
  assertEquals(DOOR_MAX_ATTEMPTS, 2);
});

Deno.test("БЛОКИРУЮЩИЙ: база получает все потолки, и они конечны", () => {
  // Функция базы отвергает неполный набор. Пропавший ключ здесь — это 503 на каждом вызове,
  // то есть человек не узнал бы ни об одном отказе.
  const keys = ["door_max", "per_kind", "per_meeting", "per_day", "unbound_per_day", "day_seconds", "stale_seconds"];
  assertEquals(Object.keys(NOTICE_LIMITS).sort(), [...keys].sort());
  for (const [key, value] of Object.entries(NOTICE_LIMITS)) {
    assert(Number.isInteger(value) && value > 0, `${key}=${value}`);
  }
  assertEquals(NOTICE_LIMITS.door_max, 2, "повтор у двери ровно один");
  assert(MAX_UNBOUND_PER_RECIPIENT_PER_DAY < MAX_PER_RECIPIENT_PER_DAY);
  assert(MAX_PER_MEETING < MAX_PER_RECIPIENT_PER_DAY);
  assert(STALE_SENDING_SECONDS >= 60, "зависшую отправку нельзя признать неудачной, пока Telegram ещё может ответить");
});

Deno.test("БЛОКИРУЮЩИЙ: номер попытки из тела запроса не принимается вовсе", () => {
  // Пока он принимался, «потолок» держался на добросовестности бота: пришли `attempt: 1`
  // трижды — и человек получил три сообщения, а сервер отчитался, что всё в порядке.
  for (const attempt of [1, 2, 99]) {
    const e = assertThrows(() => notice({ attempt }), NoticeError, undefined, `attempt=${attempt}`);
    assertEquals(e.status, 400);
    assert(e.message.includes("server"), `в отказе должно быть сказано, что попытку считает сервер: ${e.message}`);
  }
});

// ── Разбор запроса: встреча названа, мусор отвергается внятно ─────────────────

Deno.test("БЛОКИРУЮЩИЙ: встречный отказ без meeting_id не принимается — сверять было бы не с чем", () => {
  for (const kind of NOTICE_KINDS.filter((k) => !isPreMeetingKind(k))) {
    for (const bad of [undefined, null, "", "not-a-uuid", 42, KEY]) {
      const e = assertThrows(
        () => parseNotice({ kind, meeting_id: bad, detail: "x" }),
        NoticeError,
        undefined,
        `${kind} meeting_id=${JSON.stringify(bad)}`,
      );
      assertEquals(e.status, 400);
      assert(e.message.includes("meeting_id"), e.message);
    }
  }
  const parsed = notice({ kind: "no_audio" });
  assertEquals(parsed.scope, { type: "meeting", meetingId: MEETING_ID });
});

Deno.test("БЛОКИРУЮЩИЙ: у встречного отказа название не принимается — его берёт сервер из встречи", () => {
  const e = assertThrows(() => notice({ kind: "door_denied", title: "Salary review" }), NoticeError);
  assertEquals(e.status, 400);
  assert(e.message.includes("title"), e.message);
});

Deno.test("до-встречный отказ: строки встречи ещё нет — ключ календаря обязателен, meeting_id нет", () => {
  for (const kind of PRE_MEETING_KINDS) {
    assertEquals(notice({ kind }).scope, { type: "calendar", meetingKey: KEY });
    for (const bad of [undefined, "", "   ", 42]) {
      const e = assertThrows(() => parseNotice({ kind, meeting_key: bad }), NoticeError);
      assertEquals(e.status, 400);
      assert(e.message.includes("meeting_key"), e.message);
    }
    const withId = assertThrows(() => notice({ kind, meeting_id: MEETING_ID }), NoticeError);
    assertEquals(withId.status, 400);
  }
});

Deno.test("неизвестный kind отвергается и перечисляет допустимые", () => {
  const e = assertThrows(() => notice({ kind: "everything_is_fine" }), NoticeError);
  assertEquals(e.status, 400);
  assert(e.message.includes("everything_is_fine"), "в отказе должно быть видно, что именно прислали");
  assert(e.message.includes("door_waiting"), "в отказе должен быть список допустимых kind");
});

Deno.test("страница ошибки Meet — свои виды, а не «хост отклонил»: сервер их принимает и привязывает к встрече", () => {
  for (const kind of ["door_blocked", "meeting_unavailable"]) {
    const parsed = notice({ kind });
    assertEquals(parsed.kind, kind);
    assertEquals(parsed.scope.type, "meeting");
  }
});

Deno.test("текст страницы ошибки не говорит, что кто-то отклонил вход, и говорит, что сделать", () => {
  for (const lang of REVIEWED_LANGS) {
    const blocked = renderNotice(notice({ kind: "door_blocked", lang }), null, 1);
    const unavailable = renderNotice(notice({ kind: "meeting_unavailable", lang }), null, 1);
    const denied = renderNotice(notice({ kind: "door_denied", lang }), null, 1);
    for (const text of [blocked, unavailable]) {
      assert(!/declined|отклонил/i.test(text), `${lang}: никто не отклонял — ${text}`);
      assert(text !== denied, `${lang}: текст совпал с отказом хоста`);
    }
    assert(
      blocked.includes(lang === "en" ? "Open" : "«Открытый»"),
      `${lang}: не сказано, какой доступ открыть — ${blocked}`,
    );
    assert(/account|аккаунт/i.test(blocked), `${lang}: не сказано про аккаунт бота — ${blocked}`);
    assert(/link|ссылк/i.test(unavailable), `${lang}: не сказано проверить ссылку — ${unavailable}`);
  }
});

Deno.test("Контур.Толк: комната закрыта для гостей — свой вид, привязан к встрече", () => {
  const parsed = notice({ kind: "guest_access_closed" });
  assertEquals(parsed.kind, "guest_access_closed");
  assertEquals(parsed.scope.type, "meeting");
});

Deno.test("БЛОКИРУЮЩИЙ: текст «комната закрыта для гостей» называет причину и время ожидания из профиля, а не хоста", () => {
  for (const lang of REVIEWED_LANGS) {
    const text = renderNotice(notice({ kind: "guest_access_closed", lang }), null, 1);
    assert(!/declined|отклонил/i.test(text), `${lang}: никто не отклонял — ${text}`);
    assert(
      /external participants|guest|внешних участников|гост/i.test(text),
      `${lang}: не сказано про гостевой доступ — ${text}`,
    );
    // Время ожидания — из профиля, а не захардкожено: тест ловит рассинхрон текста с числом.
    assert(
      text.includes(String(BOT_PROFILE.guestRoom.waitMinutes)),
      `${lang}: время ожидания не подставилось из профиля (${BOT_PROFILE.guestRoom.waitMinutes} мин) — ${text}`,
    );
  }
});

Deno.test("БЛОКИРУЮЩИЙ: ранний «стук» guest_access_waiting — встречный вид, просит открыть доступ, бота не прогоняет", () => {
  const parsed = notice({ kind: "guest_access_waiting" });
  assertEquals(parsed.scope.type, "meeting");
  assertEquals(scheduleAfter("guest_access_waiting", 1), { shouldLeave: false, nextReminderInSeconds: null });
  for (const lang of REVIEWED_LANGS) {
    const text = renderNotice(notice({ kind: "guest_access_waiting", lang }), "Weekly", 1);
    assert(text.includes("Weekly") && !text.includes("{"), `${lang}: подстановки не заполнены — ${text}`);
    assert(/external participants|внешних участников/i.test(text), `${lang}: не сказано, что открыть — ${text}`);
  }
});

Deno.test("вход аккаунта бота слетел (T175) — свой вид, привязан к встрече", () => {
  const parsed = notice({ kind: "account_signin_required" });
  assertEquals(parsed.kind, "account_signin_required");
  assertEquals(parsed.scope.type, "meeting");
});

Deno.test("текст «вход бота слетел» не винит хоста и доступ встречи, а говорит, кому и что сделать", () => {
  for (const lang of REVIEWED_LANGS) {
    const text = renderNotice(notice({ kind: "account_signin_required", lang }), null, 1);
    const blocked = renderNotice(notice({ kind: "door_blocked", lang }), null, 1);
    assert(text !== blocked, `${lang}: текст совпал со «страницей ошибки»`);
    assert(!/declined|отклонил/i.test(text), `${lang}: никто не отклонял — ${text}`);
    assert(!/Meeting access|доступ к встрече/i.test(text), `${lang}: доступ встречи тут ни при чём — ${text}`);
    assert(/Google account|аккаунт Google/i.test(text), `${lang}: не сказано, что дело в аккаунте бота — ${text}`);
    assert(/sign .*in again|войти заново|заново войти/i.test(text), `${lang}: не сказано, что сделать — ${text}`);
  }
});

Deno.test("тело без kind и тело не-объект отвергаются, а не проглатываются", () => {
  for (const bad of [null, "door_waiting", 42, [], {}, { kind: "" }, { kind: 7 }]) {
    const e = assertThrows(() => parseNotice(bad), NoticeError, undefined, `тело ${JSON.stringify(bad)}`);
    assertEquals(e.status, 400);
  }
});

Deno.test("join_failed без detail отвергается: «не смог зайти» без причины бесполезно человеку", () => {
  const e = assertThrows(() => notice({ kind: "join_failed" }), NoticeError);
  assertEquals(e.status, 400);
  assert(e.message.includes("detail"), e.message);
});

Deno.test("язык: ru остаётся ru, всё прочее падает в английский", () => {
  assertEquals(notice({ lang: "ru" }).lang, "ru");
  assertEquals(notice({ lang: "RU-ru" }).lang, "ru");
  assertEquals(notice({ lang: "sr" }).lang, "en");
  assertEquals(notice().lang, "en");
});

Deno.test("длинные название и причина обрезаются, а не улетают простынёй в чат", () => {
  const parsed = notice({
    kind: "no_conference_link",
    title: "т".repeat(MAX_TITLE_CHARS + 50),
    detail: "d".repeat(MAX_DETAIL_CHARS + 50),
  });
  assert(parsed.title !== null && parsed.title.length <= MAX_TITLE_CHARS);
  assert(parsed.detail !== null && parsed.detail.length <= MAX_DETAIL_CHARS);
});

Deno.test("пустое название — это отсутствие названия, а не пустая строка в сообщении", () => {
  assertEquals(notice({ kind: "no_owner", title: "   " }).title, null);
  assertEquals(notice({ kind: "no_owner", title: 42 }).title, null);
});

// ── Тексты: оба языка у каждого отказа ────────────────────────────────────────

Deno.test("БЛОКИРУЮЩИЙ: у каждого отказа есть непустой текст на английском и на русском", () => {
  const keys = [...NOTICE_KINDS, "door_waiting_last"];
  for (const key of keys) {
    for (const lang of NOTICE_LANGS) {
      const text = t(lang, noticeMessageKey(key as NoticeTextKey), { ...botParams(), title: "T" });
      assert(
        typeof text === "string" && text.trim().length >= 20,
        `текст «${key}» на ${lang} пустой или слишком короткий, чтобы что-то объяснить`,
      );
    }
    assert(
      t("en", noticeMessageKey(key as NoticeTextKey), { ...botParams(), title: "T" }) !==
        t("ru", noticeMessageKey(key as NoticeTextKey), { ...botParams(), title: "T" }),
      `«${key}»: русский текст совпадает с английским — перевод не заведён, а скопирован`,
    );
  }
  for (const lang of NOTICE_LANGS) {
    assert(noTitle(lang).trim().length > 0, `нет замены названию на ${lang}`);
  }
});

Deno.test("каждый отказ рендерится на обоих языках без незакрытых подстановок", () => {
  for (const kind of NOTICE_KINDS) {
    for (const lang of NOTICE_LANGS) {
      for (const title of ["Weekly sync", null]) {
        // detail для join_failed обязателен, остальные рендерим БЕЗ него: иначе приписанная
        // строка с причиной делает непустым даже пустой шаблон, и тест зеленеет впустую.
        const detail = kind === "join_failed" ? "connection reset" : null;
        const text = renderNotice(notice({ kind, lang, detail }), title, 1);
        assert(text.trim().length >= 20, `${kind}/${lang}: сообщение пустое или бессодержательное`);
        assert(!/\{[a-z_]+\}/.test(text), `${kind}/${lang}: осталась подстановка — ${text}`);
        assert(!text.includes("null"), `${kind}/${lang}: в текст протекло null — ${text}`);
      }
    }
  }
});

Deno.test("у двери первое и последнее сообщения разные: повтор обязан сказать, что он последний", () => {
  const first = renderNotice(notice(), "Weekly sync", 1);
  const last = renderNotice(notice(), "Weekly sync", 2);
  assert(first !== last, "повтор дословно повторяет первое сообщение — человек не узнает, что бот уходит");
});

Deno.test("название встречи экранируется: разметка из календаря не ломает сообщение", () => {
  const text = renderNotice(notice({ kind: "no_audio" }), "<b>Совет</b> & co", 1);
  assert(text.includes("&lt;b&gt;"), `тег из названия должен быть экранирован: ${text}`);
  assert(text.includes("&amp;"), `амперсанд из названия должен быть экранирован: ${text}`);
});

Deno.test("нет названия — подставляется внятная замена, а не пустота", () => {
  for (const lang of REVIEWED_LANGS) {
    const text = renderNotice(notice({ kind: "door_denied", lang }), null, 1);
    assert(text.includes(noTitle(lang)), `${lang}: замена названию не подставилась — ${text}`);
  }
});

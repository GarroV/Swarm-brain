// Проверки серверных словарей (этап 3 плана GarroV/backlog#1527): паритет ключей, русский вывод
// не изменился, третий язык входит файлом без правки логики.
import { assert, assertEquals, assertThrows } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { NOTICE_KINDS, renderNotice } from "../notices.ts";
import { botSilentAlert, detailLabel, noTitle } from "../bot-notice-texts.ts";
import { LOCALES, type MessageKey, type Messages } from "./locales/index.ts";
import { FALLBACK_LANG, intlTag, isLang, LANGS, resolveLang, serverLocale } from "./registry.ts";
import { setupHelp, type SetupHelpKey } from "../setup-help.ts";
import { createTranslator, interpolate } from "./translate.ts";

const PLACEHOLDER = /\{(\w+)\}/g;

function placeholders(text: string): string[] {
  return [...new Set([...text.matchAll(PLACEHOLDER)].map((m) => m[1]))].sort();
}

/** Нарушения паритета словаря с эталоном (запасным языком). Чистая функция — её же гоняет проверка на порче. */
export function parityProblems(reference: Messages, candidate: Partial<Messages>, lang: string): string[] {
  const problems: string[] = [];
  for (const key of Object.keys(reference) as MessageKey[]) {
    const text = candidate[key];
    if (text === undefined) problems.push(`${lang}: нет ключа ${key}`);
    else if (text.trim() === "") problems.push(`${lang}: пустое значение ${key}`);
    else if (placeholders(text).join() !== placeholders(reference[key]).join()) {
      problems.push(`${lang}: подстановки ${key} не совпадают с ${FALLBACK_LANG}`);
    }
  }
  for (const key of Object.keys(candidate)) {
    if (!(key in reference)) problems.push(`${lang}: лишний ключ ${key}`);
  }
  return problems;
}

const reference = LOCALES[FALLBACK_LANG].messages;

Deno.test("БЛОКИРУЮЩИЙ: у каждого языка реестра тот же набор ключей и подстановок, что у запасного", () => {
  assertEquals(LANGS[0], FALLBACK_LANG);
  for (const lang of LANGS) {
    assertEquals(parityProblems(reference, LOCALES[lang].messages, lang), []);
  }
});

Deno.test("проверка паритета краснеет на сломанном словаре", () => {
  const broken = { ...reference } as Record<string, string>;
  const first = Object.keys(reference)[0];
  const second = Object.keys(reference)[1];
  delete broken[first];
  broken[second] = "";
  broken["notice.extra"] = "x";
  broken["notice.captcha"] = "no placeholders";
  const problems = parityProblems(reference, broken, "xx");
  assert(problems.some((p) => p.includes(`нет ключа ${first}`)), problems.join("\n"));
  assert(problems.some((p) => p.includes(`пустое значение ${second}`)), problems.join("\n"));
  assert(problems.some((p) => p.includes("лишний ключ notice.extra")), problems.join("\n"));
  assert(problems.some((p) => p.includes("подстановки notice.captcha")), problems.join("\n"));
});

Deno.test("БЛОКИРУЮЩИЙ: русский вывод уведомлений бота не изменился (эталон снят до переноса в словари)", async () => {
  const golden: Record<string, string> = JSON.parse(
    await Deno.readTextFile(new URL("./notice-golden.json", import.meta.url)),
  );
  const actual: Record<string, string> = {};
  for (const lang of ["en", "ru"] as const) {
    for (const kind of NOTICE_KINDS) {
      for (const attempt of [1, 2]) {
        const base = { kind, scope: { type: "calendar", meetingKey: "k" }, title: null, lang } as const;
        actual[`${lang}|${kind}|${attempt}|plain`] = renderNotice(
          { ...base, detail: null },
          "Team <sync> & Co",
          attempt,
        );
        actual[`${lang}|${kind}|${attempt}|detail`] = renderNotice({ ...base, detail: "boom <x>" }, null, attempt);
      }
    }
    actual[`${lang}|silent`] = botSilentAlert(lang, null);
    actual[`${lang}|detail_label`] = detailLabel(lang);
  }
  assertEquals(Object.keys(actual).length, Object.keys(golden).length);
  assert(Object.keys(golden).some((k) => k.startsWith("ru|")), "эталон без русских строк — проверка пустая");
  for (const [key, text] of Object.entries(golden)) assertEquals(actual[key], text, key);
});

Deno.test("БЛОКИРУЮЩИЙ: подсказки подключения не изменились (эталон до переноса)", async () => {
  const golden: Record<string, unknown> = JSON.parse(
    await Deno.readTextFile(new URL("./setup-golden.json", import.meta.url)),
  );
  const keys = Object.keys(golden).filter((k) => k.startsWith("setup|"));
  assert(keys.length === 18, "эталон подсказок неполный — проверка пустая");
  for (const key of keys) {
    const [, name, html] = key.split("|");
    assertEquals(setupHelp(name as SetupHelpKey, html === "true"), golden[key], key);
  }
});

Deno.test("язык приводится по реестру: точный код, база региона, неизвестный — запасной", () => {
  assertEquals(resolveLang("ru"), "ru");
  assertEquals(resolveLang(" RU-ru "), "ru");
  assertEquals(resolveLang("en_US"), "en");
  assertEquals(resolveLang("sr"), FALLBACK_LANG);
  assertEquals(resolveLang(undefined), FALLBACK_LANG);
  assertEquals(resolveLang(42), FALLBACK_LANG);
  assert(isLang("ru") && !isLang("toString") && !isLang("__proto__"));
});

Deno.test("подстановка за один проход: значение с {x} не разбирается повторно, пропущенное — ошибка", () => {
  assertEquals(interpolate("a {x} b", { x: "{y}", y: "no" }), "a {y} b");
  assertEquals(interpolate("n={n}", { n: 0 }), "n=0");
  assertThrows(() => interpolate("a {x}", {}, "k"), Error, "{x}");
});

// ── Третий язык: сторож плана (#1527, этап 7) ─────────────────────────────────

/** Пробный язык: словарь-заглушка, собранный из запасного. В реестр не входит. */
function stubLocale(code: string): Messages {
  return Object.fromEntries(Object.entries(reference).map(([k, v]) => [k, `[${code}] ${v}`])) as Messages;
}

Deno.test("БЛОКИРУЮЩИЙ: третий язык входит словарём — паритет, перевод и рендер без правки логики", () => {
  const stub = stubLocale("xx");
  assertEquals(parityProblems(reference, stub, "xx"), []);
  const translate = createTranslator({ en: reference, xx: stub });
  for (const key of Object.keys(reference) as MessageKey[]) {
    const params = Object.fromEntries(placeholders(reference[key]).map((name) => [name, `<${name}>`]));
    assertEquals(translate("xx", key, params), `[xx] ${translate("en", key, params)}`);
  }
});

Deno.test("язык без перевода ключа показывает английский, а не ключ и не русский; нет и там — ошибка", () => {
  const partial = { "notice.captcha": "[xx] captcha" } as Partial<Messages>;
  const translate = createTranslator({ en: reference, xx: partial });
  const params = { bot: "B", title: "T" };
  assertEquals(translate("xx", "notice.captcha", params), "[xx] captcha");
  assertEquals(translate("xx", "notice.no_audio", params), translate("en", "notice.no_audio", params));
  assertEquals(translate("zz", "notice.no_audio", params), translate("en", "notice.no_audio", params));
  assertThrows(() => createTranslator({ en: {} })("en", "notice.captcha"), Error, "no text");
});

Deno.test("рендер уведомления для языка вне реестра — английский", () => {
  const text = renderNotice(
    { kind: "captcha", scope: { type: "calendar", meetingKey: "k" }, title: null, lang: "sr" as never, detail: null },
    null,
    1,
  );
  assertEquals(text.includes(noTitle("en")), true);
});

Deno.test("форматы по языку через Intl: сообщения получателю по умолчанию идут в ru-RU, у каждого языка есть тег", () => {
  assertEquals(serverLocale(), "ru-RU");
  const date = new Date(Date.UTC(2026, 11, 31, 12));
  const opts = { day: "numeric", month: "long", timeZone: "UTC" } as const;
  assertEquals(date.toLocaleDateString(serverLocale(), opts), "31 декабря");
  assertEquals(date.toLocaleDateString(intlTag("en"), opts), "December 31");
  for (const lang of LANGS) assert(intlTag(lang).length >= 2, `${lang}: нет тега Intl`);
});

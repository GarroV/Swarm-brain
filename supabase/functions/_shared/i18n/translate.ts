// Перевод по ключу на сервере. Чистое ядро: словари приходят параметром, поэтому проверки могут
// подставить пробный язык, не трогая реестр. Нет перевода на язык — берётся запасной (английский),
// а не ключ и не русский; нет и в запасном — громкая ошибка, а не пустое сообщение в Telegram.
import { FALLBACK_LANG, LOCALES, type MessageKey, type Messages } from "./locales/index.ts";
import { resolveLang } from "./registry.ts";

export type Params = Readonly<Record<string, string | number>>;
export type Catalogs = Readonly<Record<string, Partial<Messages>>>;

const PLACEHOLDER = /\{(\w+)\}/g;

/** Подставить `{имя}` за один проход: значение повторно не разбирается, так что `{x}` в данных безопасен. */
export function interpolate(template: string, params: Params = {}, key = "<template>"): string {
  return template.replace(PLACEHOLDER, (_whole, name: string) => {
    if (!Object.hasOwn(params, name)) throw new Error(`i18n: no value for {${name}} in "${key}"`);
    return String(params[name]);
  });
}

/** Переводчик над набором словарей; `fallback` — код запасного языка из того же набора. */
export function createTranslator(catalogs: Catalogs, fallback: string = FALLBACK_LANG) {
  return (lang: string, key: MessageKey, params?: Params): string => {
    const template = catalogs[lang]?.[key] ?? catalogs[fallback]?.[key];
    if (template === undefined || template === "") throw new Error(`i18n: no text for "${key}" in "${lang}"`);
    return interpolate(template, params, key);
  };
}

const translate = createTranslator(
  Object.fromEntries(Object.entries(LOCALES).map(([code, locale]) => [code, locale.messages])),
);

/** Текст на языке человека: `lang` можно передавать сырым — он приводится к языку реестра. */
export function t(lang: unknown, key: MessageKey, params?: Params): string {
  return translate(resolveLang(lang), key, params);
}

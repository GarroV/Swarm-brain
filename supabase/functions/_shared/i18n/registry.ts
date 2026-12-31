// Язык человека на сервере: список языков берётся из реестра словарей (locales/index.ts), а не из
// закрытых типов "ru" | "en" по коду. Сравнений с кодом языка в логике быть не должно —
// i18n-guard.test.ts держит это сторожем.
import { FALLBACK_LANG, type Lang, LOCALES } from "./locales/index.ts";

export { FALLBACK_LANG, type Lang };

/** Языки продукта, запасной первым. */
export const LANGS: readonly Lang[] = [
  FALLBACK_LANG,
  ...(Object.keys(LOCALES) as Lang[]).filter((code) => code !== FALLBACK_LANG),
];

export function isLang(value: unknown): value is Lang {
  return typeof value === "string" && Object.hasOwn(LOCALES, value);
}

/**
 * Язык по сырому значению (`language_code` Telegram, тело запроса, профиль): точное совпадение,
 * затем первые две буквы (`ru-RU` → `ru`). Неизвестный язык — не отказ, а запасной язык:
 * сообщение важнее языка.
 */
export function resolveLang(value: unknown): Lang {
  if (typeof value !== "string") return FALLBACK_LANG;
  const code = value.trim().toLowerCase();
  if (isLang(code)) return code;
  const base = code.slice(0, 2);
  return isLang(base) ? base : FALLBACK_LANG;
}

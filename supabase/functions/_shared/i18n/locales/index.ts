// Реестр словарей — единственное место, где перечислены языки. Добавить язык = файл словаря
// рядом (по образцу ru.ts) + одна строка здесь; логика, рендер и проверки языка не знают.
import * as en from "./en.ts";
import * as ru from "./ru.ts";

export type MessageKey = keyof typeof en.messages;
export type Messages = Readonly<Record<MessageKey, string>>;

export interface LocaleMeta {
  readonly code: string;
  readonly name: string;
  readonly dir: "ltr" | "rtl";
  /** BCP 47 для `Intl`: даты, числа, множественное число. */
  readonly intl: string;
}

export const LOCALES = { en, ru } as const;
export type Lang = keyof typeof LOCALES;

/** Запасной язык: нет перевода или язык неизвестен — английский (правило проекта). */
export const FALLBACK_LANG: Lang = "en";

import { type Lang, LANGS, resolveLang } from "../../_shared/i18n/registry.ts";
import { t } from "../../_shared/i18n/translate.ts";

// Тексты — в словарях `_shared/i18n/locales/*.ts` (ключи `project.*`); английский — запасной язык.
const PROJECT_TEXT_KEYS = [
  "definition",
  "id",
  "invalidId",
  "notFound",
  "privateChildren",
  "failed",
  "archived",
] as const;
export type ProjectTexts = Record<(typeof PROJECT_TEXT_KEYS)[number], string>;

function textsFor(lang: Lang): ProjectTexts {
  return Object.fromEntries(PROJECT_TEXT_KEYS.map((key) => [key, t(lang, `project.${key}`)])) as ProjectTexts;
}

export const PROJECT_TEXTS: Readonly<Record<Lang, ProjectTexts>> = Object.fromEntries(
  LANGS.map((lang) => [lang, textsFor(lang)]),
) as Record<Lang, ProjectTexts>;

/** Accept-Language is supplied by the MCP client, never by the project being archived. */
export function projectTexts(language: string | null = null): ProjectTexts {
  const requested = (language ?? "").split(",")[0].split(";")[0];
  return PROJECT_TEXTS[resolveLang(requested)];
}

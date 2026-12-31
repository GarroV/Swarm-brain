import type { Lang } from "./i18n/registry.ts";
import { t } from "./i18n/translate.ts";

// Тексты — в словарях (`i18n/locales/*.ts`, ключи `setup.*`). Язык человека здесь неизвестен
// (токен, MCP-клиент, бот), поэтому уходят два: русский, под ним — английский. Пара зафиксирована:
// новый язык в реестре не добавляет третий абзац в уже работающие ответы. Setup is managed in the web UI.
const PRIMARY_LANG: Lang = "ru";
const SECONDARY_LANG: Lang = "en";

/** Подстановки, которые вызывающий заполняет сам (`{days}`, `{mcpUrl}`): остаются в тексте как есть. */
const SETUP_PARAMS = { days: "{days}", mcpUrl: "{mcpUrl}" } as const;

export type SetupHelpKey =
  | "desktop"
  | "recorder"
  | "keys"
  | "desktopRevoked"
  | "recorderRevoked"
  | "recorderExpiry"
  | "connectClaude"
  | "noIdentity"
  | "expiredAgent";

export function setupHelp(key: SetupHelpKey, html = true): string {
  const primary = t(PRIMARY_LANG, `setup.${key}`, SETUP_PARAMS);
  const secondary = t(SECONDARY_LANG, `setup.${key}`, SETUP_PARAMS);
  return `${primary}\n\n${html ? `<i>${secondary}</i>` : secondary}`;
}

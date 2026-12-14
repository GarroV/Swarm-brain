/**
 * Owner-alert copy and the language registry; unknown languages fall back to English.
 */
const english = {
  broken:
    "🔴 Scriba: the bot's Google sign-in has expired — Meet meetings are not being recorded. Reason: {reason}. The bot needs to sign in again. Reminders repeat every 4 hours until this is fixed.",
  recovered: "🟢 Scriba: the bot's Google sign-in works again.",
  probeFailed:
    "🔴 Scriba: a technical error prevented checking Google sign-in. Signing in again is not required for now. Reason: {reason}.",
  probeRecovered: "🟢 Scriba: the Google sign-in check works again.",
  unknownReason: "no reason provided",
};

type AlertDictionary = Readonly<Record<keyof typeof english, string>>;

interface AlertLanguage {
  readonly code: string;
  readonly name: string;
  readonly direction: string;
  readonly dictionary: AlertDictionary;
}

export const LOGIN_ALERT_LANGUAGES: readonly AlertLanguage[] = [
  { code: "en", name: "English", direction: "ltr", dictionary: english },
  {
    code: "ru",
    name: "Русский",
    direction: "ltr",
    dictionary: {
      broken:
        "🔴 Scriba: слетел вход Google у бота — встречи в Meet не записываются. Причина: {reason}. Нужен перелогин бота. Напоминаю каждые 4 часа, пока не починим.",
      recovered: "🟢 Scriba: вход Google бота снова работает.",
      probeFailed:
        "🔴 Scriba: не удалось проверить вход Google из-за технической ошибки. Перелогин пока не требуется. Причина: {reason}.",
      probeRecovered: "🟢 Scriba: проверка входа Google снова работает.",
      unknownReason: "причина не названа",
    },
  },
];

export type LoginAlertKind = Exclude<keyof AlertDictionary, "unknownReason">;

/**
 * Default Russian preserves the approved copy for existing callers.
 */
export function loginAlertText(kind: LoginAlertKind, reason: string, language = "ru"): string {
  const code = language.toLowerCase().split(/[-_]/u, 1)[0];
  const dictionary =
    LOGIN_ALERT_LANGUAGES.find((entry) => entry.code === code)?.dictionary ?? english;
  return dictionary[kind].replace("{reason}", () => reason || dictionary.unknownReason);
}

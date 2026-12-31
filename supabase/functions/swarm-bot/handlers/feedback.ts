import { serverLocale } from "../../_shared/i18n/registry.ts";
import { supabase } from "../lib/supabase.ts";
import { makeFeedbackPingDeps, sendFeedbackPing } from "../../_shared/feedback-ping.ts";
import { removeStorageObject } from "../../_shared/storage-links.ts";
import { FEEDBACK_SCOPE } from "../../_shared/storage-files.ts";
import { getTelegramFileUrl, sendInlineMessage, sendMessage } from "../lib/telegram.ts";
import {
  clearSession,
  discardOrphanFile,
  getSession,
  registerFeedbackFile,
  setSession,
  uploadToStorage,
} from "../lib/storage.ts";
import { FEEDBACK_CATEGORIES, feedbackCategoryLabel, isFeedbackCategory } from "../../_shared/feedback-categories.ts";
import type { TgCallbackQuery } from "../lib/types.ts";
import { externalFetch, VIA_TELEGRAM_FILE } from "../../_shared/external-fetch.ts";
import { escapeHtml } from "../../_shared/telegram-html.ts";

const TELEGRAM_BOT_TOKEN = Deno.env.get("TELEGRAM_BOT_TOKEN")!;
const BOT_NAME = Deno.env.get("BOT_NAME") ?? "bot";

async function getFeedbackChannelId(): Promise<string | null> {
  const { data } = await supabase
    .from("app_settings")
    .select("value")
    .eq("key", "feedback_channel_id")
    .maybeSingle();
  return data?.value ? String(data.value) : null;
}

/** Компактная клавиатура выбора раздела — по 2 в ряд (плотно, в стиле бота). */
function categoryKeyboard(): Array<Array<{ text: string; callback_data: string }>> {
  const rows: Array<Array<{ text: string; callback_data: string }>> = [];
  for (let i = 0; i < FEEDBACK_CATEGORIES.length; i += 2) {
    rows.push(
      FEEDBACK_CATEGORIES.slice(i, i + 2).map((c) => ({
        text: c.label,
        callback_data: `fbcat_${c.code}`,
      })),
    );
  }
  return rows;
}

/** Пост в фидбек-канал — только пинг, БЕЗ inline-кнопок. Скрин — короткоживущей подписанной ссылкой. */
async function postToChannel(
  channelId: string,
  text: string,
  screenshotUrl?: string,
): Promise<void> {
  // screenshotUrl — путь в приватном бакете; модуль отдаёт его Telegram подписанной ссылкой,
  // проверяет ответ и сам переносит id канала, если группа стала супергруппой.
  const res = await sendFeedbackPing(makeFeedbackPingDeps(supabase, TELEGRAM_BOT_TOKEN), {
    chatId: channelId,
    text,
    screenshotPath: screenshotUrl,
  });
  if (!res.ok) throw new Error(`feedback ping failed: ${res.error}`);
}

/** Скачать фото из Telegram и переложить в приватный бакет → путь (показ только админу). */
async function screenshotToStorage(photoFileId: string): Promise<string | undefined> {
  try {
    const tgUrl = await getTelegramFileUrl(photoFileId);
    const res = await externalFetch(tgUrl, {}, VIA_TELEGRAM_FILE);
    if (!res.ok) return undefined;
    const buffer = await res.arrayBuffer();
    const { path, file } = await uploadToStorage("feedback.jpg", buffer, "image/jpeg", "feedback", FEEDBACK_SCOPE);
    if (!path || !file) return undefined;
    // Незарегистрированный скрин не отдаст ни один эндпоинт — такой файл только занимает место.
    if (await registerFeedbackFile(path)) {
      await discardOrphanFile(file);
      return undefined;
    }
    return path;
  } catch {
    return undefined; // скрин — не критично; фидбек сохраняем и без него
  }
}

// Подпись автора в канале. У человека без @username бот передаёт сюда его номер строкой, а
// раньше и undefined — отсюда «@744230399» и «@undefined» (#537). Настоящий username — «@имя»,
// иначе честное «ID 744230399», по которому админ найдёт человека.
export function feedbackAuthor(username: string | null | undefined, telegramId: number): string {
  const u = typeof username === "string" ? username.trim().replace(/^@+/, "") : "";
  return u && !/^-?\d+$/.test(u) ? `@${u}` : `ID ${telegramId}`;
}

async function saveFeedback(
  telegramId: number,
  username: string,
  text: string,
  category: string,
  screenshotUrl?: string,
  photoFileId?: string,
): Promise<void> {
  const { error } = await supabase.from("feedback").insert({
    telegram_id: telegramId,
    username,
    text,
    category,
    source: "bot",
    screenshot_url: screenshotUrl ?? null,
    photo_file_id: photoFileId ?? null,
  });
  if (error) throw new Error(`feedback insert failed: ${error.message}`);

  const channelId = await getFeedbackChannelId();
  if (!channelId) return;

  const date = new Date().toLocaleString(serverLocale(), {
    day: "2-digit",
    month: "long",
    hour: "2-digit",
    minute: "2-digit",
  });
  const channelText = `<b>[${BOT_NAME}]</b> 🐛 ${feedbackCategoryLabel(category)} · ${
    escapeHtml(feedbackAuthor(username, telegramId))
  } · ${date}\n\n${escapeHtml(text)}`;
  await postToChannel(channelId, channelText, screenshotUrl);
}

export async function handleFeedbackCommand(chatId: number): Promise<void> {
  await setSession(chatId, "feedback_text");
  await sendMessage(chatId, "Опиши проблему или предложение:");
}

export async function handleFeedbackCallbacks(
  cb: TgCallbackQuery,
  chatId: number,
  userId: number,
  username: string,
): Promise<boolean> {
  // Legacy: кнопка «Прочитано» в старых сообщениях канала — теперь помечаем read, НЕ удаляем.
  if (cb.data.startsWith("fb_read_")) {
    const feedbackId = cb.data.slice("fb_read_".length);
    await supabase
      .from("feedback")
      .update({ status: "read", resolved_at: new Date().toISOString() })
      .eq("id", feedbackId);
    return true;
  }

  // Выбор раздела → переходим к шагу скриншота.
  if (cb.data.startsWith("fbcat_")) {
    const category = cb.data.slice("fbcat_".length);
    if (!isFeedbackCategory(category)) return true;

    const session = await getSession(chatId);
    if (session?.action !== "feedback_category" || !session.context) {
      await sendMessage(chatId, "Сессия истекла. Попробуй /feedback снова.");
      return true;
    }
    const { text } = JSON.parse(session.context) as { text: string };
    await setSession(chatId, "feedback_photo", JSON.stringify({ text, category }));
    await sendInlineMessage(
      chatId,
      "Есть скриншот? Отправь следующим сообщением.",
      [[{ text: "✅ Готово, без скриншота", callback_data: "fb_done" }]],
    );
    return true;
  }

  if (cb.data !== "fb_done") return false;

  const session = await getSession(chatId);
  if (session?.action !== "feedback_photo" || !session.context) {
    await sendMessage(chatId, "Сессия истекла. Попробуй /feedback снова.");
    return true;
  }

  const { text, category } = JSON.parse(session.context) as { text: string; category: string };
  await clearSession(chatId);
  try {
    await saveFeedback(userId, username, text, category);
    await sendMessage(chatId, "✅ Фидбек принят, спасибо!");
  } catch (err) {
    await sendMessage(chatId, `Ошибка: ${err instanceof Error ? err.message : String(err)}`);
  }
  return true;
}

export async function handleFeedbackPhoto(
  chatId: number,
  userId: number,
  username: string,
  photos: Array<{ file_id: string; file_size?: number }>,
): Promise<void> {
  const session = await getSession(chatId);
  if (session?.action !== "feedback_photo" || !session.context) {
    await clearSession(chatId);
    await sendMessage(chatId, "Сессия истекла. Попробуй /feedback снова.");
    return;
  }

  const { text, category } = JSON.parse(session.context) as { text: string; category: string };
  const photoFileId = photos[photos.length - 1].file_id;
  await clearSession(chatId);
  try {
    const screenshotUrl = await screenshotToStorage(photoFileId);
    await saveFeedback(userId, username, text, category, screenshotUrl, photoFileId);
    await sendMessage(chatId, "✅ Фидбек принят, спасибо!");
  } catch (err) {
    await sendMessage(chatId, `Ошибка: ${err instanceof Error ? err.message : String(err)}`);
  }
}

/**
 * Retention: удалить давно закрытый фидбек (done/wontfix старше N дней) вместе со
 * скринами в приватном бакете. Незакрытый (new/triaged) НЕ трогаем. Дёргается pg_cron
 * через {feedback_retention_cron:true}. Возвращает число удалённых строк.
 */
const FEEDBACK_RETENTION_DAYS = 90;
export async function cleanupOldFeedback(): Promise<number> {
  const cutoff = new Date(Date.now() - FEEDBACK_RETENTION_DAYS * 86400000).toISOString();
  const { data, error } = await supabase
    .from("feedback")
    .select("id, screenshot_url")
    .in("status", ["done", "wontfix"])
    .lt("resolved_at", cutoff);
  if (error || !data?.length) return 0;

  // Путь и бакет — через общий хелпер: скрины переезжают в приватный бакет, а прежний
  // split("/swarm_drive/") молча дал бы пустой список (файл цел, чистка «прошла»).
  const rows = data as Array<{ id: string; screenshot_url: string | null }>;
  const stuck: string[] = [];
  for (const f of rows) {
    if (!f.screenshot_url) continue;
    const res = await removeStorageObject(supabase, f.screenshot_url, { kind: "feedback" });
    if (res.status === "failed") {
      stuck.push(f.id);
      console.error(`[feedback cleanup] файл не удалён (${f.id}): ${res.error}`);
    }
  }

  // Строку удаляем только там, где файла уже нет. Иначе теряется единственная ссылка
  // на объект: скрин остаётся в хранилище навсегда и без владельца.
  const ids = rows.filter((f) => !stuck.includes(f.id)).map((f) => f.id);
  if (ids.length) await supabase.from("feedback").delete().in("id", ids);
  return ids.length;
}

export async function handleFeedbackSessionInput(
  chatId: number,
  action: string,
  text: string,
): Promise<boolean> {
  // Шаг 1: получили текст → просим выбрать раздел.
  if (action === "feedback_text") {
    await setSession(chatId, "feedback_category", JSON.stringify({ text }));
    await sendInlineMessage(chatId, "Какой раздел? Выбери:", categoryKeyboard());
    return true;
  }
  // Пользователь в шаге выбора раздела прислал текст вместо кнопки — переспросим.
  if (action === "feedback_category") {
    await sendInlineMessage(chatId, "Выбери раздел кнопкой ниже:", categoryKeyboard());
    return true;
  }
  return false;
}

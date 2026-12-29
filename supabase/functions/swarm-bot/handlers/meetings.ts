import { deferredEmbedding as getEmbedding } from "../../_shared/deferred-embedding.ts";
import {
  canActOnMeeting,
  meetingAccessError,
  type MeetingAction,
  type MeetingRightsRow,
} from "../../_shared/entries/meeting-rights.ts";
import { loadMeetingViewer, meetingEntryFilter, supabase } from "../lib/supabase.ts";
import { getReadAiToken, READ_AI_AUTH_URL, readAiGet } from "../lib/readai.ts";
import { editInlineMessage, sendInlineMessage, sendMessage } from "../lib/telegram.ts";
import { clearSession, getSession, saveEntry, setSession, visibilityFilter } from "../lib/storage.ts";
import { chatComplete } from "../lib/openai.ts";
import { getWorkspaceMarkets } from "../lib/workspace.ts";
import { COUNTRY_NAMES } from "../../_shared/countries.ts";
import { buildEmbeddingInput, marketTagsFromInput } from "../../_shared/meta-extract.ts";
import type { TgCallbackQuery } from "../lib/types.ts";
import { onlyLive } from "../../_shared/tasks/live.ts";
import { onlyLiveEntries } from "../../_shared/entries/live.ts";
import { visibleInWorkspace } from "../../_shared/entries/workspace.ts";
import { escapeHtml, sanitizeModelHtml } from "../../_shared/telegram-html.ts";
import { archiveEntry } from "../../_shared/entries/archive.ts";
import { claimOwnerIfFree, type ConfirmableEntry, meetingConfirmPatch } from "../../_shared/entries/meeting-confirm.ts";
import { type EditableEntryRow, isMeetingEntry } from "../../_shared/entries/entry-edit.ts";
import { externalFetch, VIA_TELEGRAM, VIA_TELEGRAM_UPLOAD } from "../../_shared/external-fetch.ts";
import { keepVisibleTasks } from "../../_shared/tasks/project-visibility.ts";
const TELEGRAM_BOT_TOKEN = Deno.env.get("TELEGRAM_BOT_TOKEN")!;

// Загрузка встречи-записи для действий бота С ПРОВЕРКОЙ ДОСТУПА (issue #60).
//
// Раньше каждая ветка колбэка читала и правила запись по `id + group_id`: воркспейс есть,
// приватности нет. То есть участник воркспейса мог выгрузить содержимое ЧУЖОЙ ЛИЧНОЙ встречи
// файлом в Telegram, переписать ей рынки, название, дату и удалить её. Защищало только то,
// что id — UUID и его неоткуда взять; на неугадываемость полагаться нельзя, это не проверка.
//
// Личное пространство неприкосновенно при ЛЮБОМ действии (правило владельца 05.09.2026),
// поэтому загрузка идёт через общий гард, а не через ещё одну ручную проверку рядом.
// Прочитанная встреча: metadata читают точечно, поэтому она объект, остальные колонки —
// unknown и приводятся на месте использования (как было и с сырым ответом supabase-js).
type ActionEntry = { metadata?: Record<string, unknown> | null; [k: string]: unknown };

async function loadEntryForAction(
  entryId: string,
  groupId: string,
  viewerId: number,
  columns: string,
  opts?: { action?: MeetingAction },
): Promise<ActionEntry | null> {
  const action = opts?.action ?? "view";
  // metadata нужна всегда: по ней (metadata.attendees) считается причастность к встрече.
  const select = [
    ...new Set(
      [
        ...columns.split(","),
        "metadata",
        "is_private",
        "owner_id",
        "shared_with",
        "group_id",
        "visible_group_ids",
        "entry_type",
        "source",
      ]
        .map((c) => c.trim()).filter(Boolean),
    ),
  ].join(", ");
  const { data } = await onlyLiveEntries(
    supabase
      .from("entries")
      .select(select),
  )
    .eq("id", entryId)
    .maybeSingle();
  const viewer = action === "view" ? { id: viewerId } : await loadMeetingViewer(viewerId);
  const denied = meetingAccessError(
    entryId,
    data as MeetingRightsRow | null,
    viewer,
    groupId,
    action,
  );
  if (denied) return null;
  // Общая встреча другой команды (видна по `visible_group_ids`) в боте только смотрится: правки
  // бота пишут `.eq("group_id", groupId)` пространства нажавшего, и для чужого дома тихо ничего
  // бы не записали, сообщив «сохранено». Править её можно в вебе (fail-closed).
  if (action !== "view" && (data as { group_id?: string | null } | null)?.group_id !== groupId) return null;
  // Любое действие бота над встречей — только над встречей: заметка или файл — «не найдена».
  if (data && !isMeetingEntry(data as unknown as EditableEntryRow)) return null;
  return data as ActionEntry | null;
}

export async function handleConnect(chatId: number): Promise<void> {
  await externalFetch(`https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/sendMessage`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      chat_id: chatId,
      text: "Нажми кнопку — откроется браузер для авторизации Read.ai. После входа вернись в Telegram.",
      parse_mode: "HTML",
      reply_markup: { inline_keyboard: [[{ text: "🔗 Подключить Read.ai", url: READ_AI_AUTH_URL }]] },
    }),
  }, VIA_TELEGRAM);
}

export async function handleMeetings(chatId: number, hoursBack = 24, _groupId = ""): Promise<void> {
  const token = await getReadAiToken();
  if (!token) {
    await sendMessage(chatId, "Read.ai не подключён. Используй /connect для авторизации.");
    return;
  }

  await sendMessage(chatId, "Загружаю список встреч...");

  const startTime = new Date(Date.now() - hoursBack * 3_600_000).toISOString();
  const data = await readAiGet(`/meetings?page_size=15&start_time=${encodeURIComponent(startTime)}`) as Record<
    string,
    unknown
  >;
  const meetings = (data.meetings ?? data.results ?? data.data ?? []) as Array<Record<string, unknown>>;

  if (!meetings.length) {
    await sendMessage(chatId, `Встреч за последние ${hoursBack} часов не найдено.`);
    return;
  }

  const keyboard = meetings.map((m) => {
    const ts = (m.created_at ?? m.date ?? m.start_time ?? "") as string;
    const date = ts ? new Date(ts) : new Date();
    const dateStr = date.toLocaleString("ru-RU", {
      day: "2-digit",
      month: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
    });
    const duration = m.duration ? ` · ${Math.round((m.duration as number) / 60)} мин` : "";
    const title = (m.title as string | undefined) ?? "Без названия";
    return [{ text: `${title} · ${dateStr}${duration}`, callback_data: `meeting_${m.id}` }];
  });

  await sendInlineMessage(
    chatId,
    `<b>Встречи за последние ${hoursBack} часов:</b>\n\nВыбери встречи для добавления в базу знаний:`,
    keyboard,
  );
}

export async function handleMeetingCallback(
  chatId: number,
  _username: string,
  meetingId: string,
  groupId: string,
): Promise<void> {
  await sendMessage(chatId, "Обрабатываю встречу...");

  const meeting = await readAiGet(`/meetings/${encodeURIComponent(meetingId)}`) as Record<string, unknown>;

  const toString = (v: unknown): string => {
    if (!v) return "";
    if (typeof v === "string") return v;
    if (Array.isArray(v)) return v.map(toString).join(" ");
    if (typeof v === "object") return JSON.stringify(v);
    return String(v);
  };

  const title = toString(meeting.title) || "Встреча";
  const summaryObj = meeting.summary as Record<string, unknown> | undefined;
  const summary = toString(summaryObj?.summary_text ?? summaryObj?.overview ?? "");
  const transcript = toString(meeting.transcript ?? summaryObj?.transcript ?? "");
  const actionItems = (summaryObj?.action_items ?? meeting.action_items ?? []) as Array<Record<string, unknown>>;

  const contentParts = [
    `Встреча: ${title}`,
    summary ? `Краткое содержание: ${summary}` : "",
    actionItems.length
      ? `Задачи: ${actionItems.map((a) => a.text ?? a.description ?? JSON.stringify(a)).join("; ")}`
      : "",
    transcript ? `Транскрипция:\n${transcript.slice(0, 8000)}` : "",
  ].filter(Boolean).join("\n\n");

  const gptResult = await chatComplete(
    "Ты помощник для обработки встреч. На основе данных встречи сформируй структурированный итог:\n" +
      "1. 🔑 Ключевые тезисы (3-7 пунктов)\n" +
      "2. ✅ Задачи с ответственными и дедлайнами (если есть)\n" +
      "Отвечай на русском языке. Будь конкретным.",
    contentParts,
    { groupId },
  );

  await setSession(chatId, `meeting_pending_${meetingId}`, JSON.stringify({ content: contentParts, title }));
  await sendMessage(chatId, `<b>📋 ${escapeHtml(title)}</b>\n\n${sanitizeModelHtml(gptResult)}`);
  await sendInlineMessage(chatId, "Сохранить встречу в базу знаний?", [[
    { text: "💾 В базу", callback_data: `meeting_save_pub_${meetingId}` },
    { text: "🔒 В личное", callback_data: `meeting_save_priv_${meetingId}` },
    { text: "🗑 Не сохранять", callback_data: `meeting_discard_${meetingId}` },
  ]]);
}

// Пикер рынков встречи: мультивыбор ISO-кодов в entries.countries + сентинел «General».
// Опции фильтруются до рынков воркспейса (workspaces.allowed_markets; fallback — весь
// COUNTRY_NAMES); текущие теги записи показываем с галочкой даже если их нет в рынках
// (легаси не теряем). Ручной выбор НЕ применяет авто-правило specific>=3→General —
// иначе выбор 3 рынков молча исключил бы встречу из их дайджестов (digest_cron прячет General).
type PickerRow = Array<{ text: string; callback_data: string }>;
// Флаг-эмодзи из ISO-2 кода (RS→🇷🇸); для «General» — 🌐. Компактная метка без словесного префикса.
function marketFlag(code: string): string {
  return /^[A-Za-z]{2}$/.test(code)
    ? String.fromCodePoint(...[...code.toUpperCase()].map((c) => 0x1F1E6 + c.charCodeAt(0) - 65))
    : "🌐";
}
async function renderMarketPicker(
  entryId: string,
  groupId: string,
  viewerId: number,
): Promise<{ text: string; keyboard: PickerRow[] } | null> {
  const entry = await loadEntryForAction(entryId, groupId, viewerId, "countries");
  if (!entry) return null;
  const selected = new Set<string>((entry.countries as string[] | null) ?? []);
  const markets = await getWorkspaceMarkets(groupId);
  const codes = [...(markets ?? Object.keys(COUNTRY_NAMES))];
  for (const c of selected) if (c !== "General" && !codes.includes(c)) codes.push(c); // легаси-коды не терять
  const items = [...codes, "General"];

  // Компактно: 4 кнопки в ряд, флаг+ISO-код; выбранное — ✅ вместо флага. General → 🌐 Общее.
  const rows: PickerRow[] = [];
  for (let i = 0; i < items.length; i += 4) {
    rows.push(
      items.slice(i, i + 4).map((code) => ({
        text: code === "General"
          ? `${selected.has(code) ? "✅" : "🌐"} Общее`
          : `${selected.has(code) ? "✅" : marketFlag(code)} ${code}`,
        callback_data: `mctog_${entryId}_${code}`,
      })),
    );
  }
  rows.push([{ text: "✅ Готово", callback_data: `mctry_done_${entryId}` }]);

  return { text: "🌍 <b>Рынки встречи</b> — тапни, чтобы отметить (🌐 — без рынка):", keyboard: rows };
}

export async function handleMeetingCallbacks(
  cb: TgCallbackQuery,
  chatId: number,
  userId: number,
  username: string,
  groupId: string,
): Promise<boolean> {
  const data = cb.data;

  if (data.startsWith("meeting_save_pub_") || data.startsWith("meeting_save_priv_")) {
    const isPrivate = data.startsWith("meeting_save_priv_");
    const meetingId = data.replace("meeting_save_pub_", "").replace("meeting_save_priv_", "");
    const session = await getSession(chatId);
    if (!session?.action.startsWith("meeting_pending_")) {
      await sendMessage(chatId, "Данные встречи истекли. Открой встречу заново через /meetings.");
      return true;
    }
    const { content, title } = JSON.parse(session.context ?? "{}") as { content: string; title: string };
    await clearSession(chatId);
    await saveEntry(
      content,
      username,
      "read_ai",
      { meeting_id: meetingId, title },
      undefined,
      groupId,
      isPrivate,
      isPrivate ? userId : undefined,
    );
    const label = isPrivate ? "🔒 Встреча сохранена в личное хранилище" : "💾 Встреча сохранена в базу знаний";
    await sendMessage(chatId, `${label}: <b>${escapeHtml(title)}</b>`);
    return true;
  }

  if (data.startsWith("meeting_discard_")) {
    await clearSession(chatId);
    await sendMessage(chatId, "Встреча не сохранена.");
    return true;
  }

  if (data.startsWith("meeting_")) {
    await handleMeetingCallback(chatId, username, data.replace("meeting_", ""), groupId);
    return true;
  }
  if (data.startsWith("md_")) {
    const entryId = data.replace("md_", "");

    // Удаляют владелец и админ; личную — только владелец. Нет права — ничего не трогаем.
    const entry = await loadEntryForAction(entryId, groupId, userId, "metadata", { action: "delete" });
    if (!entry) {
      await sendMessage(chatId, "Не удалено: встреча не найдена или удалить её могут только автор и администратор.");
      return true;
    }
    const title = (entry.metadata?.title as string) ?? "Встреча";

    // Встреча и её задачи уходят в архив, а не стираются (#569): прежде здесь задачи и их журнал
    // удалялись физически (#687), и след «кто убрал» терялся.
    const archived = await archiveEntry(supabase, { id: entryId, metadata: entry.metadata }, userId);
    if (archived.error) {
      console.error("[md_] archive", archived.error);
      await sendMessage(chatId, "Не удалено: не получилось убрать встречу, попробуй ещё раз.");
      return true;
    }

    await sendMessage(chatId, `🗑 Удалено: <b>${escapeHtml(title)}</b> и все связанные задачи.`);
    return true;
  }
  if (data.startsWith("rai_")) {
    const sub = data.replace("rai_", "");
    if (sub === "saved") {
      const { data: meetings } = await visibleInWorkspace(
        onlyLiveEntries(
          supabase
            .from("entries").select("id, metadata, created_at, source, entry_type"),
        ),
        groupId,
      )
        // Личные встречи в списке — свои и разделённые со мной (правило видимости записей).
        .or(visibilityFilter(userId))
        .or("source.in.(read_ai,voice,desktop-agent),entry_type.in.(transcript,meeting)")
        .order("created_at", { ascending: false }).limit(15);
      if (!meetings?.length) {
        await sendMessage(chatId, "Сохранённых встреч пока нет.");
      } else {
        await sendMessage(chatId, `<b>📋 Встречи из Read.ai:</b>`);
        for (const m of meetings as Array<{ id: string; metadata: Record<string, unknown>; created_at: string }>) {
          const title = (m.metadata?.title as string) ?? "Встреча";
          const date = new Date(m.created_at).toLocaleString("ru-RU", {
            day: "2-digit",
            month: "2-digit",
            year: "numeric",
            hour: "2-digit",
            minute: "2-digit",
          });
          const duration = m.metadata?.duration ? ` · ${Math.round((m.metadata.duration as number) / 60)} мин` : "";
          const tags = (m.metadata?.tags as string[] | undefined)?.length
            ? `\n🏷 ${escapeHtml((m.metadata.tags as string[]).join(", "))}`
            : "";
          const meetingId = (m.metadata?.meeting_id as string | undefined) ?? m.id;
          const row1 = [{ text: "🔍 Подробнее", callback_data: `mr_${m.id}` }];
          const row2 = [
            { text: "🌍 Рынки", callback_data: `mctry_${m.id}` },
            { text: "👤 Участники", callback_data: `massign_${meetingId}` },
          ];
          await sendInlineMessage(chatId, `📋 <b>${escapeHtml(title)}</b>\n📅 ${date}${duration}${tags}`, [row1, row2]);
        }
      }
    } else if (sub === "import") {
      await handleMeetings(chatId, 48, groupId);
    } else if (sub === "connect") {
      await handleConnect(chatId);
    }
    return true;
  }
  if (data.startsWith("mr_")) {
    const entryId = data.replace("mr_", "");
    const entry = await loadEntryForAction(entryId, groupId, userId, "content, summary, metadata, created_at, source");
    if (!entry) {
      await sendMessage(chatId, "Встреча не найдена.");
      return true;
    }

    const title = (entry.metadata?.title as string) ?? "Встреча";
    const meetingId = entry.metadata?.meeting_id as string | undefined;
    const tags = entry.metadata?.tags as string[] | undefined;
    const entryDate = (entry.metadata?.entry_date as string) ?? (entry.created_at as string).split("T")[0];
    const dateStr = new Date(`${entryDate}T12:00:00`).toLocaleDateString("ru-RU", {
      day: "2-digit",
      month: "long",
      year: "numeric",
    });
    const src = entry.source === "granola" ? "📓 Granola" : "📹 Read.ai";

    const summaryText = entry.summary
      ? escapeHtml((entry.summary as string).slice(0, 2000))
      : "<i>Тезисы не сгенерированы</i>";

    let tasksText = "";
    if (meetingId) {
      // Не из проекта, которого смотрящий не видит (решение владельца 16.10.2026): карточка
      // встречи иначе показала бы название закрытой задачи. Воркспейс здесь уже проверен самой
      // встречей (loadEntryForAction), поэтому отбор по group_id не добавлен — легаси-задачи
      // без пространства из карточки не пропадут; проект чужого пространства всё равно отсеется.
      const { data: rawTasks } = await onlyLive(
        supabase.from("tasks").select("title, assignees, due_date, status, project_id"),
      ).eq("meeting_id", meetingId).limit(8);
      const tasks = await keepVisibleTasks(
        (rawTasks ?? []) as Array<
          { title: string; assignees: string[]; due_date: string | null; status: string; project_id: string | null }
        >,
        groupId,
        userId,
      );
      if (tasks?.length) {
        tasksText = "\n\n<b>✅ Задачи:</b>\n" +
          tasks.map((t: { title: string; assignees: string[]; due_date: string | null; status: string }) => {
            const who = t.assignees?.join(", ");
            const due = t.due_date ? ` · до ${t.due_date}` : "";
            const done = t.status === "done" ? " ✓" : "";
            return `• ${escapeHtml(t.title)}${who ? ` (${escapeHtml(who)})` : ""}${due}${done}`;
          }).join("\n");
      }
    }

    const tagsLine = tags?.length ? `\n🏷 ${escapeHtml(tags.join(", "))}` : "";
    const header = `<b>${escapeHtml(title)}</b>\n${src} · <i>${dateStr}</i>${tagsLine}`;

    const keyboard: Array<Array<{ text: string; callback_data: string }>> = [];
    keyboard.push([
      { text: "✅ Подтвердить", callback_data: `mc_${entryId}` },
      { text: "✏️ Тезисы", callback_data: `medit_${entryId}` },
    ]);
    keyboard.push([
      { text: "✏️ Название", callback_data: `mrename_${entryId}` },
      { text: "📄 Транскрипт", callback_data: `mtr_${entryId}` },
    ]);
    // 🌍 Рынки — типизированный мультивыбор стран (entries.countries), по entryId.
    keyboard.push([{ text: "🌍 Рынки", callback_data: `mctry_${entryId}` }]);
    if (meetingId) {
      keyboard.push([
        { text: "👤 Участники", callback_data: `massign_${meetingId}` },
        { text: "🏷 Темы", callback_data: `mtag_${meetingId}` },
      ]);
    }
    keyboard.push([{ text: "🗑 Удалить", callback_data: `md_${entryId}` }]);

    await sendInlineMessage(chatId, `${header}\n\n${summaryText}${tasksText}`, keyboard);
    return true;
  }
  if (data.startsWith("mtr_")) {
    const entryId = data.replace("mtr_", "");
    const entry = await loadEntryForAction(entryId, groupId, userId, "content, metadata, created_at");
    if (!entry) {
      await sendMessage(chatId, "Встреча не найдена.");
      return true;
    }

    const transcript = (entry.content as string ?? "").split("Стенограмма:")[1]?.trim() ??
      (entry.content as string ?? "").trim();

    if (!transcript) {
      await sendMessage(chatId, "Транскрипт недоступен.");
      return true;
    }

    const title = (entry.metadata?.title as string) ?? "Встреча";
    const safeTitle = title.replace(/[^\wа-яёА-ЯЁ\s-]/g, "").trim().replace(/\s+/g, "_");
    const dateStr = new Date(entry.created_at as string).toISOString().slice(0, 10);
    const filename = `${safeTitle}_${dateStr}.txt`;

    const form = new FormData();
    form.append("chat_id", String(chatId));
    form.append("document", new Blob([transcript], { type: "text/plain; charset=utf-8" }), filename);
    form.append("caption", `📄 Транскрипт: ${title}`);
    await externalFetch(`https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/sendDocument`, {
      method: "POST",
      body: form,
    }, VIA_TELEGRAM_UPLOAD);
    return true;
  }
  if (data.startsWith("medit_")) {
    const entryId = data.replace("medit_", "");
    const entry = await loadEntryForAction(entryId, groupId, userId, "summary");
    await setSession(chatId, `meeting_edit_summary_${entryId}`);
    const current = entry?.summary ? `\n\nТекущие тезисы:\n${(entry.summary as string).slice(0, 1000)}` : "";
    await sendMessage(
      chatId,
      `Напиши инструкцию: что изменить в тезисах.${current}\n\n` +
        "<i>Например: «убери раздел Финансы», «сделай тезисы короче», «добавь задачу на Васю»</i>",
    );
    return true;
  }
  if (data.startsWith("mrename_")) {
    const entryId = data.replace("mrename_", "");
    await setSession(chatId, `meeting_rename_${entryId}`);
    await sendMessage(chatId, "Введи новое название встречи:");
    return true;
  }
  if (data.startsWith("mtag_")) {
    const meetingId = data.replace("mtag_", "");
    await setSession(chatId, `meeting_tag_${meetingId}`);
    await sendMessage(chatId, "Введи теги/страны через запятую (например: <i>Словения, Болгария, Sales</i>):");
    return true;
  }
  if (data.startsWith("massign_")) {
    const meetingId = data.replace("massign_", "");
    // Встреча — из воркспейса нажавшего (как в meeting_tag_), и участников предлагаем только
    // оттуда: раньше список шёл по всем воркспейсам сразу.
    const { data: meetingEntries, error: meErr } = await onlyLiveEntries(
      supabase
        .from("entries").select("id"),
    )
      .eq("group_id", groupId)
      .or(meetingEntryFilter(meetingId)).limit(1);
    if (meErr) console.error("[massign] entry", meErr.message);
    if (!meetingEntries?.length) {
      await sendMessage(chatId, "Встреча не найдена.");
      return true;
    }
    // Приглашённые, но не вошедшие — строки без telegram_id: кнопку на них не строим.
    const { data: allowedUsers, error: auErr } = await supabase.from("allowed_users")
      .select("telegram_id, username").eq("group_id", groupId).not("telegram_id", "is", null);
    if (auErr) console.error("[massign] allowed_users", auErr.message);
    const memberIds = ((allowedUsers ?? []) as Array<{ telegram_id: number }>).map((u) => u.telegram_id);
    const { data: profiles, error: profErr } = memberIds.length
      ? await supabase.from("user_profiles").select("first_name, last_name, telegram_id").in("telegram_id", memberIds)
      : { data: [], error: null };
    if (profErr) console.error("[massign] profiles", profErr.message);
    type Profile = { telegram_id: number; first_name?: string; last_name?: string };
    const profileMap: Record<number, Profile> = Object.fromEntries(
      (profiles ?? []).map((p: Profile) => [p.telegram_id, p]),
    );
    const seen = new Set<number>();
    const buttons = ((allowedUsers ?? []) as Array<{ telegram_id: number; username: string | null }>)
      .filter((u) => {
        if (seen.has(u.telegram_id)) return false;
        seen.add(u.telegram_id);
        return true;
      })
      .map((u) => {
        const p = profileMap[u.telegram_id];
        const full = p ? [p.first_name, p.last_name].filter(Boolean).join(" ") : "";
        const label = full || (u.username ? `@${u.username}` : `ID ${u.telegram_id}`);
        return [{ text: `👤 ${label}`, callback_data: `mau_${meetingId}_${u.telegram_id}` }];
      });
    await sendInlineMessage(chatId, "Кто участвовал в встрече? Можно выбрать несколько:", buttons);
    return true;
  }
  if (data.startsWith("mau_")) {
    const rest = data.replace("mau_", "");
    const sep = rest.lastIndexOf("_");
    const meetingId = rest.slice(0, sep);
    const targetTgId = Number(rest.slice(sep + 1));
    // Старая кнопка «mau_…_null» давала NaN, и в assignees уезжало «ID NaN».
    if (sep < 0 || !Number.isSafeInteger(targetTgId)) {
      await sendMessage(chatId, "Участник не найден.");
      return true;
    }
    const { data: prof } = await supabase.from("user_profiles").select("first_name, last_name").eq(
      "telegram_id",
      targetTgId,
    ).maybeSingle();
    const { data: au } = await supabase.from("allowed_users").select("username").eq("telegram_id", targetTgId).eq(
      "group_id",
      groupId,
    ).maybeSingle();
    const full = prof ? [prof.first_name, prof.last_name].filter(Boolean).join(" ") : "";
    const assigneeName = full || (au?.username ? `@${au.username}` : `ID ${targetTgId}`);
    // id встречи пришёл из callback_data: правим только задачи своего пространства и не из
    // проекта, которого человек не видит (решение владельца 16.10.2026).
    const { data: rawMeetingTasks } = await onlyLive(
      supabase.from("tasks").select("id, assignees, project_id"),
    ).eq("meeting_id", meetingId).eq("group_id", groupId);
    const meetingTasks = await keepVisibleTasks(
      (rawMeetingTasks ?? []) as Array<{ id: string; assignees: string[]; project_id: string | null }>,
      groupId,
      userId,
    );
    for (const t of meetingTasks) {
      const existing = t.assignees ?? [];
      if (!existing.includes(assigneeName)) {
        // Статус здесь БОЛЬШЕ НЕ ТРОГАЕМ (05.09.2026). Раньше назначение исполнителя
        // переводило задачу в `pending` — то есть уже видимая задача уезжала в статус,
        // которого не показывают ни веб, ни рекордер, и человек терял её ровно в тот
        // момент, когда её на него повесили. Назначаем исполнителя, статус оставляем.
        await supabase.from("tasks").update({ assignees: [...existing, assigneeName] }).eq("id", t.id);
      }
    }
    await sendMessage(chatId, `✅ <b>${escapeHtml(assigneeName)}</b> добавлен(а) к задачам встречи.`);
    return true;
  }
  if (data.startsWith("mexp_")) {
    // Export meeting as file from admin panel
    const entryId = data.replace("mexp_", "");
    const entry = await loadEntryForAction(entryId, groupId, userId, "content, metadata, created_at");
    if (!entry) await sendMessage(chatId, "Встреча не найдена.");
    else {
      const rawTitle = ((entry.metadata as Record<string, unknown>)?.title as string | undefined) ?? "meeting";
      const safeTitle = rawTitle.replace(/[^\wа-яёА-ЯЁ\s-]/g, "").trim().replace(/\s+/g, "_");
      const dateStr = new Date(entry.created_at as string).toISOString().slice(0, 10);
      const form = new FormData();
      form.append("chat_id", String(chatId));
      form.append(
        "document",
        new Blob([entry.content as string], { type: "text/plain; charset=utf-8" }),
        `${safeTitle}_${dateStr}.txt`,
      );
      await externalFetch(`https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/sendDocument`, {
        method: "POST",
        body: form,
      }, VIA_TELEGRAM_UPLOAD);
    }
    return true;
  }
  // ── Пикер рынков встречи (мультивыбор → entries.countries). Ветки ДО mc_. ──────
  // Порядок важен: mctry_done_ проверяем РАНЬШЕ mctry_ (done — префикс-надмножество).
  // Ни один не начинается с "mc_" (после "mc" идёт "t") → с подтверждением не коллизят.
  if (data.startsWith("mctog_")) {
    const rest = data.slice("mctog_".length);
    const sep = rest.indexOf("_"); // entryId = UUID (без '_'), далее код рынка / "General"
    const entryId = rest.slice(0, sep);
    const code = rest.slice(sep + 1);
    const entry = await loadEntryForAction(entryId, groupId, userId, "countries", { action: "edit" });
    if (!entry) {
      await sendMessage(chatId, "Встреча не найдена.");
      return true;
    }
    const set = new Set<string>((entry.countries as string[] | null) ?? []);
    if (set.has(code)) set.delete(code);
    else set.add(code); // toggle; General — обычный элемент набора
    await supabase.from("entries").update({ countries: [...set] }).eq("id", entryId).eq("group_id", groupId);
    const picker = await renderMarketPicker(entryId, groupId, userId);
    if (picker) await editInlineMessage(chatId, cb.message.message_id, picker.text, picker.keyboard);
    return true;
  }
  if (data.startsWith("mctry_done_")) {
    const entryId = data.slice("mctry_done_".length);
    const entry = await loadEntryForAction(entryId, groupId, userId, "countries, summary, content", { action: "edit" });
    if (!entry) {
      await sendMessage(chatId, "Встреча не найдена.");
      return true;
    }
    // Канон рынков (issue #169): 1 рынок → тег, 0 или ≥2 → ["General"] схлопыванием.
    // Схлопываем на «Готово», а не на каждый тап: во время мультивыбора выбор копится в
    // entries.countries, и схлоп на тапе визуально сбрасывал бы уже выбранный рынок.
    // Раньше здесь порога не было вовсе — набор уезжал в базу как есть (пять рынков — пожалуйста),
    // и запись всплывала в дайджесте каждого из них.
    const picked = (entry.countries as string[] | null) ?? [];
    const countries = marketTagsFromInput(picked);
    const collapsed = picked.filter((c) => c !== "General").length >= 2;
    if (countries.join(",") !== picked.join(",")) {
      await supabase.from("entries").update({ countries }).eq("id", entryId).eq("group_id", groupId);
    }
    // Вектор включает страны («Страны: …») — пересчитываем embedding под новый набор (best-effort).
    try {
      const base = (entry.summary as string | null) || (entry.content as string | null) || "";
      if (base) {
        const emb = await getEmbedding(buildEmbeddingInput(base, countries), groupId);
        await supabase.from("entries").update({ embedding: emb }).eq("id", entryId).eq("group_id", groupId);
      }
    } catch (e) {
      console.error("[mctry_done] embedding recompute failed:", e);
    }
    const names = countries.filter((c) => c !== "General").map((c) => COUNTRY_NAMES[c] ?? c);
    if (countries.includes("General")) names.push("Общее");
    const kb: PickerRow[] = [];
    if (countries.length) kb.push([{ text: "✅ Подтвердить встречу", callback_data: `mc_${entryId}` }]);
    kb.push([{ text: "🌍 Изменить рынки", callback_data: `mctry_${entryId}` }]);
    // Схлопнули — говорим почему, иначе выбор «RS + BG» молча превращается в «Общее».
    const collapsedNote = collapsed ? "\n<i>2+ рынка = Общее (кросс-маркет)</i>" : "";
    await editInlineMessage(
      chatId,
      cb.message.message_id,
      `🌍 Рынки встречи: <b>${names.length ? escapeHtml(names.join(", ")) : "не заданы"}</b>${collapsedNote}`,
      kb,
    );
    return true;
  }
  if (data.startsWith("mctry_")) {
    const entryId = data.slice("mctry_".length);
    const picker = await renderMarketPicker(entryId, groupId, userId);
    if (!picker) {
      await sendMessage(chatId, "Встреча не найдена.");
      return true;
    }
    await sendInlineMessage(chatId, picker.text, picker.keyboard);
    return true;
  }
  if (data.startsWith("mc_")) {
    // Confirm meeting — жёсткий блок без рынков, затем publish + auto-extract tasks
    const entryId = data.replace("mc_", "");
    const entry = await loadEntryForAction(
      entryId,
      groupId,
      userId,
      "metadata, content, countries",
      {
        action: "edit",
      },
    );
    if (!entry) {
      await sendMessage(chatId, "Встреча не найдена.");
      return true;
    }
    const countries = (entry.countries as string[] | null) ?? [];
    if (countries.length === 0) {
      // Жёсткий блок: встреча не уходит в базу без привязки к рынку (или явного «Общее»).
      await sendInlineMessage(
        chatId,
        "⚠️ <b>Нельзя подтвердить встречу без рынков.</b>\n\nУкажи хотя бы один рынок (или «🌐 Общее», если встреча не про конкретный рынок), затем подтверди снова.",
        [[{ text: "🌍 Проставить рынки", callback_data: `mctry_${entryId}` }]],
      );
      return true;
    }
    // Согласование (_shared/entries/meeting-confirm.ts): confirmed=true; владелец — решение
    // 22.08.2026 («ничьих быть не должно»), сужено: только первое согласование безвладельной
    // встречи; личная встреча публикуется (как описано в BACKLOG), если согласует её владелец;
    // для остальных видимость и shared_with не меняются.
    const viewer = { ...(await loadMeetingViewer(userId)), groupId };
    const { owner_id: ownerToClaim, ...confirmFields } = meetingConfirmPatch(
      entry as unknown as ConfirmableEntry,
      viewer,
      { publishPrivate: true },
    );
    await supabase.from("entries").update(confirmFields).eq("id", entryId).eq("group_id", groupId);
    if (ownerToClaim !== undefined) await claimOwnerIfFree(supabase, entryId, ownerToClaim);
    const title = ((entry.metadata as Record<string, unknown>)?.title as string) ?? "Встреча";
    await sendMessage(chatId, `✅ Встреча сохранена: <b>${escapeHtml(title)}</b>`);
    // Авто-извлечение задач из встречи УБРАНО 05.09.2026 (решение владельца: «раз бот —
    // удаляй все»). Бот клал такие задачи в статус `pending`, подтвердить их можно было
    // только карточкой в Telegram, а в вебе статус не показывался вовсе — так на проде
    // осело 32 задачи с исполнителями и сроками, которых полтора месяца не видел никто.
    // Сегодня задачи из встречи делает человек кнопкой «Сгенерировать задачи» в вебе:
    // предложения живут в интерфейсе, а в базу попадает только выбранное и сразу активным.
    return true;
  }
  if (data.startsWith("met_")) {
    // Edit meeting title (from confirmation flow)
    const entryId = data.replace("met_", "");
    await setSession(chatId, `meeting_title_${entryId}`);
    await sendMessage(chatId, "Введи название встречи:");
    return true;
  }
  if (data.startsWith("med_")) {
    // Edit meeting date (from confirmation flow)
    const entryId = data.replace("med_", "");
    await setSession(chatId, `meeting_date_${entryId}`);
    await sendMessage(chatId, "Введи дату встречи (например: 7 мая 2025 или 2025-05-07):");
    return true;
  }
  return false;
}

export async function handleMeetingSessionInput(
  chatId: number,
  action: string,
  text: string,
  groupId: string,
  userId: number,
): Promise<boolean> {
  if (action.startsWith("meeting_title_")) {
    await clearSession(chatId);
    const entryId = action.replace("meeting_title_", "");
    const newTitle = text.trim();
    const entry = await loadEntryForAction(entryId, groupId, userId, "metadata", { action: "edit" });
    if (!entry) await sendMessage(chatId, "Встреча не найдена.");
    else {
      await supabase.from("entries").update({
        metadata: { ...(entry.metadata as Record<string, unknown>), title: newTitle },
      }).eq("id", entryId).eq("group_id", groupId);
      await sendMessage(chatId, `✅ Название: <b>${escapeHtml(newTitle)}</b>`, {
        inline_keyboard: [[
          { text: "✅ Сохранить", callback_data: `mc_${entryId}` },
          { text: "📅 Дата", callback_data: `med_${entryId}` },
        ]],
      });
    }
    return true;
  }
  if (action.startsWith("meeting_date_")) {
    await clearSession(chatId);
    const entryId = action.replace("meeting_date_", "");
    const today = new Date().toISOString().split("T")[0];
    const parsed = await chatComplete(
      `Сегодня ${today}. Преобразуй дату из текста пользователя в формат ГГГГ-ММ-ДД. Верни ТОЛЬКО дату в этом формате, без пояснений. Если не можешь распознать — верни "null".`,
      text.trim(),
      { groupId },
    );
    const dateVal = /^\d{4}-\d{2}-\d{2}$/.test(parsed.trim()) ? parsed.trim() : null;
    if (!dateVal) await sendMessage(chatId, "Не удалось распознать дату. Попробуй ещё раз.");
    else {
      const entry = await loadEntryForAction(entryId, groupId, userId, "metadata", { action: "edit" });
      if (!entry) await sendMessage(chatId, "Встреча не найдена.");
      else {
        await supabase.from("entries").update({
          metadata: { ...(entry.metadata as Record<string, unknown>), entry_date: dateVal },
        }).eq("id", entryId).eq("group_id", groupId);
        const dateFmt = new Date(`${dateVal}T12:00:00`).toLocaleDateString("ru-RU", {
          day: "numeric",
          month: "long",
          year: "numeric",
        });
        await sendMessage(chatId, `📅 Дата: <b>${dateFmt}</b>`, {
          inline_keyboard: [[
            { text: "✅ Сохранить", callback_data: `mc_${entryId}` },
            { text: "✏️ Название", callback_data: `met_${entryId}` },
          ]],
        });
      }
    }
    return true;
  }
  if (action.startsWith("meeting_edit_summary_")) {
    await clearSession(chatId);
    const entryId = action.replace("meeting_edit_summary_", "");

    const entry = await loadEntryForAction(entryId, groupId, userId, "content, summary, metadata", { action: "edit" });
    if (!entry) {
      await sendMessage(chatId, "Встреча не найдена.");
      return true;
    }

    await sendMessage(chatId, "Обновляю...");

    const currentTitle = (entry.metadata as Record<string, unknown>)?.title as string ?? "";
    const raw = await chatComplete(
      "Ты помощник команды. Измени тезисы и/или название встречи согласно инструкции пользователя.\n" +
        "Не домысливай — только то что есть в исходном тексте или в текущих данных.\n" +
        'Верни ТОЛЬКО JSON без markdown: {"title": "новое название или null если не менять", "summary": "новые тезисы"}\n' +
        "Тезисы — в формате: ### Тема\n- тезис\n- тезис\n\n" +
        `Инструкция: ${text.trim()}\n\n` +
        `Текущее название: ${currentTitle}\n` +
        `Текущие тезисы:\n${(entry.summary as string) ?? ""}`,
      (entry.content as string ?? "").slice(0, 6000),
      { groupId },
    );

    let newTitle: string | null = null;
    let newSummary = (entry.summary as string) ?? "";
    try {
      const parsed = JSON.parse(raw.replace(/```json\n?|\n?```/g, "").trim()) as {
        title?: string | null;
        summary?: string;
      };
      if (parsed.title) newTitle = parsed.title;
      if (parsed.summary) newSummary = parsed.summary;
    } catch {
      newSummary = raw;
    }

    const updates: Record<string, unknown> = { summary: newSummary };
    if (newTitle) {
      updates.metadata = { ...(entry.metadata as Record<string, unknown>), title: newTitle };
    }
    const { error } = await supabase.from("entries").update(updates).eq("id", entryId).eq("group_id", groupId);
    if (error) {
      await sendMessage(chatId, `Ошибка: ${escapeHtml(error.message)}`);
      return true;
    }

    const titleLine = newTitle ? `✅ Название: <b>${escapeHtml(newTitle)}</b>\n\n` : "";
    await sendMessage(chatId, `${titleLine}✅ Тезисы обновлены.\n\n${sanitizeModelHtml(newSummary.slice(0, 1400))}`, {
      inline_keyboard: [[{ text: "✅ Подтвердить встречу", callback_data: `mc_${entryId}` }]],
    });
    return true;
  }
  if (action.startsWith("meeting_rename_")) {
    await clearSession(chatId);
    const entryId = action.replace("meeting_rename_", "");
    const newTitle = text.trim();
    const entry = await loadEntryForAction(entryId, groupId, userId, "metadata", { action: "edit" });
    if (!entry) await sendMessage(chatId, "Встреча не найдена.");
    else {
      await supabase.from("entries").update({
        metadata: { ...(entry.metadata as Record<string, unknown>), title: newTitle },
      }).eq("id", entryId).eq("group_id", groupId);
      await sendMessage(chatId, `✅ Встреча переименована: <b>${escapeHtml(newTitle)}</b>`);
    }
    return true;
  }
  if (action.startsWith("meeting_tag_")) {
    await clearSession(chatId);
    const meetingId = action.replace("meeting_tag_", "");
    const rawTags = text.split(",").map((t) => t.trim()).filter(Boolean);
    const { data: found } = await onlyLiveEntries(
      supabase
        .from("entries").select("id, metadata, is_private, owner_id, shared_with, group_id, entry_type, source"),
    )
      .eq("group_id", groupId)
      .or(meetingEntryFilter(meetingId));
    // Теги — правка встречи: только те записи, которые нажавшему можно править.
    // Пространство нажавшего — для прав админа (только в домашнем пространстве встречи).
    const viewer = found?.length ? { ...(await loadMeetingViewer(userId)), groupId } : null;
    const entries = (found ?? []).filter((e) =>
      viewer && isMeetingEntry(e as unknown as EditableEntryRow) &&
      canActOnMeeting(e as MeetingRightsRow, viewer, "edit")
    );
    if (!entries.length) await sendMessage(chatId, "Встреча не найдена или править её нельзя.");
    else {
      for (const entry of entries as Array<{ id: string; metadata: Record<string, unknown> }>) {
        const existing = (entry.metadata?.tags as string[] | undefined) ?? [];
        const merged = [...new Set([...existing, ...rawTags])];
        await supabase.from("entries").update({ metadata: { ...entry.metadata, tags: merged } }).eq("id", entry.id).eq(
          "group_id",
          groupId,
        );
      }
      await sendMessage(chatId, `🏷 Теги сохранены: <b>${escapeHtml(rawTags.join(", "))}</b>`);
    }
    return true;
  }
  return false;
}

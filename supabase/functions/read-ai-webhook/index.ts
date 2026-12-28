import { textFetch } from "../_shared/text-fetch.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { COUNTRY_PROMPT_RULE, normalizeCountries } from "../_shared/countries.ts";
import { applyGeneralSentinel } from "../_shared/meta-extract.ts";
import { buildTezisyUserMessage, TEZISY_PROMPT } from "../_shared/tezisy-prompt.ts";
import { escapeHtml } from "../_shared/telegram-html.ts";
import { UNTRUSTED_DATA_RULE, wrapUntrustedForModel } from "../_shared/untrusted-prompt.ts";
import { findDuplicateMeeting, type MeetingAttendee } from "../_shared/meeting-dedup.ts";
import { resolveWebhookGroupId } from "./workspace.ts";
import { type KeyHandle, openAIKeyHandle, usageOf } from "../_shared/workspace-keys.ts";
import { externalFetch, VIA_OPENAI_CHAT, VIA_OPENAI_EMBEDDING, VIA_TELEGRAM } from "../_shared/external-fetch.ts";

const TELEGRAM_BOT_TOKEN = Deno.env.get("TELEGRAM_BOT_TOKEN")!;
const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const WEBHOOK_SECRET = Deno.env.get("READ_AI_WEBHOOK_SECRET") ?? "";
// Воркспейс по умолчанию, когда участников встречи в allowed_users не нашлось (issue #56).
// Не задан — встреча не сохраняется: лучше отказ, чем чужая команда.
const READAI_DEFAULT_GROUP_ID = Deno.env.get("READAI_DEFAULT_GROUP_ID") ?? "";
const ADMIN_CHAT_ID = 744230399;

async function verifySignature(req: Request, body: string): Promise<boolean> {
  // Fail-closed, КОГДА фича включена: при READ_AI_ENABLED секрет ОБЯЗАТЕЛЕН и подпись должна
  // сойтись — иначе отказ. Когда фича выключена (дефолт), путь всё равно ничего не пишет
  // (kill-switch ниже возвращает 200), поэтому пропускаем, чтобы Read.ai считал доставку успешной.
  const enabled = Deno.env.get("READ_AI_ENABLED") === "true";
  if (!WEBHOOK_SECRET) return !enabled; // включено без секрета → отказ (раньше: всегда пускал)
  const signature = req.headers.get("x-readai-signature") ?? req.headers.get("x-hub-signature-256") ?? "";
  if (!signature) return !enabled; // включено без подписи → отказ
  const keyData = Uint8Array.from(atob(WEBHOOK_SECRET), (c) => c.charCodeAt(0));
  const key = await crypto.subtle.importKey("raw", keyData, { name: "HMAC", hash: "SHA-256" }, false, ["verify"]);
  const sigBytes = Uint8Array.from(atob(signature.replace(/^sha256=/, "")), (c) => c.charCodeAt(0));
  return crypto.subtle.verify("HMAC", key, sigBytes, new TextEncoder().encode(body));
}

const supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY);

async function sendTelegramInline(
  text: string,
  keyboard: Array<Array<{ text: string; callback_data: string }>>,
): Promise<void> {
  await externalFetch(`https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/sendMessage`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      chat_id: ADMIN_CHAT_ID,
      text,
      parse_mode: "HTML",
      reply_markup: { inline_keyboard: keyboard },
    }),
  }, VIA_TELEGRAM);
}

async function sendTelegram(text: string): Promise<void> {
  await externalFetch(`https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/sendMessage`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ chat_id: ADMIN_CHAT_ID, text, parse_mode: "HTML" }),
  }, VIA_TELEGRAM);
}

// Ключ — пространства встречи (#233): ручка создаётся там, где пространство уже определено.
async function getEmbedding(key: KeyHandle, text: string): Promise<number[]> {
  const res = await externalFetch("https://api.openai.com/v1/embeddings", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${key.key}` },
    body: JSON.stringify({ model: "text-embedding-3-small", input: text.slice(0, 8000) }),
  }, { ...VIA_OPENAI_EMBEDDING, usage: usageOf(key, "read-ai:embedding") });
  await key.noteResponse(res);
  const data = await res.json();
  if (!res.ok) throw new Error((data as { error?: { message?: string } }).error?.message ?? "OpenAI error");
  return (data as { data: Array<{ embedding: number[] }> }).data[0].embedding;
}

async function chatComplete(key: KeyHandle, system: string, user: string, json = false): Promise<string> {
  const res = await textFetch(key, "https://api.openai.com/v1/chat/completions", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${key.key}` },
    body: JSON.stringify({
      model: "gpt-4o-mini",
      messages: [{ role: "system", content: system }, { role: "user", content: user }],
      max_tokens: 2000,
      ...(json ? { response_format: { type: "json_object" } } : {}),
    }),
  }, { ...VIA_OPENAI_CHAT, usage: usageOf(key, "read-ai:chat") });
  await key.noteResponse(res);
  const data = await res.json();
  if (!res.ok) throw new Error((data as { error?: { message?: string } }).error?.message ?? "OpenAI error");
  return (data as { choices: Array<{ message: { content: string } }> }).choices[0].message.content;
}

async function extractCountries(key: KeyHandle, text: string): Promise<string[]> {
  try {
    const raw = await chatComplete(
      key,
      'Извлеки страны/рынки из транскрипта встречи и верни JSON: {"countries":["Serbia","Bulgaria"]}.\n' +
        COUNTRY_PROMPT_RULE +
        '\nКороткие официальные английские названия без "Republic of". Если стран нет — {"countries":[]}.\n' +
        UNTRUSTED_DATA_RULE,
      wrapUntrustedForModel(text.slice(0, 4000)),
      true,
    );
    const parsed = JSON.parse(raw.replace(/```json\n?|\n?```/g, "").trim());
    // General-сентинел как в granola/desktop-agent: нет рынка/широкий охват → 'General'.
    return applyGeneralSentinel(normalizeCountries(Array.isArray(parsed.countries) ? parsed.countries : []));
  } catch {
    return [];
  }
}

Deno.serve(async (req: Request) => {
  if (req.method !== "POST") return new Response("OK", { status: 200 });

  const body = await req.text();
  if (!await verifySignature(req, body)) {
    return new Response("Unauthorized", { status: 401 });
  }

  let payload: Record<string, unknown>;
  try {
    payload = JSON.parse(body);
  } catch {
    return new Response("Bad Request", { status: 400 });
  }

  // KILL-SWITCH: Read.ai ingestion disabled by default.
  // We return 200 OK so Read.ai's webhook treats delivery as successful and does NOT retry,
  // while skipping all DB writes and notifications below.
  // To re-enable: set env var READ_AI_ENABLED=true (any other value / unset keeps it disabled).
  if (Deno.env.get("READ_AI_ENABLED") !== "true") {
    return new Response("OK", { status: 200 });
  }

  try {
    // Read.ai webhook payload is flat (no "meeting" wrapper):
    // { session_id, trigger, transcript, chapter_summaries, request_id, title, participants, ... }
    const meetingId = (payload.session_id ?? payload.id ?? crypto.randomUUID()) as string;
    const title = (payload.title ?? payload.meeting_title ?? "Встреча") as string;
    const startTime = payload.start_time as string | undefined;
    const endTime = payload.end_time as string | undefined;
    const duration = payload.duration as number | undefined ??
      (startTime && endTime
        ? Math.round((new Date(endTime).getTime() - new Date(startTime).getTime()) / 60000) * 60
        : undefined);

    // Convert Read.ai transcript (array of speaker blocks) to readable text
    const toStr = (v: unknown): string => {
      if (!v) return "";
      if (typeof v === "string") return v;
      if (Array.isArray(v)) {
        return v.map((item) => {
          if (typeof item === "string") return item;
          if (typeof item === "object" && item !== null) {
            const o = item as Record<string, unknown>;
            const speaker = (o.speaker ?? o.name ?? o.speaker_name ?? "") as string;
            // words can be array of {text} objects or plain string
            const wordsRaw = o.words ?? o.text ?? o.content ?? "";
            const text = Array.isArray(wordsRaw)
              ? (wordsRaw as Array<{ text?: string; word?: string }>).map((w) => w.text ?? w.word ?? "").join(" ")
              : String(wordsRaw);
            return speaker ? `${speaker}: ${text}` : text;
          }
          return String(item);
        }).filter(Boolean).join("\n");
      }
      if (typeof v === "object") return JSON.stringify(v);
      return String(v);
    };

    // transcript is top-level in payload per Read.ai docs
    const transcript = toStr(payload.transcript ?? "");
    const chapters = (payload.chapter_summaries ?? payload.chapters ?? payload.topics ?? []) as Array<
      Record<string, unknown>
    >;
    const actionItems = (payload.action_items ?? payload.tasks ?? []) as Array<Record<string, unknown>>;
    const participants = (payload.participants ?? []) as Array<Record<string, unknown>>;
    const summary = toStr(payload.summary ?? payload.overview ?? "");

    // Build full content for knowledge base
    const parts: string[] = [`Встреча: ${title}`];
    if (summary) parts.push(`Сводка: ${summary}`);
    if (chapters.length) {
      parts.push(`Темы:\n${chapters.map((c) => `• ${c.title ?? c.topic ?? c.name ?? ""}`).join("\n")}`);
    }
    if (actionItems.length) {
      parts.push(`Задачи:\n${
        actionItems.map((a) => {
          const text = toStr(a.text ?? a.description ?? a.title ?? "");
          const owner = toStr(a.owner ?? a.assignee ?? "");
          const due = toStr(a.due_date ?? a.deadline ?? "");
          return `• ${text}${owner ? ` (${owner})` : ""}${due ? ` — до ${due}` : ""}`;
        }).join("\n")
      }`);
    }
    if (transcript) parts.push(`Стенограмма:\n${transcript.slice(0, 8000)}`);
    const fullContent = parts.join("\n\n");

    // Воркспейс НЕ зашит в код (issue #56). Личность у вебхука одна — участники встречи,
    // поэтому их e-mail'ы ищутся в allowed_users. Никого не нашли → берём READAI_DEFAULT_GROUP_ID,
    // если он выставлен; нет ни того, ни другого → ОТКАЗ, а не «положим в дефолтный»: уехавшая
    // не туда встреча не падает и никем не замечается, а лежит в чужой команде со стенограммой.
    // Владелец встречи в Read.ai (если сервис его прислал) — его пространство становится домашним
    // при смешанном составе (общая встреча двух команд, этап 2 решения 2026-11-05).
    const ownerEmail = String((payload.owner as { email?: unknown } | undefined)?.email ?? "").trim().toLowerCase();
    const participantEmails = [
      ...new Set(
        [...participants.map((p) => String(p.email ?? "").trim().toLowerCase()), ownerEmail].filter(Boolean),
      ),
    ];
    const memberRows = participantEmails.length
      ? (await supabase.from("allowed_users").select("email, group_id").in("email", participantEmails)).data
      : [];
    const resolved = resolveWebhookGroupId(
      (memberRows ?? []) as Array<{ email: string | null; group_id: string | null }>,
      READAI_DEFAULT_GROUP_ID,
      ownerEmail,
    );
    if (!resolved.ok) {
      console.error("read-ai reject: воркспейс не определён", meetingId, "—", resolved.reason);
      await sendTelegram(`⚠️ Read.ai: встреча «${escapeHtml(title)}» НЕ сохранена — ${resolved.reason}`);
      return new Response(JSON.stringify({ ok: false, error: "workspace_unresolved", reason: resolved.reason }), {
        status: 422,
        headers: { "Content-Type": "application/json" },
      });
    }
    const groupId = resolved.groupId;
    // Где встреча видна: домашнее + пространства остальных участников. Дедуп, ключ OpenAI и
    // всё остальное ниже — по домашнему.
    const visibleGroupIds = resolved.visibleGroupIds;

    // Кросс-источниковый дедуп ДО дорогих LLM-вызовов (иначе на дубле
    // зря потратим токены и создадим задачи-сироты без записи). Встреча уже в базе → выходим.
    const dedupAttendees: MeetingAttendee[] = participants.map((p) => ({
      name: (p.name ?? p.display_name) as string | undefined,
      email: p.email as string | undefined,
    }));
    // viewerId НЕ передаём сознательно: вебхук приходит от сервиса, конкретного зрителя нет.
    // Тогда findDuplicateMeeting отбрасывает ВСЕ приватные кандидаты (fail-closed) — раньше
    // входящая встреча молча выбрасывалась как «дубль» чужой ЛИЧНОЙ записи, то есть терялась
    // из-за того, чего мы не имеем права видеть (issue #45). Дубль общей встречи виден и
    // убирается руками; потерянная встреча не восстанавливается.
    const meetingDup = await findDuplicateMeeting(supabase, {
      groupId,
      entryDate: startTime ? startTime.split("T")[0] : null,
      startedAt: startTime ?? null,
      attendees: dedupAttendees,
      // Название — сигнал для источников без списка участников (Granola и записи из комнаты).
      title,
    });
    if (meetingDup) {
      console.log("read-ai skip duplicate meeting", meetingId, "→", meetingDup.id, `(${meetingDup.source})`);
      return new Response(JSON.stringify({ ok: true, duplicate: true, id: meetingDup.id }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }

    // Use transcript as primary source for tezises; fall back to summary+chapters if no transcript
    const tezisSource = transcript
      ? `Встреча: ${title}\n\nСтенограмма:\n${transcript.slice(0, 12000)}`
      : fullContent.slice(0, 6000);

    // Тезисы + метаданные + embedding параллельно. Автоматического извлечения задач здесь
    // больше нет (05.09.2026): оно писало их в статус `pending`, который не показывает ни
    // веб, ни рекордер, — то есть создавало задачи, невидимые всем. Задачи из встречи делает
    // человек кнопкой «Сгенерировать задачи» в вебе.
    const aiKey = await openAIKeyHandle(supabase, groupId);
    const [tezises, embedding, countries] = await Promise.all([
      chatComplete(aiKey, TEZISY_PROMPT, buildTezisyUserMessage(tezisSource)),
      getEmbedding(aiKey, fullContent),
      extractCountries(aiKey, fullContent),
    ]);

    // Extract meeting date for display
    const meetingDateStr = startTime
      ? new Date(startTime).toLocaleDateString("ru-RU", { day: "2-digit", month: "2-digit", year: "numeric" })
      : "неизвестна";
    const entryDateIso = startTime ? startTime.split("T")[0] : null;

    // Save to knowledge base with confirmed: false (awaiting user confirmation)
    const { data: savedEntry } = await supabase.from("entries").insert({
      content: fullContent,
      summary: tezises,
      embedding,
      added_by: "read_ai",
      source: "read_ai",
      metadata: { meeting_id: meetingId, title, duration, confirmed: false, entry_date: entryDateIso },
      countries,
      entry_type: "meeting",
      entry_date: entryDateIso,
      group_id: groupId,
      visible_group_ids: visibleGroupIds,
    }).select("id").single();

    const entryId = (savedEntry as { id: string } | null)?.id ?? meetingId;

    // Build confirmation notification
    const durationStr = duration ? ` · ${Math.round(duration / 60)} мин` : "";
    const participantsStr = participants
      .map((p) => (p.name ?? p.first_name ?? "") as string)
      .filter(Boolean)
      .slice(0, 5)
      .join(", ");

    let text = `📋 <b>Новая встреча получена</b>\n`;
    text += `<b>${escapeHtml(title)}</b>${durationStr}\n`;
    text += `📅 ${meetingDateStr}`;
    if (participantsStr) text += `\n👥 ${escapeHtml(participantsStr)}`;
    text += `\n\nПроверьте и подтвердите:`;

    await sendTelegramInline(text, [
      [
        { text: "✅ Сохранить", callback_data: `mc_${entryId}` },
        { text: "✏️ Название", callback_data: `met_${entryId}` },
        { text: "📅 Дата", callback_data: `med_${entryId}` },
      ],
      [{ text: "🗑 Удалить", callback_data: `md_${entryId}` }],
    ]);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    await sendTelegram(`⚠️ Ошибка обработки встречи: ${msg}`);
    return new Response("Error", { status: 500 });
  }

  return new Response("OK", { status: 200 });
});

// Короткая расшифровка клипа (диктовка задачи из рекордера, до пары МБ): отдельно от
// transcribeAudio встреч, у которой свои сегменты, фильтры и лиз. Основная модель — gpt-transcribe
// (whisper-1 OpenAI отключает 26.02.2027, issue #1046); на отказ API про модель или параметры —
// один фолбэк на whisper-1 с пометкой в логе. Ключ — пространства человека (ModelAuth),
// расход пишется в model_usage с подписью purpose.
import { type ClipReserveOptions, type ClipTranscript, clipWithReserve } from "./clip-stt-reserve.ts";
import { ExternalFetchError } from "./external-fetch.ts";
import { sttAvailabilityFailure, SttFailure } from "./stt-reserve.ts";
import { refineWhisperReply, type WhisperReply } from "./whisper-segments.ts";
import { type ModelAuth, openaiFetch } from "./meeting-processor.ts";
import { COUNTRY_NAMES } from "./countries.ts";
import { glossaryWhisperHint, MEETING_GLOSSARY } from "./glossary.ts";
import { isRepeatedFiller, isWhisperHallucination } from "./whisper-hallucinations.ts";

export const SHORT_TRANSCRIBE_MODEL = "gpt-transcribe";
export const SHORT_TRANSCRIBE_FALLBACK_MODEL = "whisper-1";
/** Потолок на один вызов: клип короткий, долгая тишина в ответе значит сбой, а не работу. */
export const SHORT_TRANSCRIBE_TIMEOUT_MS = 40_000;
const URL = "https://api.openai.com/v1/audio/transcriptions";
/** Статусы «модель или параметры не подошли» — только на них идём на запасную модель. */
const MODEL_REJECTED = new Set([400, 404, 422]);
const MAX_KEYWORDS = 50;

export type ShortTranscript = ClipTranscript;

/** Имена, которые модели полезно знать заранее: словарь встреч + названия рынков. */
export function transcribeKeywords(): string[] {
  const names = [...MEETING_GLOSSARY.map((g) => g.canonical), ...Object.values(COUNTRY_NAMES)];
  return [...new Set(names)].slice(0, MAX_KEYWORDS);
}

/** Тишина и «титры» из ютуб-обучения — не речь: пусто, а не задача «Спасибо за просмотр». */
export function cleanShortText(raw: unknown): string {
  const text = typeof raw === "string" ? raw.trim() : "";
  if (!text || isWhisperHallucination(text)) return "";
  return isRepeatedFiller([text]) ? "" : text;
}

type Fetcher = typeof openaiFetch;

function formFor(model: string, audio: Blob, filename: string, lang?: string, verbose = false): FormData {
  const form = new FormData();
  form.append("file", audio, filename);
  form.append("model", model);
  form.append("response_format", verbose ? "verbose_json" : "json");
  if (!verbose) form.append("prompt", glossaryWhisperHint());
  if (model === SHORT_TRANSCRIBE_MODEL) {
    for (const k of transcribeKeywords()) form.append("keywords[]", k);
    if (lang) form.append("languages[]", lang);
  } else if (lang) {
    form.append("language", lang);
  }
  return form;
}

async function once(
  fetcher: Fetcher,
  auth: ModelAuth,
  model: string,
  audio: Blob,
  filename: string,
  lang: string | undefined,
  purpose: string,
  signal?: AbortSignal,
  verbose = false,
): Promise<
  { ok: true; text: string; model?: string } | {
    ok: false;
    status: number;
    message: string;
    code?: unknown;
    managed?: boolean;
  }
> {
  const timeout = AbortSignal.timeout(SHORT_TRANSCRIBE_TIMEOUT_MS);
  let res: Response;
  try {
    res = await fetcher(
      auth,
      URL,
      { method: "POST", body: formFor(model, audio, filename, lang, verbose) },
      AbortSignal.any([...(signal ? [signal] : []), timeout]),
      1,
      purpose,
    );
  } catch (error) {
    signal?.throwIfAborted();
    if (error instanceof ExternalFetchError || timeout.aborted) throw new SttFailure("openai_stt_unavailable", true);
    throw error;
  }
  const data = await res.json().catch(() => null) as (WhisperReply & { error?: { code?: unknown } }) | null;
  if (!res.ok) {
    return {
      ok: false,
      status: res.status,
      message: `HTTP ${res.status}`,
      code: data?.error?.code,
      managed: res.headers.has("x-swarm-ai-managed"),
    };
  }
  const text = verbose ? refineWhisperReply(data ?? {}).segments.map((s) => s.text).join(" ") : data?.text;
  return { ok: true, text: cleanShortText(text), model: res.headers.get("x-swarm-ai-model") ?? undefined };
}

/**
 * Расшифровывает короткий клип. Бросает Error при отказе API (после фолбэка) — вызывающий
 * отвечает 502; пустой `text` — «ничего не услышал» (тишина, шум, галлюцинация).
 * `lang` — ISO-639-1 подсказка языка (ru/en/sr), необязательная.
 */
async function primaryShortClip(
  auth: ModelAuth,
  audio: Blob,
  filename: string,
  opts: ClipReserveOptions & { fetcher?: Fetcher } = {},
): Promise<ShortTranscript> {
  const fetcher = opts.fetcher ?? openaiFetch;
  const purpose = opts.purpose ?? "task:voice-transcription";
  const first = await once(fetcher, auth, SHORT_TRANSCRIBE_MODEL, audio, filename, opts.lang, purpose, opts.signal);
  if (first.ok) return { text: first.text, model: first.model ?? SHORT_TRANSCRIBE_MODEL, fallback: false };
  if (sttAvailabilityFailure(first.status, first.code)) throw new SttFailure("openai_stt_unavailable", true);
  if (first.managed || !MODEL_REJECTED.has(first.status)) {
    throw new Error(`${SHORT_TRANSCRIBE_MODEL}: ${first.message}`);
  }
  console.warn(
    `[short-transcribe] ${SHORT_TRANSCRIBE_MODEL} отказал (${first.status}: ${first.message}) — фолбэк на ${SHORT_TRANSCRIBE_FALLBACK_MODEL}`,
  );
  const second = await once(
    fetcher,
    auth,
    SHORT_TRANSCRIBE_FALLBACK_MODEL,
    audio,
    filename,
    opts.lang,
    purpose,
    opts.signal,
  );
  if (!second.ok) {
    throw new SttFailure(`openai_stt_http_${second.status}`, sttAvailabilityFailure(second.status, second.code));
  }
  return { text: second.text, model: second.model ?? SHORT_TRANSCRIBE_FALLBACK_MODEL, fallback: true };
}

/** Shared opt-in reserve; successful primary never invokes Officina. */
export function transcribeShortClip(
  auth: ModelAuth,
  audio: Blob,
  filename: string,
  opts: ClipReserveOptions & { fetcher?: Fetcher } = {},
): Promise<ShortTranscript> {
  return clipWithReserve(
    auth.groupId,
    audio,
    filename,
    (signal) => primaryShortClip(auth, audio, filename, { ...opts, signal }),
    { ...opts, purpose: opts.purpose ?? "task:voice-transcription" },
  );
}

/** Bot voice retains Whisper verbose filtering and has the same Officina reserve. */
export function transcribeBotClip(
  auth: ModelAuth,
  audio: Blob,
  filename: string,
  opts: ClipReserveOptions & { fetcher?: Fetcher } = {},
): Promise<ShortTranscript> {
  const purpose = "bot:voice-transcription";
  return clipWithReserve(auth.groupId, audio, filename, async (signal) => {
    const result = await once(
      opts.fetcher ?? openaiFetch,
      auth,
      SHORT_TRANSCRIBE_FALLBACK_MODEL,
      audio,
      filename,
      opts.lang,
      purpose,
      signal,
      true,
    );
    if (!result.ok) {
      throw new SttFailure(`openai_stt_http_${result.status}`, sttAvailabilityFailure(result.status, result.code));
    }
    return { text: result.text, model: SHORT_TRANSCRIBE_FALLBACK_MODEL, fallback: false };
  }, { ...opts, purpose });
}

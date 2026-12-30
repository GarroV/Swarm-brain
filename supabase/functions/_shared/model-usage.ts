// Учёт расхода OpenAI на нашей стороне (issue #311, владелец 02.10.2026: «очень надо. заведи это
// все в админскую панель»). Каждый ответ OpenAI несёт `usage` (токены) или длительность аудио —
// раньше это выбрасывалось, и «куда ушли деньги» отвечалось только в кабинете OpenAI, одной
// кучей со всеми системами под тем же ключом (#312). Теперь каждый удачный вызов — строка в
// `model_usage`: что, какой моделью, сколько токенов/секунд и во что обошлось.
//
// Запись идёт из `externalFetch` — через него ходят ВСЕ вызовы OpenAI, поэтому учёт полный без
// правки каждого места. Подпись `purpose` (зачем звали) и связь со встречей — по желанию вызывающего.
// Учёт никогда не роняет вызов: сбой записи — строка в лог.
import { AsyncLocalStorage } from "node:async_hooks";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { readOpenAiSseEvents } from "./openai-sse.ts";
import { roundUsageUsd } from "./model-usage-cost.ts";

export type UsageKind = "chat" | "embedding" | "transcription" | "other";

/** Что вызывающий может сообщить о вызове сверх того, что видно из запроса и ответа. */
export interface UsageLabel {
  /** Зачем звали: «tezisy», «search», «embedding:entry»… Без подписи — «unlabeled». */
  purpose?: string;
  connectionId?: string;
  provider?: string;
  source?: string;
  meetingId?: string;
  entryId?: string;
  groupId?: string;
}

// Подпись на всю цепочку вызовов: обработчик встречи задаёт её один раз (`withUsageLabel`), и
// каждый вызов модели внутри — транскрибация, тезисы, задачи — записывается на эту встречу,
// без протаскивания id через каждую функцию. Подпись вызова (`opts.usage`) уточняет её поверх.
const usageScope = new AsyncLocalStorage<UsageLabel>();

/** Склейка подписей: пустое поле («не знаю») не затирает то, что уже задал обработчик выше. */
function mergeLabels(...labels: Array<UsageLabel | undefined>): UsageLabel {
  const out: Record<string, string> = {};
  for (const l of labels) {
    for (const [k, v] of Object.entries(l ?? {})) if (v) out[k] = v;
  }
  return out;
}

export function withUsageLabel<T>(label: UsageLabel, fn: () => Promise<T>): Promise<T> {
  return usageScope.run(mergeLabels(usageScope.getStore(), label), fn);
}
/** Connection health uses exactly the same effective source/workspace as usage accounting. */
export function effectiveUsageLabel(label?: UsageLabel): UsageLabel {
  return mergeLabels(usageScope.getStore(), label);
}

// Цены, USD. Источник — прайс OpenAI на 02.10.2026; модель без цены честно даёт cost = null,
// а не ноль: админка показывает её токены и пометку «цена не задана».
// Токены — за 1M; транскрибация — за минуту аудио. `cached` — вход, взятый из кэша промпта
// (он входит в prompt_tokens, но стоит дешевле); reasoning-токены входят в completion_tokens
// и оплачиваются как выход, отдельной цены у них нет.
const PRICES: Record<string, { input?: number; cached?: number; output?: number; perMinute?: number }> = {
  "gpt-5.6-terra": { input: 2, cached: 0.2, output: 12 },
  "claude-sonnet-5-5": { input: 2, cached: 0.1, output: 10 },
  "claude-opus-5-5": { input: 4, cached: 0.2, output: 20 },
  "claude-fable-5-2": { input: 8, cached: 0.2, output: 40 },
  "claude-haiku-5-5": { input: 0.10, cached: 0.01, output: 0.50 },
  "gpt-4o-mini": { input: 0.15, cached: 0.075, output: 0.6 },
  "gpt-4o": { input: 2.5, cached: 1.25, output: 10 },
  "text-embedding-3-small": { input: 0.02 },
  "whisper-1": { perMinute: 0.006 },
  "gpt-transcribe": { perMinute: 0.0045 },
};

/** Цена модели; датированная версия («gpt-4o-mini-2024-07-18») — по базовой. */
function priceOf(model: string) {
  if (PRICES[model]) return PRICES[model];
  const base = Object.keys(PRICES).sort((a, b) => b.length - a.length)
    .find((m) => new RegExp(`^${m.replace(/[.]/g, "\\.")}-\\d{4}-\\d{2}-\\d{2}$`).test(model));
  return base ? PRICES[base] : null;
}

export interface UsageNumbers {
  model: string | null;
  kind: UsageKind;
  promptTokens?: number | null;
  cachedTokens?: number | null;
  cacheCreationTokens?: number | null;
  completionTokens?: number | null;
  audioSeconds?: number | null;
}

const round6 = (n: number) => Math.round(n * 1e6) / 1e6;

function unroundedCostUsd(u: UsageNumbers): number | null {
  if (!u.model) return null;
  const p = u.model === "claude-haiku-5-5" && (u.promptTokens ?? 0) > 100_000
    ? { input: 0.5, cached: 0.05, output: 2.5 }
    : priceOf(u.model);
  if (!p) return null;
  if (u.kind === "transcription") {
    if (p.perMinute === undefined || u.audioSeconds == null) return null;
    return (u.audioSeconds / 60) * p.perMinute;
  }
  if (p.input === undefined || u.promptTokens == null) return null;
  const out = u.completionTokens ?? 0;
  if (out > 0 && p.output === undefined) return null;
  const cached = Math.min(u.cachedTokens ?? 0, u.promptTokens);
  const input = (u.promptTokens - cached - (u.cacheCreationTokens ?? 0)) * p.input + cached * (p.cached ?? p.input);
  if (u.cacheCreationTokens) return null; // Cache write duration is not priced without a confirmed tier.
  return (input + out * (p.output ?? 0)) / 1_000_000;
}

/** Legacy amount and export: retain the original six-decimal calculation independently. */
export function costUsd(u: UsageNumbers): number | null {
  const cost = unroundedCostUsd(u);
  return cost === null ? null : round6(cost);
}

/** Future recorded amount; null still means unknown price or missing usage. */
export function preciseCostUsd(u: UsageNumbers): number | null {
  const cost = unroundedCostUsd(u);
  return cost === null ? null : roundUsageUsd(cost);
}

export interface ParsedUsage {
  model: string | null;
  promptTokens: number | null;
  cachedTokens: number | null;
  cacheCreationTokens?: number | null;
  completionTokens: number | null;
  reasoningTokens: number | null;
  audioSeconds: number | null;
}

const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

/** Числа расхода из тела ответа OpenAI. */
export function parseUsage(kind: UsageKind, body: unknown): ParsedUsage {
  const b = (body ?? {}) as Record<string, unknown>;
  const usage = (b.usage ?? {}) as Record<string, unknown>;
  const details = (usage.completion_tokens_details ?? {}) as Record<string, unknown>;
  const promptDetails = (usage.prompt_tokens_details ?? usage.input_tokens_details ?? {}) as Record<
    string,
    unknown
  >;
  return {
    model: typeof b.model === "string" ? b.model : null,
    promptTokens: num(usage.prompt_tokens) ??
      (num(usage.input_tokens) === null
        ? null
        : Number(usage.input_tokens) + Number(usage.cache_read_input_tokens ?? 0) +
          Number(usage.cache_creation_input_tokens ?? 0)),
    ...(usage.cache_creation_input_tokens === undefined
      ? {}
      : { cacheCreationTokens: num(usage.cache_creation_input_tokens) }),
    cachedTokens: num(promptDetails.cached_tokens) ?? num(usage.cache_read_input_tokens),
    completionTokens: kind === "embedding" ? null : num(usage.completion_tokens) ?? num(usage.output_tokens),
    reasoningTokens: num(details.reasoning_tokens),
    // whisper-1 (verbose_json) даёт duration; gpt-transcribe (json) — usage {type:"duration", seconds}.
    audioSeconds: kind === "transcription"
      ? num(b.duration) ?? (usage.type === "duration" ? num(usage.seconds) : null)
      : null,
  };
}

/** Модель из тела запроса: JSON-строка или форма (транскрибация). */
export function requestModel(init: { body?: unknown }): string | null {
  const body = init.body;
  if (body instanceof FormData) {
    const m = body.get("model");
    return typeof m === "string" ? m : null;
  }
  if (typeof body === "string") {
    try {
      const m = (JSON.parse(body) as { model?: unknown }).model;
      return typeof m === "string" ? m : null;
    } catch {
      return null;
    }
  }
  return null;
}

export function usageKind(url: string): UsageKind {
  if (
    url.includes("/chat/completions") || url.includes("/responses") || url === "https://api.anthropic.com/v1/messages"
  ) return "chat";
  if (url.includes("/embeddings")) return "embedding";
  if (url.includes("/audio/transcriptions")) return "transcription";
  return "other";
}

type Insert = (row: Record<string, unknown>) => Promise<{ error: { message: string } | null }>;

// Свой fetch, снятый при загрузке модуля: запись расхода — не вызов модели, и подмена
// globalThis.fetch в тестах (они считают запросы к OpenAI) не должна её ловить.
const nativeFetch = globalThis.fetch;

let insertRow: Insert | null | undefined;
function envInsert(): Insert | null {
  if (insertRow !== undefined) return insertRow;
  const url = Deno.env.get("SUPABASE_URL");
  const key = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!url || !key) return (insertRow = null);
  const db = createClient(url, key, { global: { fetch: (input, init) => nativeFetch(input, init) } });
  insertRow = async (row) => await db.from("model_usage").insert(row);
  return insertRow;
}

/** Только модель и usage из SSE; текст дельт не накапливается. */
async function responseUsageBody(res: Response): Promise<unknown> {
  const copy = res.clone();
  if (!res.headers.get("content-type")?.toLowerCase().includes("text/event-stream")) {
    return await copy.json().catch(() => null);
  }
  const reader = copy.body?.getReader();
  if (!reader) return null;
  const decoder = new TextDecoder();
  let buffer = "";
  let done = false;
  let model: string | null = null;
  let usage: Record<string, unknown> | null = null;
  const consume = (text: string) => {
    const next = readOpenAiSseEvents(buffer + text, done);
    buffer = next.rest;
    done = next.done;
    for (const raw of next.frames) {
      if (!raw || typeof raw !== "object" || Array.isArray(raw)) continue;
      const frame = raw as Record<string, unknown>;
      if (typeof frame.model === "string") model = frame.model;
      if (frame.usage && typeof frame.usage === "object" && !Array.isArray(frame.usage)) {
        usage = frame.usage as Record<string, unknown>;
      }
    }
  };
  try {
    while (!done) {
      const next = await reader.read();
      if (next.done) {
        consume(decoder.decode() + "\n\n");
        break;
      }
      consume(decoder.decode(next.value, { stream: true }));
    }
  } catch {
    // Прерванный поток может не содержать usage: оставляем null, не выдумываем нулевую цену.
    console.warn("[model-usage] incomplete stream; usage may be unknown");
  } finally {
    if (done) void reader.cancel().catch(() => {});
    reader.releaseLock();
  }
  return { model, usage };
}

/**
 * Записать расход удачного вызова. Ответ читается из копии — оригинал остаётся вызывающему.
 * Никогда не бросает: учёт не должен ронять работу.
 */
export async function recordModelUsage(
  url: string,
  init: RequestInit,
  res: Response,
  label: UsageLabel | undefined,
  insert: Insert | null = envInsert(),
): Promise<void> {
  if (!insert) return;
  try {
    const kind = usageKind(url);
    const body = await responseUsageBody(res);
    const parsed = parseUsage(kind, body);
    const model = parsed.model ?? requestModel(init);
    const scoped = mergeLabels(usageScope.getStore(), label);
    const { error } = await insert({
      kind,
      model,
      provider: scoped.provider ?? "openai",
      key_source: scoped.source ?? null,
      connection_id: scoped.connectionId ?? null,
      cached_tokens: parsed.cachedTokens,
      cache_creation_tokens: parsed.cacheCreationTokens,
      purpose: scoped.purpose ?? "unlabeled",
      meeting_id: scoped.meetingId ?? null,
      entry_id: scoped.entryId ?? null,
      group_id: scoped.groupId ?? null,
      prompt_tokens: parsed.promptTokens,
      completion_tokens: parsed.completionTokens,
      reasoning_tokens: parsed.reasoningTokens,
      audio_seconds: parsed.audioSeconds,
      cost_usd: costUsd({ ...parsed, model, kind }),
      cost_usd_precise: preciseCostUsd({ ...parsed, model, kind }),
    });
    if (error) console.error("[model-usage] insert failed:", error.message);
  } catch (e) {
    console.error("[model-usage] record failed:", e instanceof Error ? e.message : String(e));
  }
}

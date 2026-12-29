// Capability-specific decisions. Calendar policy: UTC month boundary is a review window,
// never a promise that the provider has reset billing.
export type EmbeddingOutcome = { reason: string | null; nextCheck: string };
export function embeddingOutcome(status: number, code: string | null, valid: boolean, now: Date): EmbeddingOutcome {
  if (status >= 200 && status < 300 && valid) return { reason: null, nextCheck: now.toISOString() };
  const reason = status === 429 && code ? code : status >= 200 && status < 300 ? "invalid_embedding" : `http_${status}`;
  const monthly = reason === "project_spend_limit_exceeded";
  return {
    reason,
    nextCheck: new Date(
      monthly ? Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1) : now.getTime() + 15 * 60_000,
    ).toISOString(),
  };
}
export function validEmbedding(data: unknown): boolean {
  const v = (data as { data?: { embedding?: unknown }[] })?.data?.[0]?.embedding;
  return Array.isArray(v) && v.length === 1536 && v.every((n) => typeof n === "number" && Number.isFinite(n));
}
export const embeddingMessages: Record<
  string,
  { queued: string; waiting: string; recovered: string; failure: string }
> = {
  en: {
    queued:
      "Content is saved; search indexing is queued. It will continue automatically when OpenAI is available; recovery time is not guaranteed.",
    waiting:
      "OpenAI embedding indexing is waiting for the spending limit to recover. Content is saved. Known since {since}; next review {next} (UTC), without a guarantee of reset. Text features remain available.",
    recovered:
      "OpenAI embedding indexing has recovered after a successful embedding. Saved content is being indexed in limited batches.",
    failure:
      "OpenAI embedding indexing is waiting after a different provider failure ({reason}). Content is saved. Since {since}; next review {next} (UTC).",
  },
  ru: {
    queued:
      "Содержимое сохранено; поисковая индексация поставлена в очередь. Она продолжится автоматически при доступном OpenAI; время восстановления не гарантировано.",
    waiting:
      "Индексация OpenAI embeddings ожидает восстановления лимита расходов. Содержимое сохраняется. Известно с {since}; следующая проверка {next} (UTC), без гарантии сброса лимита. Текстовые функции доступны.",
    recovered:
      "Индексация OpenAI embeddings восстановилась: получен корректный embedding. Сохранённые материалы индексируются небольшими порциями.",
    failure:
      "Индексация OpenAI embeddings ожидает после другого отказа провайдера ({reason}). Содержимое сохраняется. Начало {since}; следующая проверка {next} (UTC).",
  },
};
export function queuedIndexNotice(language = "en"): string {
  return (embeddingMessages[language] ?? embeddingMessages.en).queued;
}
export function embeddingNotice(language: string, reason: string | null, since: string | null, next: string): string {
  const dict = embeddingMessages[language] ?? embeddingMessages.en;
  return (reason === null ? dict.recovered : reason === "project_spend_limit_exceeded" ? dict.waiting : dict.failure)
    .replace("{since}", since ?? "—").replace("{next}", next).replace("{reason}", reason ?? "");
}

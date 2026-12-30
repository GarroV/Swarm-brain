// Pure connection health policy. No credentials or provider diagnostics cross this contract.
export type Capability = "auth" | "text" | "stt" | "embeddings";
export type HealthReason =
  | "missing"
  | "disabled"
  | "deleted"
  | "unreadable"
  | "auth"
  | "quota"
  | "rate_limit"
  | "network"
  | "provider"
  | "unsupported";
export type Evidence = {
  monthly?: boolean;
  reason: HealthReason | null;
  proof: "failure" | "limited" | "confirmed" | "configuration";
  indexing?: { since: string | null; next: string };
};
export type Connection = {
  /** Actual request billing headers, if present; never infer that different keys share a project. */
  billingPartition?: string;
  provider: "openai" | "anthropic";
  source: "workspace" | "server";
  groupId?: string;
  capability: Capability;
};
export function budgetReview(now: Date): string {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1)).toISOString();
}
export const budgetWords: Record<string, { waiting: string; recovered: string }> = {
  en: {
    waiting:
      "Known {provider} spending-limit incident: {scope}. Since {since}; next review {next} UTC (not a guarantee of reset). Content is saved; capability status is tracked separately.",
    recovered:
      "{provider} budget incident recovered: {scope}. All affected functions have confirmed working results. Saved indexing resumes in bounded batches.",
  },
  ru: {
    waiting:
      "Известное ограничение расходов {provider}: {scope}. Начало {since}; следующая проверка {next} UTC (не гарантия сброса). Содержимое сохраняется; статус функций учитывается отдельно.",
    recovered:
      "Ограничение расходов {provider} снято: {scope}. Все затронутые функции подтвердили рабочий результат. Индексация сохранённого продолжается небольшими порциями.",
  },
};
export function classifyHealth(status: number, code?: string | null): Evidence {
  if (status >= 200 && status < 300) return { reason: null, proof: "limited" };
  if (status === 0) return { reason: "network", proof: "failure" };
  if (status === 401 || status === 403) return { reason: "auth", proof: "failure" };
  if (
    status === 402 ||
    ["insufficient_quota", "project_spend_limit_exceeded", "billing_hard_limit_reached", "billing_not_active"].includes(
      code ?? "",
    )
  ) return { reason: "quota", proof: "failure" };
  if (status === 429) return { reason: "rate_limit", proof: "failure" };
  if (["model_not_found", "unsupported_capability", "unsupported_model"].includes(code ?? "")) {
    return { reason: "unsupported", proof: "failure" };
  }
  return status >= 500 ? { reason: "provider", proof: "failure" } : { reason: null, proof: "limited" };
}
export function connectionFor(url: string, source?: string, groupId?: string): Connection | null {
  const u = new URL(url);
  const provider = u.hostname === "api.openai.com" ? "openai" : u.hostname === "api.anthropic.com" ? "anthropic" : null;
  if (!provider || source !== "server" && source !== "workspace" || source === "workspace" && !groupId) return null;
  const capability = u.pathname.endsWith("/embeddings")
    ? "embeddings"
    : u.pathname.includes("/audio/transcriptions")
    ? "stt"
    : /\/(chat\/completions|messages)$/.test(u.pathname)
    ? "text"
    : u.pathname.endsWith("/models")
    ? "auth"
    : null;
  return capability ? { provider, source, groupId, capability } : null;
}
export type ReserveOutcome = "unknown" | "disabled" | "succeeded" | "failed" | "unsupported";
export const healthWords: Record<
  string,
  {
    failure: string;
    recovered: string;
    reasons: Record<HealthReason, string>;
    capabilities: Record<Capability, string>;
    reserves: Record<ReserveOutcome, string>;
    indexing: string;
  }
> = {
  en: {
    indexing:
      " Content is saved; indexing waits for provider recovery. Known since {since}; next review {next} (UTC), without a guarantee of reset.",
    failure:
      "Connection problem: {scope}. Provider: {provider}. Cause: {reason}. Affected function: {capability}. Reserve: {reserve}.",
    recovered:
      "Connection recovered: {scope}. Provider: {provider}. Confirmed function: {capability}. Reserve: {reserve}.",
    reasons: {
      missing: "required key is missing",
      disabled: "disabled in settings",
      deleted: "key removed in settings",
      unreadable: "stored key cannot be read",
      auth: "provider rejected access",
      quota: "quota or spending limit",
      rate_limit: "request rate limit",
      network: "network or timeout",
      provider: "temporary provider failure",
      unsupported: "capability or model unavailable",
    },
    capabilities: {
      auth: "API access only; generation and quota unverified",
      text: "text generation, summaries and tasks",
      stt: "audio transcription",
      embeddings: "semantic indexing and search",
    },
    reserves: {
      unknown: "no confirmed outcome",
      disabled: "disabled in settings",
      succeeded: "request completed successfully",
      failed: "request failed",
      unsupported: "no reserve for this function",
    },
  },
  ru: {
    indexing:
      " Содержимое сохраняется; индексация ожидает восстановления провайдера. Известно с {since}; следующая проверка {next} (UTC), без гарантии сброса лимита.",
    failure:
      "Проблема подключения: {scope}. Провайдер: {provider}. Причина: {reason}. Затронутая функция: {capability}. Резерв: {reserve}.",
    recovered:
      "Подключение восстановлено: {scope}. Провайдер: {provider}. Подтверждённая функция: {capability}. Резерв: {reserve}.",
    reasons: {
      missing: "отсутствует обязательный ключ",
      disabled: "отключено в настройках",
      deleted: "ключ удалён в настройках",
      unreadable: "сохранённый ключ не читается",
      auth: "провайдер отклонил доступ",
      quota: "квота или лимит расходов",
      rate_limit: "ограничена частота запросов",
      network: "сеть или таймаут",
      provider: "временный отказ провайдера",
      unsupported: "функция или модель недоступна",
    },
    capabilities: {
      auth: "только доступ к API; генерация и квота не проверены",
      text: "генерация текста, тезисы и задачи",
      stt: "распознавание аудио",
      embeddings: "семантическая индексация и поиск",
    },
    reserves: {
      unknown: "подтверждённого результата нет",
      disabled: "отключён в настройках",
      succeeded: "запрос успешно выполнен",
      failed: "запрос завершился ошибкой",
      unsupported: "резерва для этой функции нет",
    },
  },
};
export function healthNotice(
  language: string,
  c: Connection,
  e: Evidence,
  reserve: ReserveOutcome = "unknown",
): string {
  const w = healthWords[language] ?? healthWords.en;
  const date = (value: string | null) =>
    value
      ? new Intl.DateTimeFormat(language in healthWords ? language : "en", {
        dateStyle: "medium",
        timeStyle: "short",
        timeZone: "UTC",
      }).format(new Date(value))
      : "—";
  const indexing = c.capability === "embeddings" && e.reason && e.indexing
    ? w.indexing.replace("{since}", date(e.indexing.since)).replace("{next}", date(e.indexing.next))
    : "";
  return (e.reason === null ? w.recovered : w.failure).replace("{provider}", c.provider)
    .replace("{reason}", e.reason ? w.reasons[e.reason] : "")
    .replace("{capability}", w.capabilities[c.capability]).replace("{reserve}", w.reserves[reserve]) + indexing;
}

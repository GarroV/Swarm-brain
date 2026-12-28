export type TextProvider = "openai" | "anthropic";
export type CheckStatus = "accepted" | "auth" | "quota" | "rate_limit" | "provider" | "network";
export type TextProviderStatus = {
  provider: TextProvider | "legacy" | "disabled";
  model: string | null;
  source: "workspace" | "server";
  last4: string | null;
  checked_at: string | null;
  check_status: CheckStatus | null;
  storage_available: boolean;
  defaults?: Partial<Record<TextProvider, string>>;
  capabilities?: { text: boolean; vision: boolean; tools: boolean; stt: boolean; embeddings: boolean };
};
export type TextChannel = "primary" | "reserve";
export type TextConnections = { primary: TextProviderStatus; reserve: TextProviderStatus; reserve_enabled: boolean };
export type TextProviderUpdate = { channel: TextChannel; model?: string; key?: string; enabled?: boolean }
  | { channel: "primary"; provider: "legacy"; confirm_server_key: true };
type Request = <T>(path: string, options?: RequestInit) => Promise<T>;

export const textProviderErrorCodes = [
  "invalid_provider", "invalid_model", "invalid_format", "storage_unavailable", "confirmation_required",
  "provider_disabled", "provider_unavailable", "key_missing", "key_unreadable", "auth", "quota",
  "rate_limit", "provider", "network", "permission", "unknown",
] as const;
export type TextProviderErrorCode = typeof textProviderErrorCodes[number];
export class TextProviderError extends Error {
  constructor(readonly code: TextProviderErrorCode) { super(code); }
}
/** Never expose raw HTTP/provider messages, which may echo credentials. */
export function textProviderErrorCode(error: unknown): TextProviderErrorCode {
  if (error instanceof TextProviderError) return error.code;
  if (typeof error !== "object" || !error) return "unknown";
  const { status, body } = error as { status?: number; body?: { code?: string } };
  if (status === 401 || status === 403 || status === 404) return "permission";
  return textProviderErrorCodes.find((code) => code === body?.code) ?? "unknown";
}

/** Draft stays in component memory; model-only updates omit the secret entirely. */
export function textProviderUpdate(status: TextProviderStatus | null, channel: TextChannel, model: string, key: string): TextProviderUpdate | null {
  if (!status?.storage_available || !model.trim()) return null;
  if ((channel === "primary" && status.provider === "anthropic") || (channel === "reserve" && (status.provider === "openai" || status.provider === "legacy"))) return null;
  const secret = key.trim();
  if (!secret && !(status.source === "workspace" && status.last4)) return null;
  return { channel, model: model.trim(), ...(secret ? { key: secret } : {}) };
}

export function maskedTextProviderKey(status: TextProviderStatus): string | null {
  return status.last4 ? `…${status.last4.slice(-4)}` : null;
}

export function createTextProviderApi(request: Request, demo = false) {
  function project(data: TextProviderStatus): TextProviderStatus {
    return {
      provider: data.provider, model: data.model, source: data.source,
      last4: data.last4?.slice(-4) ?? null, checked_at: data.checked_at,
      check_status: data.check_status, storage_available: data.storage_available,
      defaults: data.defaults, capabilities: data.capabilities,
    };
  }
  async function call(wsId: string, options?: RequestInit, suffix = "") {
    try {
      // A demo must never send an entered key to a live service.
      if (demo) throw new TextProviderError("permission");
      const data = await request<TextConnections>(`/admin/workspaces/${encodeURIComponent(wsId)}/text-provider${suffix}`, { ...options, cache: "no-store" });
      // Explicit readback projection keeps unexpected response fields out of UI state.
      return {
        primary: project(data.primary), reserve: project(data.reserve), reserve_enabled: data.reserve_enabled,
      } satisfies TextConnections;
    } catch (error) { throw new TextProviderError(textProviderErrorCode(error)); }
  }
  return {
    fetchTextProvider: (wsId: string) => call(wsId),
    saveTextProvider: (wsId: string, update: TextProviderUpdate) => call(wsId, { method: "PUT", body: JSON.stringify(update) }),
    checkTextProvider: (wsId: string, channel: TextChannel) => call(wsId, { method: "POST", body: JSON.stringify({ channel }) }, "/check"),
    deleteTextProvider: (wsId: string, channel: TextChannel) => call(wsId, { method: "DELETE", body: JSON.stringify({ channel }) }),
  };
}

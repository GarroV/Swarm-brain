// Existing OFFICINA public SDK wire contract; fixed endpoint, no redirects/retries.
// MCP SDK грузится лениво, только когда резерв реально зовут: статический импорт тяжёлого npm-пакета
// при каждом холодном старте meeting-process выедал лимит CPU, и обработчик гиб до начала работы (28.12.2026).
import type { Client } from "npm:@modelcontextprotocol/sdk@1.32.1/client/index.js";
import { type OfficinaPort, type ReserveState, reserveUuid, SttFailure } from "./stt-reserve.ts";

const BASE = "https://officina.vasiliy-garro.workers.dev";
export const OFFICINA_STEP_TIMEOUT_MS = 60000;
const MAX_JSON_BYTES = 2000000;

/** Explicit workspace opt-in AND dedicated server credential. No server-wide fallback. */
export function officinaSttToken(groupId: string | null | undefined): string | undefined {
  const groups = (Deno.env.get("OFFICINA_STT_GROUP_IDS") ?? "").split(",").map((s) => s.trim());
  if (!groupId || !groups.includes(groupId)) return undefined;
  return Deno.env.get("OFFICINA_STT_TOKEN") || undefined;
}

async function json(response: Response): Promise<Record<string, unknown>> {
  if (!response.ok) {
    await response.body?.cancel();
    throw new SttFailure(`officina_http_${response.status}`);
  }
  const reader = response.body?.getReader();
  if (!reader) throw new SttFailure("officina_invalid_response");
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > MAX_JSON_BYTES) throw new SttFailure("officina_response_limit");
      chunks.push(value);
    }
    const bytes = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.length;
    }
    const value = JSON.parse(new TextDecoder().decode(bytes));
    if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error();
    return value;
  } catch {
    throw new SttFailure("officina_invalid_response");
  } finally {
    await reader.cancel().catch(() => {});
  }
}

export class OfficinaStt implements OfficinaPort {
  private client?: Client;
  constructor(private token: string, private fetcher: typeof fetch = fetch) {}

  private async request(path: string, init: RequestInit, signal: AbortSignal) {
    return await json(
      await this.fetcher(BASE + path, {
        ...init,
        signal,
        redirect: "error",
        headers: { ...init.headers, Authorization: `Bearer ${this.token}` },
      }),
    );
  }

  async upload(audio: Blob, filename: string, state: ReserveState, signal: AbortSignal): Promise<string> {
    if (audio.size <= 0 || audio.size > 25000000) throw new SttFailure("officina_audio_limit");
    const status = state.uploadId
      ? await this.request(`/v1/uploads/${reserveUuid(state.uploadId)}`, {}, signal)
      : await this.request("/v1/uploads", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: filename, bytes: audio.size, sha256: state.sha256 }),
      }, signal);
    const id = reserveUuid(status.upload_id);
    if (state.uploadId && state.uploadId !== id) throw new SttFailure("officina_invalid_response");
    state.uploadId = id;
    let offset = Number(status.offset);
    const chunk = Number(status.chunk_bytes);
    if (
      status.sha256 !== state.sha256 || status.bytes !== audio.size ||
      !Number.isSafeInteger(offset) || offset < 0 || offset > audio.size ||
      !Number.isSafeInteger(chunk) || chunk < 1 || chunk > 16 * 1024 * 1024
    ) {
      throw new SttFailure("officina_source_mismatch");
    }
    if (status.file) return this.file(status.file, state.sha256, audio.size);
    while (offset < audio.size) {
      const end = Math.min(offset + chunk, audio.size);
      const updated = await this.request(`/v1/uploads/${id}`, {
        method: "PATCH",
        headers: { "Upload-Offset": String(offset), "Content-Type": "application/octet-stream" },
        body: audio.slice(offset, end),
      }, signal);
      if (
        updated.upload_id !== id || updated.offset !== end || updated.bytes !== audio.size ||
        updated.sha256 !== state.sha256 || updated.chunk_bytes !== chunk
      ) {
        throw new SttFailure("officina_source_mismatch");
      }
      offset = end;
    }
    return this.file(
      await this.request(`/v1/uploads/${id}/complete`, { method: "POST" }, signal),
      state.sha256,
      audio.size,
    );
  }

  private file(value: unknown, sha256: string, bytes: number): string {
    const file = value as Record<string, unknown>;
    if (!file || file.sha256 !== sha256 || file.bytes !== bytes) throw new SttFailure("officina_source_mismatch");
    return reserveUuid(file.file_id);
  }

  async call(name: string, args: Record<string, unknown>, signal: AbortSignal): Promise<Record<string, unknown>> {
    signal.throwIfAborted();
    if (!this.client) {
      const [{ Client }, { StreamableHTTPClientTransport }] = await Promise.all([
        import("npm:@modelcontextprotocol/sdk@1.32.1/client/index.js"),
        import("npm:@modelcontextprotocol/sdk@1.32.1/client/streamableHttp.js"),
      ]);
      this.client = new Client({ name: "swarm-stt-reserve", version: "1.0.0" });
      await this.client.connect(
        new StreamableHTTPClientTransport(new URL(BASE + "/mcp"), {
          requestInit: { headers: { Authorization: `Bearer ${this.token}` }, signal, redirect: "error" },
          fetch: this.fetcher,
        }),
        { signal, timeout: 30000 },
      );
    }
    const result = await this.client.callTool({ name, arguments: args }, undefined, { signal, timeout: 30000 });
    if (result.isError || !result.structuredContent) throw new SttFailure("officina_tool_failed");
    return result.structuredContent;
  }
  async close(): Promise<void> {
    await this.client?.close().catch(() => {});
  }
}

// Durable reserve for meeting parts. No notifications, publication or source deletion.
import { type RefinedPart, refineWhisperReply } from "./whisper-segments.ts";

export type SttProvenance = {
  provider: "openai" | "officina";
  model: string;
  role: "primary" | "reserve";
  jobId?: string;
  sourceSha256?: string;
};
export type ReserveState = {
  key: string;
  startedAt: number;
  sha256: string;
  language: "auto" | "ru" | "en";
  uploadId?: string;
  fileId?: string;
  jobId?: string;
  text?: string;
  nextOffset?: number;
};
export interface OfficinaPort {
  upload(audio: Blob, filename: string, state: ReserveState, signal: AbortSignal): Promise<string>;
  call(name: string, args: Record<string, unknown>, signal: AbortSignal): Promise<Record<string, unknown>>;
}
export class SttPending extends Error {
  constructor() {
    super("stt_reserve_pending");
  }
}
export class SttFailure extends Error {
  constructor(readonly code: string, readonly reserveAllowed = false) {
    super(code);
  }
}

/** Only explicit availability failures, never invalid input, auth or safety refusal. */
export function sttAvailabilityFailure(status: number, code?: unknown): boolean {
  if (
    status !== 401 && typeof code === "string" &&
    ["insufficient_quota", "billing_hard_limit_reached", "project_spend_limit_exceeded"].includes(code)
  ) return true;
  return status === 429 || [500, 502, 503, 504].includes(status);
}
export async function sttDigest(bytes: BufferSource): Promise<string> {
  return [...new Uint8Array(await crypto.subtle.digest("SHA-256", bytes))]
    .map((b) => b.toString(16).padStart(2, "0")).join("");
}
export async function newReserveState(
  audio: Blob,
  identity: string,
  languageHint?: string,
): Promise<ReserveState> {
  const sha256 = await sttDigest(await audio.arrayBuffer());
  // Officina's current SpeechOptions accepts auto/ru/en. Other languages use auto;
  // this is a provider capability, not the product language registry.
  const language = languageHint === "ru" || languageHint === "en" ? languageHint : "auto";
  const key = await sttDigest(new TextEncoder().encode(JSON.stringify([identity, sha256, language])));
  return { key: `swarm-stt-${key}`, startedAt: Date.now(), sha256, language };
}
export function reserveUuid(value: unknown): string {
  if (typeof value !== "string" || !/^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(value)) {
    throw new SttFailure("officina_invalid_response");
  }
  return value;
}

/** One bounded durable step; pending is not a failed part and consumes no poison attempts.
 * Caller persists state using its lease + generation CAS before the next tick.
 * A crash after submit reuses the same file+idempotency key. No internal polling loop.
 */
export async function reserveStep(
  port: OfficinaPort,
  state: ReserveState,
  audio: Blob,
  filename: string,
  signal: AbortSignal,
): Promise<RefinedPart & { provenance: SttProvenance }> {
  signal.throwIfAborted();
  if (!Number.isFinite(state.startedAt) || Date.now() - state.startedAt > 3600000) {
    throw new SttFailure("officina_job_deadline");
  }
  state.fileId ??= reserveUuid(await port.upload(audio, filename, state, signal));
  if (!state.jobId) {
    const submitted = await port.call("submit_job", {
      file_id: state.fileId,
      operation: "transcribe",
      options: { language: state.language },
      idempotency_key: state.key,
    }, signal);
    state.jobId = reserveUuid(submitted.job_id);
    throw new SttPending();
  }
  const job = await port.call("get_job", { job_id: state.jobId }, signal);
  if (job.job_id !== state.jobId) throw new SttFailure("officina_invalid_response");
  if (job.state === "queued" || job.state === "running") throw new SttPending();
  if (job.state !== "succeeded") throw new SttFailure("officina_job_failed");
  const page = await port.call("read_transcript", {
    job_id: state.jobId,
    offset: state.nextOffset ?? 0,
    limit: 16000,
  }, signal);
  if (typeof page.text !== "string" || typeof page.truncated !== "boolean") {
    throw new SttFailure("officina_invalid_response");
  }
  const text = (state.text ?? "") + page.text;
  if (text.length > 128000) throw new SttFailure("officina_transcript_limit");
  if (page.truncated) {
    if (!Number.isSafeInteger(page.next_offset) || Number(page.next_offset) <= (state.nextOffset ?? 0)) {
      throw new SttFailure("officina_invalid_response");
    }
    state.text = text;
    state.nextOffset = Number(page.next_offset);
    throw new SttPending();
  }
  signal.throwIfAborted();
  // read_transcript has no segment timestamps/language/confidence. Do not invent them.
  return {
    ...refineWhisperReply({ text }),
    provenance: {
      provider: "officina",
      model: "service-managed",
      role: "reserve",
      jobId: state.jobId,
      sourceSha256: state.sha256,
    },
  };
}

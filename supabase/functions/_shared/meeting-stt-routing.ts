import { OFFICINA_STEP_TIMEOUT_MS, OfficinaStt, officinaSttToken } from "./officina-stt.ts";
import { assertModelAllowed } from "./model-scope.ts";
import {
  newReserveState,
  type OfficinaPort,
  type ReserveState,
  reserveStep,
  sttDigest,
  SttFailure,
  SttPending,
  type SttProvenance,
} from "./stt-reserve.ts";
import type { RefinedPart } from "./whisper-segments.ts";

export type SttResult = RefinedPart & { language?: string; provenance?: SttProvenance };
export type ReservePart = { path: string; done: boolean; sttReserve?: ReserveState };

export async function routeMeetingStt(
  part: ReservePart,
  audio: Blob,
  filename: string,
  groupId: string | null | undefined,
  primary: () => Promise<SttResult>,
  opts: {
    languageHint?: string;
    signal?: AbortSignal;
    token?: string;
    port?: OfficinaPort & { close?: () => Promise<void> };
  } = {},
): Promise<SttResult> {
  opts.signal?.throwIfAborted();
  assertModelAllowed("meeting-stt");
  const token = opts.token ?? officinaSttToken(groupId);
  if (!part.sttReserve || part.done) {
    try {
      const result = await primary();
      return {
        ...result,
        provenance: result.provenance ?? { provider: "openai", model: "whisper-1", role: "primary" },
      };
    } catch (error) {
      opts.signal?.throwIfAborted();
      // Re-language pass keeps its existing successful result if OpenAI is down.
      if (part.done || !token || !(error instanceof SttFailure && error.reserveAllowed)) throw error;
      part.sttReserve = await newReserveState(audio, JSON.stringify([groupId, part.path]), opts.languageHint);
    }
  }
  if (!token) throw new SttFailure("officina_not_configured");
  if (await sttDigest(await audio.arrayBuffer()) !== part.sttReserve!.sha256) {
    throw new SttFailure("officina_source_mismatch");
  }
  const signal = AbortSignal.any([
    ...(opts.signal ? [opts.signal] : []),
    AbortSignal.timeout(OFFICINA_STEP_TIMEOUT_MS),
  ]);
  const port = opts.port ?? new OfficinaStt(token);
  try {
    return await reserveStep(port, part.sttReserve!, audio, filename, signal);
  } catch (error) {
    opts.signal?.throwIfAborted();
    if (error instanceof SttPending || error instanceof SttFailure) throw error;
    // Never persist raw service messages, credentials or transcript echoes in part.error.
    throw new SttFailure("officina_unavailable");
  } finally {
    await port.close?.();
  }
}

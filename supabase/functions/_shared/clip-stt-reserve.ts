// Interactive clips have no meeting process_state. Reuse the remote idempotent job;
// never retry task creation, entry writes or messages inside this helper.
import { type ReservePart, routeMeetingStt } from "./meeting-stt-routing.ts";
import { type OfficinaPort, SttFailure, SttPending, type SttProvenance } from "./stt-reserve.ts";

export type ClipTranscript = { text: string; model: string; fallback: boolean; provenance?: SttProvenance };
export type ClipReserveOptions = {
  lang?: string;
  purpose?: string;
  signal?: AbortSignal;
  reserveToken?: string;
  reservePort?: OfficinaPort;
  pause?: (signal: AbortSignal) => Promise<void>;
};

function pause(signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    signal.throwIfAborted();
    const stop = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", stop);
      resolve();
    }, 2000);
    signal.addEventListener("abort", stop, { once: true });
  });
}

export async function clipWithReserve(
  groupId: string | null | undefined,
  audio: Blob,
  filename: string,
  primary: (signal: AbortSignal) => Promise<ClipTranscript>,
  opts: ClipReserveOptions = {},
): Promise<ClipTranscript> {
  const signal = AbortSignal.any([
    ...(opts.signal ? [opts.signal] : []),
    AbortSignal.timeout(60000),
  ]);
  // Stable over HTTP retry, includes workspace/purpose/audio SHA in remote key.
  const part: ReservePart = { path: `clip:${opts.purpose ?? "voice"}`, done: false };
  let primaryResult: ClipTranscript | undefined;
  for (let step = 0; step < 16; step++) {
    try {
      const result = await routeMeetingStt(part, audio, filename, groupId, async () => {
        primaryResult = await primary(signal);
        return {
          segments: primaryResult.text ? [{ start: 0, end: 0, text: primaryResult.text }] : [],
          viaFallback: true,
          provenance: { provider: "openai", model: primaryResult.model, role: "primary" },
        };
      }, { signal, languageHint: opts.lang, token: opts.reserveToken, port: opts.reservePort });
      if (primaryResult) return primaryResult;
      return {
        text: result.segments.map((s) => s.text).join(" ").trim(),
        model: result.provenance!.model,
        fallback: true,
        provenance: result.provenance,
      };
    } catch (error) {
      if (!(error instanceof SttPending)) throw error;
      await (opts.pause ?? pause)(signal);
    }
  }
  throw new SttFailure("officina_clip_pending");
}

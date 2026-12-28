import type { PerformanceData } from "./performance";

type Transport = <T>(path: string, options?: RequestInit) => Promise<T>;
export type PerformanceRequestOptions = { signal?: AbortSignal; timeoutMs?: number };
export const PERFORMANCE_TIMEOUT_MS = 20_000;

/** Own the entire read (including response body), independently of the shared GET cache.
 * A cancelled/blocked request must not poison Retry or another mounted consumer.
 */
export async function requestPerformance(countries: string[], asOf: string | undefined, options: PerformanceRequestOptions, transport: Transport): Promise<PerformanceData> {
  const params = new URLSearchParams({ countries: [...new Set(countries)].sort().join(",") });
  if (asOf) params.set("as_of", asOf);
  const controller = new AbortController();
  const cancel = () => controller.abort(options.signal?.reason);
  options.signal?.addEventListener("abort", cancel, { once: true });
  if (options.signal?.aborted) cancel();
  let onAbort: () => void = () => {};
  const aborted = new Promise<never>((_resolve, reject) => {
    onAbort = () => reject(controller.signal.reason);
    if (controller.signal.aborted) onAbort();
    else controller.signal.addEventListener("abort", onAbort, { once: true });
  });
  const timer = setTimeout(() => controller.abort(new DOMException("Performance request timed out", "TimeoutError")), options.timeoutMs ?? PERFORMANCE_TIMEOUT_MS);
  try {
    return await Promise.race([
      aborted,
      // no-store bypasses cachedRead: Retry must never rejoin a hung Promise.
      Promise.resolve().then(() => {
        controller.signal.throwIfAborted();
        return transport<PerformanceData>(`/performance?${params}`, { cache: "no-store", signal: controller.signal });
      }),
    ]);
  } finally {
    clearTimeout(timer);
    controller.signal.removeEventListener("abort", onAbort);
    options.signal?.removeEventListener("abort", cancel);
  }
}

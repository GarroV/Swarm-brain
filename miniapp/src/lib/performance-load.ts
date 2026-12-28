import type { PerformanceData } from "./performance";

export type PerformanceLoad = {
  data: PerformanceData; pending: string[]; failed: string[];
};
type ReadCountry = (codes: string[], asOf?: string, signal?: AbortSignal) => Promise<PerformanceData>;

/** Each country is an independent source slice. Publish it immediately, without
 * waiting for other countries' daily/unit/comparison data. Bound backend fan-out.
 */
export function loadPerformanceCountries(codes: string[], selected: string, asOf: string | undefined, read: ReadCountry, publish: (state: PerformanceLoad) => void): () => void {
  const queue = [...new Set(codes)].sort((a, b) => Number(b === selected) - Number(a === selected));
  const controller = new AbortController();
  let state: PerformanceLoad = { data: { as_of: asOf ?? null, countries: [] }, pending: [...queue], failed: [] };
  publish(state);
  const worker = async () => {
    while (queue.length && !controller.signal.aborted) {
      const code = queue.shift()!;
      let result: PerformanceData | null = null;
      try { result = await read([code], asOf, controller.signal); } catch { /* failure belongs to this country only */ }
      if (controller.signal.aborted) return;
      state = {
        data: { ...state.data, countries: [...state.data.countries, ...(result?.countries ?? [])] },
        pending: state.pending.filter((cc) => cc !== code),
        failed: result ? state.failed : [...state.failed, code],
      };
      publish(state);
    }
  };
  for (let i = 0; i < Math.min(3, codes.length); i++) void worker();
  return () => controller.abort();
}

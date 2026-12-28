import { assertEquals, assertRejects } from "@std/assert";
import { requestPerformance } from "./performance-request.ts";

Deno.test("performance pending request terminates and retry starts a fresh read", async () => {
  const calls: RequestInit[] = [];
  const pending = requestPerformance(["RS", "BG", "RS"], undefined, { timeoutMs: 5 }, (_path, options) => {
    calls.push(options ?? {});
    return new Promise(() => {});
  });
  const verdict = await Promise.race([pending.then(() => "success", () => "failed"), new Promise((r) => setTimeout(() => r("still loading"), 30))]);
  assertEquals(verdict, "failed");
  assertEquals(calls[0].signal?.aborted, true);
  let retryPath = "";
  const result = await requestPerformance(["RS", "BG", "RS"], undefined, {}, <T>(path: string, options?: RequestInit) => {
    retryPath = path;
    assertEquals(options?.cache, "no-store");
    return Promise.resolve({ as_of: null, countries: [] } as T);
  });
  assertEquals(retryPath, "/performance?countries=BG%2CRS");
  assertEquals(result.countries, []);
});

Deno.test("performance preserves HTTP failures and abort cancels obsolete months", async () => {
  for (const status of [401, 403, 500, 503]) {
    const failure = Object.assign(new Error(`HTTP ${status}`), { status });
    const caught = await assertRejects(() => requestPerformance(["BG"], undefined, {}, () => Promise.reject(failure)));
    assertEquals(caught, failure);
  }
  const controller = new AbortController();
  let signal: AbortSignal | null | undefined;
  const old = requestPerformance(["BG"], "2026-11-30", { signal: controller.signal }, (_path, options) => {
    signal = options?.signal;
    return new Promise(() => {});
  });
  await Promise.resolve();
  controller.abort();
  await assertRejects(() => old, DOMException);
  assertEquals(signal?.aborted, true);
});

Deno.test("performance historical cutoff and source zero/missing survive the request", async () => {
  const data = { as_of: "2026-11-30", countries: [{ cc: "BG", metrics: { revenue: { current: { value: "0" }, mom: { value: null } } } }] };
  const result = await requestPerformance(["BG"], "2026-11-30", {}, <T>(path: string) => {
    assertEquals(path, "/performance?countries=BG&as_of=2026-11-30");
    return Promise.resolve(data as T);
  });
  assertEquals(result, data);
});

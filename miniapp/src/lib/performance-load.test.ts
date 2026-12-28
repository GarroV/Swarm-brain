import { assertEquals } from "@std/assert";
import type { PerformanceCountry, PerformanceData } from "./performance.ts";
import { loadPerformanceCountries, type PerformanceLoad } from "./performance-load.ts";
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));
const data = (cc: string): PerformanceData => ({ as_of: null, countries: [{ cc } as PerformanceCountry] });

Deno.test("home publishes first real country while other countries are still pending, at most three reads", async () => {
  const resolvers = new Map<string, (value: PerformanceData) => void>();
  const snapshots: PerformanceLoad[] = [];
  const cancel = loadPerformanceCountries(["BG", "HR", "RS", "SI"], "RS", undefined, ([cc]) => new Promise((resolve) => resolvers.set(cc, resolve)), (state) => snapshots.push(state));
  assertEquals([...resolvers.keys()], ["RS", "BG", "HR"]);
  resolvers.get("RS")!(data("RS"));
  await tick();
  assertEquals(snapshots.at(-1)?.data.countries.map((row) => row.cc), ["RS"]);
  assertEquals(snapshots.at(-1)?.pending, ["BG", "HR", "SI"]);
  assertEquals(resolvers.has("SI"), true);
  cancel();
  for (const [cc, resolve] of resolvers) resolve(data(cc));
  await tick();
});

Deno.test("country rejection finishes its skeleton; cancellation prevents obsolete month/race updates", async () => {
  const snapshots: PerformanceLoad[] = [];
  let finish: (value: PerformanceData) => void = () => {};
  const cancel = loadPerformanceCountries(["BG", "RS"], "BG", "2026-11-30", ([cc], asOf) => {
    assertEquals(asOf, "2026-11-30");
    return cc === "BG" ? Promise.reject(new Error("503")) : new Promise((resolve) => { finish = resolve; });
  }, (state) => snapshots.push(state));
  await tick();
  assertEquals(snapshots.at(-1)?.failed, ["BG"]);
  assertEquals(snapshots.at(-1)?.pending, ["RS"]);
  const before = snapshots.length;
  cancel(); finish(data("RS")); await tick();
  assertEquals(snapshots.length, before);
});

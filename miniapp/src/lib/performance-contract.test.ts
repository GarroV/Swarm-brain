import { assertEquals } from "@std/assert";
import fixture from "./performance-contract.fixture.json" with { type: "json" };
import { handlePerformanceRoutes } from "../../../supabase/functions/swarm-api/performance.ts";
import { requestPerformance } from "./performance-request.ts";

// Generated with Decimus src/domain/performance_feed.py country_json (8ff733cc), 2026-12-28,
// using synthetic observations (123/100/80 EUR). This is not production evidence.
Deno.test("real Decimus serializer contract crosses Swarm route and performance transport unchanged", async () => {
  const result = await requestPerformance(["BG"], "2026-11-01", {}, async <T>(path: string, options?: RequestInit) => {
    const response = await handlePerformanceRoutes(new Request(`https://example.test${path}`, options), "/performance", false, "", (route, query) => {
      assertEquals(route, "/api/v1/performance");
      assertEquals(query, { countries: "BG", as_of: "2026-11-01" });
      return Promise.resolve(fixture);
    });
    assertEquals(response?.status, 200);
    return await response!.json() as T;
  });
  assertEquals(result, fixture);
  assertEquals(result.countries[0].periods, {
    current: { from: "2026-11-01", to: "2026-11-01" },
    mom: { from: "2026-10-01", to: "2026-10-01" },
    yoy: { from: "2025-11-01", to: "2025-11-01" },
  });
  assertEquals(result.countries[0].metrics.revenue.current.value, "123");
  assertEquals(result.countries[0].metrics.orders.current.value, null);
});

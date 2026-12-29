import { assertEquals } from "@std/assert";
import { externalFetch, VIA_OPENAI_EMBEDDING } from "./external-fetch.ts";
import type { EmbeddingGate } from "./embedding-transport.ts";
import { healthNotice } from "./key-health.ts";

Deno.test("integrated transport defers closed scope, forwards manual claim, uses one real result", async () => {
  let fetches = 0;
  const claims: boolean[] = [];
  const outcomes: number[] = [];
  const gate: EmbeddingGate = {
    claim: (manual) => {
      claims.push(manual ?? false);
      return Promise.resolve(manual === true);
    },
    note: (status) => {
      outcomes.push(status);
      return Promise.resolve({ since: null, next: new Date(0).toISOString() });
    },
  };
  const vector = Array(1536).fill(0.1);
  const options = {
    ...VIA_OPENAI_EMBEDDING,
    embeddingGateFn: () => Promise.resolve(gate),
    fetchFn: () => {
      fetches++;
      return Promise.resolve(Response.json({ data: [{ embedding: vector }] }));
    },
    recordUsageFn: () => Promise.resolve(),
  };
  const url = "https://api.openai.com/v1/embeddings";
  const deferred = await externalFetch(url, { method: "POST" }, options);
  assertEquals(deferred.status, 503);
  assertEquals(fetches, 0);
  const result = await externalFetch(url, { method: "POST" }, { ...options, embeddingRecheck: true });
  assertEquals((await result.json()).data[0].embedding, vector);
  assertEquals(fetches, 1);
  assertEquals(claims, [false, true]);
  assertEquals(outcomes, [200]);
  assertEquals(result.headers.get("x-swarm-embedding-health"), "managed");
});

Deno.test("owner quota notice includes saved content, original start and next review in every dictionary", () => {
  const connection = { provider: "openai", source: "server", capability: "embeddings" } as const;
  const evidence = {
    reason: "quota",
    proof: "failure",
    indexing: {
      since: "2026-12-29T09:00:05Z",
      next: "2027-01-01T00:00:00Z",
    },
  } as const;
  for (const language of ["en", "ru", "unknown"]) {
    const text = healthNotice(language, connection, evidence, "unsupported");
    assertEquals(text.includes("2026"), true);
    assertEquals(text.includes("2027"), true);
    assertEquals(text.includes("UTC"), true);
    assertEquals(text.includes("{since}"), false);
  }
});

Deno.test("renewed quota is recorded once without retrying the batch request", async () => {
  let calls = 0;
  const outcomes: number[] = [];
  const result = await externalFetch("https://api.openai.com/v1/embeddings", { method: "POST" }, {
    ...VIA_OPENAI_EMBEDDING,
    attempts: 3,
    embeddingGateFn: () =>
      Promise.resolve({
        claim: () => Promise.resolve(true),
        note: (status) => {
          outcomes.push(status);
          return Promise.resolve(undefined);
        },
      }),
    fetchFn: () => {
      calls++;
      return Promise.resolve(Response.json({ error: { code: "project_spend_limit_exceeded" } }, { status: 429 }));
    },
  });
  assertEquals(result.status, 429);
  assertEquals(calls, 1);
  assertEquals(outcomes, [429]);
});

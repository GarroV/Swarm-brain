import { assertEquals } from "@std/assert";
import { embeddingMessages, embeddingNotice, embeddingOutcome, validEmbedding } from "./embedding-incident.ts";
import { drainEmbeddingJobs, type EmbeddingJob, type EmbeddingJobStore } from "./embedding-drain.ts";
import { backfillText } from "./embedding-input.ts";

Deno.test("monthly quota uses UTC calendar review; GET/models-shaped results cannot recover", () => {
  assertEquals(embeddingOutcome(429, "project_spend_limit_exceeded", false, new Date("2026-12-29T09:00:05Z")), {
    reason: "project_spend_limit_exceeded",
    nextCheck: "2027-01-01T00:00:00.000Z",
  });
  assertEquals(validEmbedding({ data: [{ id: "model" }] }), false);
  assertEquals(
    embeddingOutcome(429, "project_spend_limit_exceeded", false, new Date("2026-12-31T23:59:59Z")).nextCheck,
    "2027-01-01T00:00:00.000Z",
  );
  assertEquals(validEmbedding({ data: [{ embedding: Array(1536).fill(0.1) }] }), true);
  assertEquals(validEmbedding({ data: [{ embedding: Array(1536).fill(NaN) }] }), false);
  assertEquals(embeddingOutcome(200, null, false, new Date(0)).reason, "invalid_embedding");
  assertEquals(embeddingOutcome(401, null, false, new Date(0)).reason, "http_401");
  assertEquals(embeddingOutcome(200, null, true, new Date(0)).reason, null);
});

Deno.test("all registered notification dictionaries cover waiting, recovery and changed failure", () => {
  for (const language of Object.keys(embeddingMessages)) {
    for (const reason of [null, "project_spend_limit_exceeded", "http_401"]) {
      const text = embeddingNotice(language, reason, "2026-12-29", "2027-01-01");
      assertEquals(text.includes("{"), false);
      assertEquals(text.length > 40, true);
    }
  }
  assertEquals(embeddingNotice("unknown", null, null, ""), embeddingNotice("en", null, null, ""));
});

const job = (id: string, group_id: string): EmbeddingJob => ({
  id,
  group_id,
  content: "synthetic source",
  summary: null,
  countries: [],
  version: "v1",
  token: "lease1",
});

Deno.test("personal notes index the persisted notes rather than their generic heading", () => {
  assertEquals(
    backfillText({ ...job("n", "a"), summary: "Personal notes", metadata: { kind: "personal_notes" } }),
    "synthetic source",
  );
});

Deno.test("persistent embedding writers are deferred; only queries and leased drain call embeddings", async () => {
  const root = new URL("../", import.meta.url);
  const allowed = new Set([
    "swarm-api/index.ts",
    "swarm-mcp/index.ts",
    "swarm-bot/lib/openai.ts",
    "_shared/embedding-drain.ts",
  ]);
  async function scan(dir: URL, prefix = "") {
    for await (const entry of Deno.readDir(dir)) {
      const path = prefix + entry.name;
      if (entry.isDirectory) await scan(new URL(entry.name + "/", dir), path + "/");
      else if (entry.name.endsWith(".ts") && !entry.name.endsWith(".test.ts")) {
        const source = await Deno.readTextFile(new URL(entry.name, dir));
        if (/externalFetch\([^\n]*["`]https:\/\/api\.openai\.com\/v1\/embeddings/.test(source)) {
          assertEquals(allowed.has(path), true, `unregistered embedding caller ${path}`);
        }
      }
    }
  }
  await scan(root);
  for (const path of ["swarm-bot/lib/storage.ts", "swarm-bot/handlers/meetings.ts", "swarm-bot/handlers/granola.ts"]) {
    assertEquals((await Deno.readTextFile(new URL(path, root))).includes("deferredEmbedding as getEmbedding"), true);
  }
});

Deno.test("drain isolates a blocked tenant, counts only CAS-applied results, never retries API in a loop", async () => {
  const rows = [job("a1", "a"), job("a2", "a"), job("b1", "b"), job("b2", "b")];
  const called: string[] = [];
  let reconciled = false;
  const store: EmbeddingJobStore = {
    reconcile: () => {
      reconciled = true;
      return Promise.resolve();
    },
    claim: (skip) => {
      const index = rows.findIndex((r) => !skip.includes(r.group_id!));
      return Promise.resolve(index < 0 ? null : rows.splice(index, 1)[0]);
    },
    finish: (row, vector) => Promise.resolve(vector !== null && row.id !== "b2"),
  };
  const result = await drainEmbeddingJobs({
    store,
    now: () => 0,
    embed: (row) => {
      called.push(row.id);
      return Promise.resolve({ vector: row.group_id === "a" ? null : [1] });
    },
  });
  assertEquals(reconciled, true);
  assertEquals(called, ["a1", "b1", "b2"]);
  assertEquals(result, { filled: 1, failed: 1 });
  assertEquals(rows.map((r) => r.id), ["a2"]);
});

Deno.test("drain has hard count and wall-clock budgets", async () => {
  let calls = 0;
  const store: EmbeddingJobStore = {
    reconcile: () => Promise.resolve(),
    claim: () => Promise.resolve(job("id", "a")),
    finish: () => Promise.resolve(true),
  };
  const effects = {
    store,
    now: () => 0,
    embed: () => {
      calls++;
      return Promise.resolve({ vector: [1] });
    },
  };
  assertEquals((await drainEmbeddingJobs(effects)).filled, 20);
  assertEquals(calls, 20);
  let clock = 0;
  calls = 0;
  await drainEmbeddingJobs({
    ...effects,
    now: () => clock,
    embed: () => {
      calls++;
      clock += 46_000;
      return Promise.resolve({ vector: [1] });
    },
  });
  assertEquals(calls, 1);
});

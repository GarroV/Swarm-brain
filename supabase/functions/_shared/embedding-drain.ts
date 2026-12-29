import type { SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2";
import { type BackfillEntry, backfillText } from "./embedding-input.ts";
import { openAIKeyHandle } from "./workspace-keys.ts";
import { externalFetch, VIA_OPENAI_EMBEDDING } from "./external-fetch.ts";
import { usageOf } from "./workspace-keys.ts";
import { embeddingOutcome, validEmbedding } from "./embedding-incident.ts";

export type EmbeddingJob = BackfillEntry & { version: string; token: string };
export interface EmbeddingJobStore {
  reconcile(): Promise<void>;
  claim(skipGroups: string[]): Promise<EmbeddingJob | null>;
  finish(job: EmbeddingJob, vector: number[] | null, retryAt?: string): Promise<boolean>;
}
export interface DrainEffects {
  store: EmbeddingJobStore;
  embed(job: EmbeddingJob, text: string): Promise<{ vector: number[] | null; retryAt?: string }>;
  now(): number;
}
/** Sequential, <=20 requests; stop starting work after 45s. Last request has a 30s timeout. */
export async function drainEmbeddingJobs(effects: DrainEffects): Promise<{ filled: number; failed: number }> {
  const deadline = effects.now() + 45_000;
  await effects.store.reconcile();
  let filled = 0, failed = 0;
  const blocked = new Set<string>();
  for (let n = 0; n < 20 && effects.now() < deadline; n++) {
    const job = await effects.store.claim([...blocked]);
    if (!job) break;
    try {
      const text = backfillText(job);
      const result = text
        ? await effects.embed(job, text)
        : { vector: null, retryAt: new Date(effects.now() + 86400_000).toISOString() };
      if (await effects.store.finish(job, result.vector, result.retryAt)) filled++;
      if (!result.vector) {
        failed++;
        blocked.add(job.group_id ?? "");
      } // never walk the entire tail during an outage
    } catch {
      await effects.store.finish(job, null);
      failed++;
      blocked.add(job.group_id ?? "");
    }
  }
  return { filled, failed };
}
export function makeEmbeddingJobStore(db: SupabaseClient): EmbeddingJobStore {
  const rpc = async (name: string, args?: Record<string, unknown>) => {
    const { data, error } = await db.rpc(name, args);
    if (error) throw new Error("embedding backlog unavailable");
    return data;
  };
  return {
    reconcile: async () => {
      await rpc("reconcile_embedding_jobs");
    },
    claim: async (skipGroups) => await rpc("claim_embedding_job", { p_skip_groups: skipGroups }) as EmbeddingJob | null,
    finish: async (job, vector, retryAt) =>
      await rpc("finish_embedding_job", {
        p_id: job.id,
        p_version: job.version,
        p_token: job.token,
        p_vector: vector ? JSON.stringify(vector) : null,
        p_retry_at: retryAt ? new Date(Math.min(Date.parse(retryAt), Date.now() + 15 * 60_000)).toISOString() : null,
      }) === true,
  };
}
export function runEmbeddingDrain(db: SupabaseClient, manual = false) {
  return drainEmbeddingJobs({
    store: makeEmbeddingJobStore(db),
    now: Date.now,
    async embed(job, text) {
      const key = await openAIKeyHandle(db, job.group_id);
      const response = await externalFetch("https://api.openai.com/v1/embeddings", {
        method: "POST",
        headers: { Authorization: `Bearer ${key.key}`, "Content-Type": "application/json" },
        body: JSON.stringify({ model: "text-embedding-3-small", input: text }),
      }, { ...VIA_OPENAI_EMBEDDING, usage: usageOf(key, "backlog:embedding"), embeddingRecheck: manual });
      const data = await response.json();
      const outcome = embeddingOutcome(response.status, data.error?.code ?? null, validEmbedding(data), new Date());
      return {
        vector: response.ok && validEmbedding(data) ? data.data[0].embedding as number[] : null,
        retryAt: outcome.nextCheck,
      };
    },
  });
}

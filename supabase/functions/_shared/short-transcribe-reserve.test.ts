import { assertEquals, assertRejects } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { transcribeBotClip, transcribeShortClip } from "./short-transcribe.ts";
import { type OfficinaPort, SttFailure } from "./stt-reserve.ts";
import type { ModelAuth, openaiFetch } from "./meeting-processor.ts";

const auth = { supabase: {}, groupId: "test-workspace" } as ModelAuth;
const audio = new Blob(["generated fixture bytes; no human recording"]);
const fileId = "11111111-1111-4111-8111-111111111111";
const jobId = "22222222-2222-4222-8222-222222222222";
const pause = () => Promise.resolve();

for (const transcribe of [transcribeShortClip, transcribeBotClip]) {
  const name = transcribe.name;
  Deno.test(`${name}: primary success leaves reserve untouched`, async () => {
    const fetcher: typeof openaiFetch = () => Promise.resolve(Response.json({ text: "Primary voice text" }));
    const port: OfficinaPort = {
      upload: () => {
        throw new Error("reserve called");
      },
      call: () => {
        throw new Error("reserve called");
      },
    };
    const result = await transcribe(auth, audio, "voice.ogg", { fetcher, reserveToken: "test", reservePort: port });
    assertEquals(result.text, "Primary voice text");
    assertEquals(result.fallback, false);
  });

  Deno.test(`${name}: spend limit → same shared Officina job → one transcript`, async () => {
    let primaryCalls = 0;
    const fetcher: typeof openaiFetch = () => {
      primaryCalls++;
      return Promise.resolve(Response.json({ error: { code: "project_spend_limit_exceeded" } }, { status: 400 }));
    };
    const calls: string[] = [];
    const port: OfficinaPort = {
      upload: () => {
        calls.push("upload");
        return Promise.resolve(fileId);
      },
      call: (method) => {
        calls.push(method);
        return Promise.resolve(
          method === "submit_job"
            ? { job_id: jobId, state: "queued" }
            : method === "get_job"
            ? { job_id: jobId, state: "succeeded" }
            : { text: "Reserve voice text", truncated: false },
        );
      },
    };
    const result = await transcribe(auth, audio, "voice.ogg", {
      fetcher,
      reserveToken: "test",
      reservePort: port,
      pause,
    });
    assertEquals(primaryCalls, 1);
    assertEquals(calls, ["upload", "submit_job", "get_job", "read_transcript"]);
    assertEquals(result.text, "Reserve voice text");
    assertEquals(result.provenance?.provider, "officina");
    assertEquals(result.provenance?.jobId, jobId);
  });

  Deno.test(`${name}: disabled or failed reserve returns failure without replaying primary`, async () => {
    let primaryCalls = 0;
    const fetcher: typeof openaiFetch = () => {
      primaryCalls++;
      return Promise.resolve(Response.json({}, { status: 503 }));
    };
    let uploads = 0;
    const port: OfficinaPort = {
      upload: () => {
        uploads++;
        throw new SttFailure("officina_http_403");
      },
      call: () => {
        throw new Error("unexpected submit");
      },
    };
    await assertRejects(
      () => transcribe(auth, audio, "a", { fetcher, reserveToken: "", reservePort: port }),
      SttFailure,
    );
    assertEquals(uploads, 0);
    await assertRejects(
      () =>
        transcribe(auth, audio, "a", {
          fetcher,
          reserveToken: "test",
          reservePort: port,
          pause,
        }),
      SttFailure,
      "officina_http_403",
    );
    assertEquals(primaryCalls, 2);
    assertEquals(uploads, 1);
  });
}

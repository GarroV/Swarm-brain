import { assertEquals, assertRejects } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { type ReservePart, routeMeetingStt } from "./meeting-stt-routing.ts";
import { newReserveState, type OfficinaPort, sttAvailabilityFailure, SttFailure, SttPending } from "./stt-reserve.ts";
import { OfficinaStt } from "./officina-stt.ts";

const file = "11111111-1111-4111-8111-111111111111";
const job = "22222222-2222-4222-8222-222222222222";
const audio = new Blob(["synthetic fixture, no human audio"]);
const primaryResult = { segments: [{ start: 1, end: 2, text: "Primary" }], viaFallback: false };
const quota = () => Promise.reject(new SttFailure("openai_stt_http_429", true));

function fixture() {
  const calls: string[] = [];
  let text = "Synthetic transcript";
  const port: OfficinaPort = {
    upload: () => {
      calls.push("upload");
      return Promise.resolve(file);
    },
    call: (name, args) => {
      calls.push(name);
      if (name === "submit_job") {
        assertEquals(args.operation, "transcribe");
        assertEquals(args.options, { language: "auto" });
        return Promise.resolve({ job_id: job, state: "queued" });
      }
      if (name === "get_job") return Promise.resolve({ job_id: job, state: "succeeded" });
      return Promise.resolve({ text, truncated: false });
    },
  };
  return { calls, port, setText: (value: string) => text = value };
}
const part = (): ReservePart => ({ path: "generation/track-1.m4a", done: false });

Deno.test("meeting STT: OpenAI succeeds; configured reserve receives no call", async () => {
  const f = fixture();
  const result = await routeMeetingStt(part(), audio, "a.m4a", "g", () => Promise.resolve(primaryResult), {
    token: "synthetic",
    port: f.port,
  });
  assertEquals(result.provenance, { provider: "openai", model: "whisper-1", role: "primary" });
  assertEquals(f.calls, []);
});

Deno.test("quota → durable submit → restart → result; never replay primary or submit", async () => {
  const f = fixture();
  const p = part();
  await assertRejects(() =>
    routeMeetingStt(p, audio, "a.m4a", "g", quota, {
      token: "synthetic",
      port: f.port,
    }), SttPending);
  const resumed: ReservePart = JSON.parse(JSON.stringify(p));
  const result = await routeMeetingStt(resumed, audio, "a.m4a", "g", () => {
    throw new Error("primary replayed");
  }, { token: "synthetic", port: f.port });
  assertEquals(result.segments, [{ start: 0, end: 0, text: "Synthetic transcript" }]);
  assertEquals(result.viaFallback, true);
  assertEquals(result.provenance?.provider, "officina");
  assertEquals(result.provenance?.jobId, job);
  assertEquals(f.calls, ["upload", "submit_job", "get_job", "read_transcript"]);
  // A crash before local checkpoint recovers the identical server idempotency key.
  const again = await newReserveState(audio, JSON.stringify(["g", p.path]));
  assertEquals(again.key, resumed.sttReserve!.key);
});

Deno.test("invalid/auth/safety and disabled reserve do not switch provider", async () => {
  for (const status of [400, 401, 403, 404, 422]) {
    assertEquals(sttAvailabilityFailure(status), false);
  }
  assertEquals(sttAvailabilityFailure(400, "project_spend_limit_exceeded"), true);
  assertEquals(sttAvailabilityFailure(401, "insufficient_quota"), false);
  const f = fixture();
  await assertRejects(() => routeMeetingStt(part(), audio, "a", "g", quota, { token: "", port: f.port }), SttFailure);
  await assertRejects(() =>
    routeMeetingStt(part(), audio, "a", "g", () => {
      throw new SttFailure("openai_stt_http_400");
    }, { token: "synthetic", port: f.port }), SttFailure);
  assertEquals(f.calls, []);
});

Deno.test("cancelled lease does not submit or return a result", async () => {
  const f = fixture();
  await assertRejects(
    () =>
      routeMeetingStt(part(), audio, "a", "g", quota, {
        token: "synthetic",
        port: f.port,
        signal: AbortSignal.abort(new Error("lease lost")),
      }),
    Error,
    "lease lost",
  );
  assertEquals(f.calls, []);
});

Deno.test("Officina unavailable: sanitized failure, checkpoint retained for retry", async () => {
  const p = part();
  const f = fixture();
  f.port.call = () => {
    throw new Error("private provider payload");
  };
  await assertRejects(
    () =>
      routeMeetingStt(p, audio, "a", "g", quota, {
        token: "synthetic",
        port: f.port,
      }),
    SttFailure,
    "officina_unavailable",
  );
  assertEquals(p.done, false);
  assertEquals(p.sttReserve?.fileId, file);
});

Deno.test("restart with replaced source refuses the old job result", async () => {
  const p = part();
  p.sttReserve = await newReserveState(audio, "part");
  p.sttReserve.jobId = job;
  p.sttReserve.fileId = file;
  const f = fixture();
  await assertRejects(
    () =>
      routeMeetingStt(p, new Blob(["changed source"]), "a", "g", quota, {
        token: "synthetic",
        port: f.port,
      }),
    SttFailure,
    "officina_source_mismatch",
  );
  assertEquals(f.calls, []);
});

Deno.test("Officina upload uses documented resumable wire; verifies SHA and offsets", async () => {
  const state = await newReserveState(audio, "part");
  const calls: Array<[string, string]> = [];
  const fetcher: typeof fetch = (input, init) => {
    const url = String(input);
    calls.push([new URL(url).pathname, init?.method ?? "GET"]);
    assertEquals(init?.redirect, "error");
    const value = url.endsWith("/complete") ? { file_id: file, bytes: audio.size, sha256: state.sha256 } : {
      upload_id: job,
      offset: init?.method === "PATCH" ? audio.size : 0,
      chunk_bytes: 100000,
      bytes: audio.size,
      sha256: state.sha256,
    };
    return Promise.resolve(Response.json(value));
  };
  assertEquals(
    await new OfficinaStt("synthetic", fetcher).upload(audio, "a.m4a", state, new AbortController().signal),
    file,
  );
  assertEquals(calls, [["/v1/uploads", "POST"], [`/v1/uploads/${job}`, "PATCH"], [
    `/v1/uploads/${job}/complete`,
    "POST",
  ]]);
  const bad: typeof fetch = () =>
    Promise.resolve(Response.json({ upload_id: job, bytes: audio.size, sha256: "wrong" }));
  await assertRejects(
    () => new OfficinaStt("synthetic", bad).upload(audio, "a", state, new AbortController().signal),
    SttFailure,
  );
});

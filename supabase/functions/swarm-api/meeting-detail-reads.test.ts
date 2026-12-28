import { assertEquals, assertRejects } from "@std/assert";
import { readMeetingDetail } from "./meeting-detail-reads.ts";

Deno.test("detail starts independent reads together and preserves the complete authorized snapshot", async () => {
  const started: string[] = [];
  const gate = Promise.withResolvers<void>();
  const read = async <T>(name: string, value: T): Promise<T> => {
    started.push(name);
    await gate.promise;
    return value;
  };
  const origin = {
    id: "synthetic",
    transcript: { segments: [{ text: "original text" }] },
    draft_notes_md: "summary",
    transcript_origin_verified: true,
  };
  const result = readMeetingDetail({
    recorderNames: () => read("names", ["Recorder"]),
    duplicate: () => read("duplicate", { id: "existing", title: "Existing", source: "test" }),
    oneOnOne: () => read("pair", { partner_id: 2, partner_name: "Partner" }),
    origin: () => read("origin", origin),
    recordingNow: false,
  });
  try {
    assertEquals(new Set(started), new Set(["names", "duplicate", "pair", "origin"]));
  } finally {
    gate.resolve();
    await result;
  }
  assertEquals(await result, {
    ...origin,
    recorder_names: ["Recorder"],
    in_base_duplicate: { id: "existing", title: "Existing", source: "test" },
    one_on_one: { partner_id: 2, partner_name: "Partner" },
    recording_now: false,
  });
});

Deno.test("detail fails closed when recording origin verification fails", async () => {
  await assertRejects(
    () =>
      readMeetingDetail({
        recorderNames: () => Promise.resolve([]),
        duplicate: () => Promise.resolve(null),
        oneOnOne: () => Promise.resolve(null),
        origin: () => Promise.reject(new Error("Recording origin verification unavailable")),
        recordingNow: false,
      }),
    Error,
    "Recording origin verification unavailable",
  );
});

import { assert, assertEquals } from "@std/assert";
import { fakePurgeDb } from "./purge-fake.ts";
import { buildPurgePlan, purgeMeeting } from "./purge.ts";

const ENTRY = "00000000-0000-4000-8000-0000000000e1";
const MEETING = "00000000-0000-4000-8000-0000000000a1";
const MEETING2 = "00000000-0000-4000-8000-0000000000a2";
const OTHER_MEETING = "00000000-0000-4000-8000-0000000000b1";
const OTHER_ENTRY = "00000000-0000-4000-8000-0000000000f1";

function seeded() {
  return fakePurgeDb({
    tables: {
      entries: [
        { id: ENTRY, metadata: { meeting_id: MEETING }, archived_at: null },
        { id: OTHER_ENTRY, metadata: {}, archived_at: null },
      ],
      meetings: [
        { id: MEETING, entry_id: ENTRY },
        { id: MEETING2, entry_id: ENTRY },
        { id: OTHER_MEETING, entry_id: OTHER_ENTRY },
      ],
      tasks: [
        { id: "t1", meeting_id: ENTRY },
        { id: "t2", meeting_id: MEETING },
        { id: "t3", meeting_id: OTHER_ENTRY },
      ],
      model_usage: [
        { id: "u1", meeting_id: MEETING, entry_id: ENTRY, cost: 5 },
        { id: "u2", meeting_id: OTHER_MEETING, entry_id: OTHER_ENTRY, cost: 7 },
      ],
      meeting_audio_backups: [
        { id: "b1", meeting_id: MEETING, parts: [{ path: "backup/x/mic.m4a" }, { path: "elsewhere/skip.m4a" }] },
        { id: "b2", meeting_id: OTHER_MEETING, parts: [{ path: "backup/y/mic.m4a" }] },
      ],
      stalled_meeting_alerts: [{ meeting_id: MEETING }, { meeting_id: OTHER_MEETING }],
      meeting_join_outcomes: [{ id: "j1", meeting_id: MEETING2 }, { id: "j2", meeting_id: OTHER_MEETING }],
      meeting_invites: [{ id: "i1", meeting_id: MEETING }, { id: "i2", meeting_id: OTHER_MEETING }],
      manual_meeting_pair_decisions: [
        {
          id: "p1",
          source_meeting_id: MEETING,
          target_meeting_id: null,
          target_entry_id: null,
          canonical_meeting_id: null,
        },
        {
          id: "p2",
          source_meeting_id: OTHER_MEETING,
          target_meeting_id: MEETING2,
          target_entry_id: null,
          canonical_meeting_id: null,
        },
        {
          id: "p3",
          source_meeting_id: OTHER_MEETING,
          target_meeting_id: null,
          target_entry_id: ENTRY,
          canonical_meeting_id: null,
        },
        {
          id: "p4",
          source_meeting_id: OTHER_MEETING,
          target_meeting_id: null,
          target_entry_id: null,
          canonical_meeting_id: MEETING,
        },
        {
          id: "p5",
          source_meeting_id: OTHER_MEETING,
          target_meeting_id: null,
          target_entry_id: OTHER_ENTRY,
          canonical_meeting_id: null,
        },
      ],
      storage_files: [
        { id: "s1", entry_id: ENTRY, bucket: "swarm-files", path: "uuid_report.pdf" },
        { id: "s2", entry_id: OTHER_ENTRY, bucket: "swarm-files", path: "uuid_other.pdf" },
      ],
    },
    files: {
      "meeting-audio": [
        `${MEETING}/sess-1/mic-mic_0.m4a`,
        `${MEETING}/sess-1/sys-sys_0.m4a`,
        `${MEETING}/queued/person_1.json`,
        `${MEETING}/web/000-0.webm`,
        `${MEETING2}/sess-2/mic-mic_0.m4a`,
        `${OTHER_MEETING}/sess-9/mic-mic_0.m4a`,
        "backup/x/mic.m4a",
        "backup/y/mic.m4a",
      ],
      "swarm-files": ["uuid_report.pdf", "uuid_other.pdf"],
    },
  });
}

Deno.test("buildPurgePlan: collects audio, backup and registry paths and task keys without duplicates", () => {
  const plan = buildPurgePlan({
    entry: { id: ENTRY, metadata: { meeting_id: MEETING } },
    meetingIds: [MEETING, MEETING2],
    audioPaths: [`${MEETING}/a.m4a`, `${MEETING}/a.m4a`],
    backups: [{ parts: [{ path: "backup/x.m4a" }, { path: "other/skip.m4a" }] }],
    storageFiles: [{ bucket: "swarm-files", path: "f.pdf" }, { bucket: "meeting-audio", path: `${MEETING}/a.m4a` }],
  });
  assertEquals(plan.files, [
    { bucket: "meeting-audio", paths: [`${MEETING}/a.m4a`, "backup/x.m4a"] },
    { bucket: "swarm-files", paths: ["f.pdf"] },
  ]);
  assertEquals(plan.taskKeys.sort(), [ENTRY, MEETING, MEETING2].sort());
  assertEquals(plan.entryId, ENTRY);
});

Deno.test("purgeMeeting by entry: erases files, tasks and rows of this meeting only", async () => {
  const db = seeded();
  const res = await purgeMeeting(db.client, { kind: "entry", id: ENTRY });
  assertEquals(res.ok, true);
  assertEquals([...db.buckets["meeting-audio"]].sort(), [`${OTHER_MEETING}/sess-9/mic-mic_0.m4a`, "backup/y/mic.m4a"]);
  assertEquals([...db.buckets["swarm-files"]], ["uuid_other.pdf"]);
  assertEquals(db.tables.entries.map((r) => r.id), [OTHER_ENTRY]);
  assertEquals(db.tables.meetings.map((r) => r.id), [OTHER_MEETING]);
  assertEquals(db.tables.tasks.map((r) => r.id), ["t3"]);
  assertEquals(db.tables.meeting_audio_backups.map((r) => r.id), ["b2"]);
  assertEquals(db.tables.stalled_meeting_alerts.length, 1);
  assertEquals(db.tables.meeting_join_outcomes.map((r) => r.id), ["j2"]);
  assertEquals(db.tables.meeting_invites.map((r) => r.id), ["i2"]);
  assertEquals(db.tables.manual_meeting_pair_decisions.map((r) => r.id), ["p5"]);
});

Deno.test("purgeMeeting: model_usage is detached, not deleted", async () => {
  const db = seeded();
  await purgeMeeting(db.client, { kind: "entry", id: ENTRY });
  const u1 = db.tables.model_usage.find((r) => r.id === "u1")!;
  assertEquals(u1.meeting_id, null);
  assertEquals(u1.entry_id, null);
  assertEquals(u1.cost, 5);
  const u2 = db.tables.model_usage.find((r) => r.id === "u2")!;
  assertEquals(u2.meeting_id, OTHER_MEETING);
  assertEquals(u2.entry_id, OTHER_ENTRY);
});

Deno.test("purgeMeeting: files go before any database write", async () => {
  const db = seeded();
  await purgeMeeting(db.client, { kind: "entry", id: ENTRY });
  const firstDb = db.log.findIndex((l) => !l.startsWith("storage."));
  const lastStorage = db.log.map((l) => l.startsWith("storage.")).lastIndexOf(true);
  assert(lastStorage < firstDb, db.log.join(", "));
});

Deno.test("purgeMeeting: Storage failure stops before the database and reports it", async () => {
  const db = seeded();
  db.failStorageRemove = true;
  const res = await purgeMeeting(db.client, { kind: "entry", id: ENTRY });
  assertEquals(res.ok, false);
  if (!res.ok && res.reason !== "not_found") assertEquals(res.reason, "storage");
  assertEquals(db.log.filter((l) => !l.startsWith("storage.")), []);
  assertEquals(db.tables.entries.length, 2);
  assertEquals(db.tables.meetings.length, 3);
});

Deno.test("purgeMeeting: a database error is returned with its step, not swallowed", async () => {
  const db = seeded();
  db.failTable["manual_meeting_pair_decisions"] = "permission denied";
  const res = await purgeMeeting(db.client, { kind: "entry", id: ENTRY });
  assertEquals(res.ok, false);
  if (!res.ok && res.reason === "db") {
    assertEquals(res.step, "manual_meeting_pair_decisions");
    assert(res.message.includes("permission denied"));
  } else {
    throw new Error(`ожидали db-ошибку: ${JSON.stringify(res)}`);
  }
  assertEquals(db.tables.entries.length, 2); // записи не сказано «стёрта»
  assertEquals(db.tables.meetings.length, 3);
});

Deno.test("purgeMeeting: walks nested folders and pages through long listings", async () => {
  const many = Array.from({ length: 250 }, (_, i) => `${MEETING}/sess/seg-${String(i).padStart(3, "0")}.m4a`);
  const db = fakePurgeDb({
    tables: { meetings: [{ id: MEETING, entry_id: null }] },
    files: { "meeting-audio": [...many, `${MEETING}/queued/person_1.json`] },
  });
  const res = await purgeMeeting(db.client, { kind: "meeting", id: MEETING });
  assertEquals(res.ok, true);
  assertEquals(db.buckets["meeting-audio"].size, 0);
  assertEquals(db.tables.meetings.length, 0);
});

Deno.test("purgeMeeting by meeting id: a published source takes its entry and sibling rows along", async () => {
  const db = seeded();
  const res = await purgeMeeting(db.client, { kind: "meeting", id: MEETING2 });
  assertEquals(res.ok, true);
  assertEquals(db.tables.entries.map((r) => r.id), [OTHER_ENTRY]);
  assertEquals(db.tables.meetings.map((r) => r.id), [OTHER_MEETING]);
});

Deno.test("purgeMeeting: an archived entry can be erased too", async () => {
  const db = seeded();
  db.tables.entries[0].archived_at = "2026-12-01T00:00:00Z";
  const res = await purgeMeeting(db.client, { kind: "entry", id: ENTRY });
  assertEquals(res.ok, true);
  assertEquals(db.tables.entries.map((r) => r.id), [OTHER_ENTRY]);
});

Deno.test("purgeMeeting: unknown id is not_found and nothing is touched", async () => {
  const db = seeded();
  const res = await purgeMeeting(db.client, { kind: "entry", id: "00000000-0000-4000-8000-0000000000ff" });
  assertEquals(res, { ok: false, reason: "not_found" });
  const res2 = await purgeMeeting(db.client, { kind: "meeting", id: "00000000-0000-4000-8000-0000000000fe" });
  assertEquals(res2, { ok: false, reason: "not_found" });
  assertEquals(db.log, []);
});

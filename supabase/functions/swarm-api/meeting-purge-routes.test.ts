import { assertEquals } from "@std/assert";
import { fakePurgeDb } from "../_shared/meetings/purge-fake.ts";
import { handleMeetingPurgeRoutes } from "./meeting-purge-routes.ts";

const ENTRY = "00000000-0000-4000-8000-0000000000e1";
const MEETING = "00000000-0000-4000-8000-0000000000a1";
const DRAFT = "00000000-0000-4000-8000-0000000000a9";
const ORIGIN = "https://synthetic-ui.invalid";

function fixture() {
  return fakePurgeDb({
    tables: {
      entries: [{ id: ENTRY, metadata: {}, archived_at: null }],
      meetings: [{ id: MEETING, entry_id: ENTRY }, { id: DRAFT, entry_id: null }],
      tasks: [{ id: "t1", meeting_id: ENTRY }],
    },
    files: { "meeting-audio": [`${MEETING}/s/mic.m4a`, `${DRAFT}/s/mic.m4a`] },
  });
}

const call = (db: ReturnType<typeof fixture>, path: string, isMaster: boolean, method = "DELETE") =>
  handleMeetingPurgeRoutes(
    new Request(`https://x.invalid/functions/v1/swarm-api${path}`, { method }),
    path,
    db.client,
    { isMaster },
    ORIGIN,
  );

Deno.test("purge route: a non-superadmin gets 403 and nothing is deleted", async () => {
  for (const path of [`/meetings/${ENTRY}/purge`, `/agent-meetings/${DRAFT}/purge`]) {
    const db = fixture();
    const res = await call(db, path, false);
    assertEquals(res?.status, 403);
    assertEquals(db.log, []);
    assertEquals(db.tables.entries.length, 1);
    assertEquals(db.tables.meetings.length, 2);
    assertEquals(db.buckets["meeting-audio"].size, 2);
  }
});

Deno.test("purge route: superadmin erases a published meeting by entry id (204)", async () => {
  const db = fixture();
  const res = await call(db, `/meetings/${ENTRY}/purge`, true);
  assertEquals(res?.status, 204);
  assertEquals(db.tables.entries.length, 0);
  assertEquals(db.tables.tasks.length, 0);
  assertEquals([...db.buckets["meeting-audio"]], [`${DRAFT}/s/mic.m4a`]);
});

Deno.test("purge route: superadmin erases a draft by meeting id (204)", async () => {
  const db = fixture();
  const res = await call(db, `/agent-meetings/${DRAFT}/purge`, true);
  assertEquals(res?.status, 204);
  assertEquals(db.tables.meetings.map((r) => r.id), [MEETING]);
});

Deno.test("purge route: unknown or malformed id is 404", async () => {
  const db = fixture();
  assertEquals((await call(db, "/meetings/00000000-0000-4000-8000-0000000000ff/purge", true))?.status, 404);
  assertEquals((await call(db, "/meetings/not-a-uuid/purge", true))?.status, 404);
  assertEquals(db.log, []);
});

Deno.test("purge route: Storage failure is a 500 with the generic text, rows stay", async () => {
  const db = fixture();
  db.failStorageRemove = true;
  const res = await call(db, `/meetings/${ENTRY}/purge`, true);
  assertEquals(res?.status, 500);
  assertEquals(db.tables.entries.length, 1);
});

Deno.test("purge route: other paths and methods are not handled / rejected", async () => {
  const db = fixture();
  assertEquals(await call(db, `/meetings/${ENTRY}`, true), null);
  assertEquals(await call(db, `/meetings/${ENTRY}/ask`, true, "POST"), null);
  assertEquals((await call(db, `/meetings/${ENTRY}/purge`, true, "POST"))?.status, 405);
  assertEquals(db.tables.entries.length, 1);
});

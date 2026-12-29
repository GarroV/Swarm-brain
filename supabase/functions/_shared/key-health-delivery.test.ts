import { assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import type { SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2";
import { deliverConnectionNotice, drainConnectionNotices } from "./key-health-delivery.ts";

function fixture(rows: Array<{ created: number; ready: boolean }>, sendMs = 0, fail = false) {
  let clock = 0;
  const notices = rows.map((r, i) => ({ ...r, id: i + 1, claimed: false, terminal: false }));
  const attempts: Array<{ id: number; at: number }> = [];
  const patches: Array<Record<string, unknown>> = [];
  const db = {
    rpc(name: string) {
      assertEquals(name, "claim_connection_notice");
      const row = notices.find((r) => !r.claimed && !r.terminal && (r.ready || r.created + 180_000 <= clock));
      if (row) row.claimed = true;
      return Promise.resolve({ data: row ? { id: row.id, payload: { id: row.id } } : null, error: null });
    },
    from(table: string) {
      assertEquals(table, "telegram_outbox");
      return {
        update(patch: Record<string, unknown>) {
          return {
            eq(_column: string, id: number) {
              notices[id - 1].terminal = true;
              patches.push(patch);
              return Promise.resolve({ error: null });
            },
          };
        },
      };
    },
  } as unknown as SupabaseClient;
  const send = (_method: string, payload: Record<string, unknown>) => {
    attempts.push({ id: Number(payload.id), at: clock });
    clock += sendMs;
    return fail ? Promise.reject(new Error("ambiguous transport result")) : Promise.resolve();
  };
  return { db, send, now: () => clock, set: (time: number) => clock = time, attempts, patches };
}

Deno.test("ready event can send inline and minute tick recovers a missed inline opportunity", async () => {
  const inline = fixture([{ created: 1, ready: true }], 10_000);
  inline.set(1);
  await deliverConnectionNotice(inline.db, inline.send, inline.now);
  assertEquals(inline.attempts, [{ id: 1, at: 1 }]);

  const queued = fixture([{ created: 1, ready: true }], 10_000);
  queued.set(60_000); // nearest minute tick after an event just past the previous tick
  assertEquals(await drainConnectionNotices(queued.db, queued.send, queued.now), 1);
  assertEquals(queued.attempts, [{ id: 1, at: 60_000 }]);
  assertEquals(queued.patches[0].sent_at, new Date(70_000).toISOString());
  queued.set(120_000);
  assertEquals(await drainConnectionNotices(queued.db, queued.send, queued.now), 0);
});

Deno.test("crashed reserve waits at most180s for eligibility, then nearest minute tick without hourly probe", async () => {
  const f = fixture([{ created: 1_000, ready: false }], 10_000);
  for (const time of [60_000, 120_000, 180_000]) {
    f.set(time);
    assertEquals(await drainConnectionNotices(f.db, f.send, f.now), 0);
  }
  f.set(240_000);
  assertEquals(await drainConnectionNotices(f.db, f.send, f.now), 1);
  assertEquals(f.attempts, [{ id: 1, at: 240_000 }]);
  assertEquals(f.patches[0].sent_at, new Date(250_000).toISOString());
});

Deno.test("minute lane enforces both batch and time budgets", async () => {
  const fast = fixture(Array.from({ length: 6 }, () => ({ created: 0, ready: true })));
  assertEquals(await drainConnectionNotices(fast.db, fast.send, fast.now), 4);
  const slow = fixture(Array.from({ length: 6 }, () => ({ created: 0, ready: true })), 10_000);
  assertEquals(await drainConnectionNotices(slow.db, slow.send, slow.now), 2);
  assertEquals(slow.attempts.map((a) => a.at), [0, 10_000]);
});

Deno.test("inline and minute workers share atomic claim; ambiguous send is never blindly retried", async () => {
  const f = fixture([{ created: 0, ready: true }], 10_000, true);
  await Promise.all([deliverConnectionNotice(f.db, f.send, f.now), drainConnectionNotices(f.db, f.send, f.now)]);
  f.set(60_000);
  await drainConnectionNotices(f.db, f.send, f.now);
  assertEquals(f.attempts.length, 1);
  assertEquals(f.patches[0].last_error, "delivery outcome unknown");
  assertEquals(f.patches[0].archived_at, new Date(10_000).toISOString());
});

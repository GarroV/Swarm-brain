import { assert, assertEquals } from "@std/assert";
import { Client } from "postgres";

// New migration is applied inside a rollback-only transaction on the shared remote stand.
// CI already has the migration. No production data or persistent stand changes are made.
Deno.test("Mini App approval: owner/session binding, expiry, atomic consumption, limits and grants", async () => {
  const db = new Client(Deno.env.get("SUPABASE_DB_URL") ?? "postgresql://postgres:postgres@127.0.0.1:54322/postgres");
  await db.connect();
  const anna = 800000971, boris = 800000972, hash = "a".repeat(64), otherHash = "b".repeat(64);
  try {
    await db.queryArray("begin");
    const exists = await db.queryObject<{ name: string | null }>(
      "select to_regclass('public.miniapp_approvals')::text as name",
    );
    if (!exists.rows[0].name) {
      await db.queryArray(
        await Deno.readTextFile(new URL("../../migrations/20261210130000_miniapp_approvals.sql", import.meta.url)),
      );
    }
    await db.queryArray(`insert into public.allowed_users(telegram_id,added_by) values (${anna},1),(${boris},1)`);
    const start = async (h: string) =>
      (await db.queryObject<{ id: string | null }>(
        "select public.start_miniapp_approval($1,$2) as id",
        [anna, h],
      )).rows[0].id;
    const id = await start(hash);
    assert(id);
    assertEquals(await start(hash), id);
    const consume = async (person: number, h: string) =>
      (await db.queryObject(
        "update public.miniapp_approvals set consumed_at=now() where id=$1 and telegram_id=$2 and session_hash=$3 and approved_at is not null and consumed_at is null and expires_at>now() returning id",
        [id, person, h],
      )).rows.length;
    assertEquals(await consume(anna, hash), 0);
    assertEquals(
      (await db.queryObject(
        "update public.miniapp_approvals set approved_at=now() where id=$1 and telegram_id=$2 returning id",
        [id, boris],
      )).rows.length,
      0,
    );
    await db.queryArray("update public.miniapp_approvals set approved_at=now() where id=$1", [id]);
    assertEquals(await consume(boris, hash), 0);
    assertEquals(await consume(anna, otherHash), 0);
    assertEquals(await consume(anna, hash), 1);
    assertEquals(await consume(anna, hash), 0);
    await db.queryArray(
      "update public.miniapp_approvals set consumed_at=null, expires_at=now()-interval '1 second' where id=$1",
      [id],
    );
    assertEquals(await consume(anna, hash), 0);
    for (let i = 1; i < 5; i++) assert(await start(String(i).repeat(64)));
    assertEquals(await start("f".repeat(64)), null);
    for (const role of ["anon", "authenticated"]) {
      const grant = (await db.queryObject<{ table_ok: boolean; function_ok: boolean }>(
        "select has_table_privilege($1,'public.miniapp_approvals','SELECT') as table_ok, has_function_privilege($1,'public.start_miniapp_approval(bigint,text)','EXECUTE') as function_ok",
        [role],
      )).rows[0];
      assertEquals(grant, { table_ok: false, function_ok: false });
    }
  } finally {
    await db.queryArray("rollback").catch(() => {});
    await db.end();
  }
});

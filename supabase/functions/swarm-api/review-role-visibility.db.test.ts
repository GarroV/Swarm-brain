import { assert, assertEquals } from "@std/assert";
import { Client } from "postgres";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { handleMeetingsList } from "./meetings-routes.ts";
import { draftMeetingsOwnScopedFilter } from "../_shared/meeting-access.ts";

const GROUP = "t_review_role_visibility";
const ACTORS = [
  { id: 900_651, role: "admin", admin: true },
  { id: 900_652, role: "bd", admin: false },
  { id: 900_653, role: "partner_employee", admin: false },
];

Deno.test("review queue remains personal for admin, business developer and partner employee", async () => {
  const url = Deno.env.get("SUPABASE_URL"), key = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  assert(url && key, "Run with scripts/with-local-db");
  const supabase = createClient(url, key);
  const db = new Client(Deno.env.get("SUPABASE_DB_URL") ?? "postgresql://postgres:postgres@127.0.0.1:54322/postgres");
  await db.connect();
  const cleanup = async () => {
    await db.queryArray`delete from meetings where group_id = ${GROUP}`;
    await db.queryArray`delete from entries where group_id = ${GROUP}`;
    for (const actor of ACTORS) await db.queryArray`delete from allowed_users where telegram_id = ${actor.id}`;
    await db.queryArray`delete from workspaces where id = ${GROUP}`;
  };
  const entryIds = new Map<number, string>(), draftIds = new Map<number, string>();
  try {
    await cleanup();
    await db.queryArray`insert into workspaces(id,name) values (${GROUP},'Review access test')`;
    for (const actor of ACTORS) {
      await db.queryArray`insert into allowed_users(telegram_id,username,added_by,group_id,is_admin)
        values (${actor.id}, ${"review_role_" + actor.id}, 0, ${GROUP}, ${actor.admin})`;
      await db.queryArray`insert into user_profiles(telegram_id,first_name,role,email)
        values (${actor.id}, ${actor.role}, ${actor.role}, ${actor.id + "@example.test"})`;
      const { data: entry, error: entryError } = await supabase.from("entries").insert({
        group_id: GROUP,
        owner_id: actor.id,
        added_by: "test",
        entry_type: "meeting",
        source: "test",
        content: "Unpublished test meeting",
        is_private: false,
        metadata: { confirmed: false, title: actor.role },
      }).select("id").single();
      assertEquals(entryError, null);
      entryIds.set(actor.id, entry!.id);
      const id = crypto.randomUUID();
      const { error: draftError } = await supabase.from("meetings").insert({
        id,
        identity_kind: "manual",
        identity_key: "manual:" + id,
        group_id: GROUP,
        title: "Unpublished test draft",
        status: "awaiting_review",
        claim_owner: actor.id,
        recorders: [{ telegram_id: actor.id }],
      });
      assertEquals(draftError, null);
      draftIds.set(actor.id, id);
    }
    for (const actor of ACTORS) {
      const result = await handleMeetingsList(new URL("https://api.test/meetings?confirmed=false"), {
        supabase,
        groupId: GROUP,
        telegram_id: actor.id,
        userEmail: actor.id + "@example.test",
        origin: "",
        withImporterNames: (rows) => Promise.resolve(rows.map((r) => ({ ...r, importer_name: null }))),
      });
      assertEquals(result.status, 200, actor.role);
      const entries = await result.json();
      assertEquals(entries.map((r: { id: string }) => r.id), [entryIds.get(actor.id)], actor.role);
      const { data: drafts, error } = await supabase.from("meetings").select("id")
        .eq("group_id", GROUP).eq("status", "awaiting_review").is("manual_merge_target_id", null)
        .or(draftMeetingsOwnScopedFilter(actor.id));
      assertEquals(error, null);
      assertEquals(drafts!.map((r) => r.id), [draftIds.get(actor.id)], actor.role);
    }
  } finally {
    await cleanup();
    await db.end();
  }
});

import type { SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2";

export type ApprovalStore = {
  start(person: number, sessionHash: string): Promise<string | null>;
  approve(person: number, id: string): Promise<boolean>;
  consume(person: number, id: string, sessionHash: string): Promise<"approved" | "pending" | "expired">;
};

export function approvalStore(db: SupabaseClient): ApprovalStore {
  const check = (error: { message: string } | null) => {
    if (error) throw new Error(`miniapp approval: ${error.message}`);
  };
  return {
    async start(person, sessionHash) {
      const { data, error } = await db.rpc("start_miniapp_approval", {
        p_telegram_id: person,
        p_session_hash: sessionHash,
      });
      check(error);
      return data as string | null;
    },
    async approve(person, id) {
      const now = new Date().toISOString();
      const { data, error } = await db.from("miniapp_approvals").update({ approved_at: now })
        .eq("id", id).eq("telegram_id", person).is("consumed_at", null).gt("expires_at", now).select("id");
      check(error);
      return !!data?.length;
    },
    async consume(person, id, sessionHash) {
      const now = new Date().toISOString();
      // Conditional UPDATE consumes approval atomically; concurrent/replayed polls cannot both pass.
      const { data, error } = await db.from("miniapp_approvals").update({ consumed_at: now })
        .eq("id", id).eq("telegram_id", person).eq("session_hash", sessionHash)
        .is("consumed_at", null).not("approved_at", "is", null).gt("expires_at", now).select("id");
      check(error);
      if (data?.length) return "approved";
      const pending = await db.from("miniapp_approvals").select("id")
        .eq("id", id).eq("telegram_id", person).eq("session_hash", sessionHash)
        .is("consumed_at", null).gt("expires_at", now);
      check(pending.error);
      return pending.data?.length ? "pending" : "expired";
    },
  };
}

export type ApprovalBody = { op?: unknown; id?: unknown; session_hash?: unknown };
export async function handleApproval(body: ApprovalBody, person: number, store: ApprovalStore): Promise<Response> {
  const json = (payload: unknown, status = 200) =>
    new Response(JSON.stringify(payload), {
      status,
      headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
    });
  const hash = typeof body.session_hash === "string" && /^[a-f0-9]{64}$/.test(body.session_hash)
    ? body.session_hash
    : null;
  if (body.op === "miniapp_start") {
    if (!hash) return json({ error: "bad request" }, 400);
    const id = await store.start(person, hash);
    return id ? json({ id }) : json({ error: "throttled" }, 429);
  }
  const id =
    typeof body.id === "string" && /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(body.id)
      ? body.id
      : null;
  if (!id) return json({ error: "bad request" }, 400);
  if (body.op === "miniapp_approve") {
    return await store.approve(person, id) ? json({ ok: true }) : json({ error: "expired" }, 410);
  }
  if (body.op !== "miniapp_status" || !hash) return json({ error: "bad request" }, 400);
  const state = await store.consume(person, id, hash);
  return json({ state }, state === "expired" ? 410 : 200);
}

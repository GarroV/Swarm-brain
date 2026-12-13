// DELETE /meetings/:entryId/purge и DELETE /agent-meetings/:meetingId/purge — окончательное удаление
// встречи. Только суперадмин (мастер-админ), по всем пространствам; остальным 403. Обычное удаление
// (урна → архив) живёт в index.ts и не меняется. Решение 13.12.2026:
// docs/decisions/2026-12-13-superadmin-purge-meeting.md. Что именно стирается — _shared/meetings/purge.ts.
import type { SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2";
import { apiErr, corsHeaders } from "./http.ts";
import { serverError } from "./client-error.ts";
import { purgeMeeting, type PurgeTarget } from "../_shared/meetings/purge.ts";

const PURGE = /^\/(meetings|agent-meetings)\/([^/]+)\/purge$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function handleMeetingPurgeRoutes(
  req: Request,
  routePath: string,
  supabase: SupabaseClient,
  scope: { isMaster: boolean },
  origin: string,
): Promise<Response | null> {
  const match = routePath.match(PURGE);
  if (!match) return null;
  if (req.method !== "DELETE") return apiErr(405, "Method not allowed", origin);
  if (!scope.isMaster) return apiErr(403, "Only a superadmin can delete a meeting permanently", origin);
  if (!UUID_RE.test(match[2])) return apiErr(404, "Not found", origin);

  const target: PurgeTarget = match[1] === "meetings"
    ? { kind: "entry", id: match[2] }
    : { kind: "meeting", id: match[2] };
  const result = await purgeMeeting(supabase, target);
  if (result.ok) return new Response(null, { status: 204, headers: corsHeaders(origin) });
  if (result.reason === "not_found") return apiErr(404, "Not found", origin);
  const where = result.reason === "db" ? `meeting purge (${result.step})` : "meeting purge (storage)";
  return serverError(origin, where, result.message);
}

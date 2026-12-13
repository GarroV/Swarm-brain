// Окончательное удаление встречи — только для суперадмина (решение 13.12.2026,
// docs/decisions/2026-12-13-superadmin-purge-meeting.md). Урна (архив) остаётся прежней; это отдельное
// действие: запись `entries`, её задачи, исходные строки `meetings` и ВСЕ файлы встречи стираются без
// восстановления.
//
// Ядро — `buildPurgePlan`: чистая функция из прочитанных строк делает план «что удалить». Адаптер
// `purgeMeeting` читает строки, обходит Storage, выполняет план. Порядок обязателен: сначала файлы, и
// ошибка Storage останавливает всё — строки остаются, повтор найдёт те же пути. Ошибка базы возвращается
// с шагом, а не выдаётся за успех; повтор безопасен (удаление и обнуление идемпотентны).
//
// `model_usage` обнуляется, а не удаляется: это учёт расхода на модель, его сумма не должна меняться.
import type { SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2";
import { meetingTaskKeys } from "../entries/archive.ts";
import { backupPaths } from "../meeting-backup-retention.ts";

/** Бакет аудио встреч; значение не импортируем из meeting-processor — тянет весь процессор. */
export const AUDIO_BUCKET = "meeting-audio";
/** Storage list отдаёт не больше 100 за вызов. */
const LIST_PAGE = 100;
/** Пачка путей на удаление за вызов Storage. */
const REMOVE_CHUNK = 100;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type PurgeTarget = { kind: "entry"; id: string } | { kind: "meeting"; id: string };

export type PurgeResult =
  | { ok: true; removedFiles: number }
  | { ok: false; reason: "not_found" }
  | { ok: false; reason: "storage"; message: string }
  | { ok: false; reason: "db"; step: string; message: string };

export interface PurgePlanInput {
  entry: { id: string; metadata?: Record<string, unknown> | null } | null;
  meetingIds: string[];
  /** Все объекты бакета аудио под `<meetingId>/` (включая подпапки и очередь `queued/`). */
  audioPaths: string[];
  backups: Array<{ parts: unknown }>;
  storageFiles: Array<{ bucket: string; path: string }>;
}

export interface PurgePlan {
  entryId: string | null;
  meetingIds: string[];
  /** Значения `tasks.meeting_id` (текст): id записи и id исходной встречи. */
  taskKeys: string[];
  files: Array<{ bucket: string; paths: string[] }>;
}

function unique<T>(items: T[]): T[] {
  return [...new Set(items)];
}

export function buildPurgePlan(input: PurgePlanInput): PurgePlan {
  const byBucket = new Map<string, string[]>();
  const add = (bucket: string, path: string) => byBucket.set(bucket, [...(byBucket.get(bucket) ?? []), path]);
  input.audioPaths.forEach((p) => add(AUDIO_BUCKET, p));
  input.backups.forEach((b) => backupPaths(b.parts).forEach((p) => add(AUDIO_BUCKET, p)));
  input.storageFiles.forEach((f) => add(f.bucket, f.path));

  const entryKeys = input.entry ? meetingTaskKeys({ id: input.entry.id, metadata: input.entry.metadata ?? null }) : [];
  return {
    entryId: input.entry?.id ?? null,
    meetingIds: unique(input.meetingIds),
    taskKeys: unique([...entryKeys, ...input.meetingIds]),
    files: [...byBucket.entries()].map(([bucket, paths]) => ({ bucket, paths: unique(paths) })),
  };
}

type Row = Record<string, unknown>;
type Failure = { ok: false; reason: "db"; step: string; message: string };
const dbFail = (step: string, message: string): Failure => ({ ok: false, reason: "db", step, message });

/** Все объекты под префиксом, рекурсивно: Storage list отдаёт один уровень, папка — запись без id. */
async function listAllFiles(supabase: SupabaseClient, bucket: string, prefix: string): Promise<string[]> {
  const found: string[] = [];
  for (let offset = 0;; offset += LIST_PAGE) {
    const { data, error } = await supabase.storage.from(bucket).list(prefix, { limit: LIST_PAGE, offset });
    if (error) throw new Error(`list ${bucket}/${prefix}: ${error.message}`);
    const items = (data ?? []) as Array<{ name: string; id: string | null }>;
    for (const item of items) {
      const path = `${prefix}/${item.name}`;
      if (item.id === null) found.push(...await listAllFiles(supabase, bucket, path));
      else found.push(path);
    }
    if (items.length < LIST_PAGE) return found;
  }
}

async function resolveRows(
  supabase: SupabaseClient,
  target: PurgeTarget,
): Promise<{ entry: Row | null; meetingIds: string[] } | { error: string } | null> {
  const requested: string[] = [];
  let entry: Row | null = null;
  if (target.kind === "entry") {
    // archive-ok: окончательное удаление суперадмином — архивную запись стираем так же, как живую
    const { data, error } = await supabase.from("entries").select("id, metadata").eq("id", target.id).maybeSingle();
    if (error) return { error: error.message };
    if (!data) return null;
    entry = data as Row;
  } else {
    const { data, error } = await supabase.from("meetings").select("id, entry_id").eq("id", target.id).maybeSingle();
    if (error) return { error: error.message };
    if (!data) return null;
    requested.push(target.id);
    const entryId = (data as Row).entry_id;
    if (typeof entryId === "string") {
      // archive-ok: окончательное удаление суперадмином — архивную запись стираем так же, как живую
      const found = await supabase.from("entries").select("id, metadata").eq("id", entryId).maybeSingle();
      if (found.error) return { error: found.error.message };
      entry = (found.data as Row | null) ?? null;
    }
  }
  if (!entry) return { entry: null, meetingIds: requested };

  const source = (entry.metadata as Row | null)?.meeting_id;
  if (typeof source === "string" && UUID_RE.test(source)) requested.push(source);
  const rows = await supabase.from("meetings").select("id, entry_id").eq("entry_id", entry.id as string);
  if (rows.error) return { error: rows.error.message };
  const ids = unique([...requested, ...((rows.data ?? []) as Row[]).map((r) => r.id as string)]);
  // Источник из metadata мог уже быть удалён — оставляем только существующие строки.
  const existing = await supabase.from("meetings").select("id").in("id", ids);
  if (existing.error) return { error: existing.error.message };
  return { entry, meetingIds: ((existing.data ?? []) as Row[]).map((r) => r.id as string) };
}

async function removeFiles(supabase: SupabaseClient, plan: PurgePlan): Promise<string | null> {
  for (const { bucket, paths } of plan.files) {
    for (let i = 0; i < paths.length; i += REMOVE_CHUNK) {
      const { error } = await supabase.storage.from(bucket).remove(paths.slice(i, i + REMOVE_CHUNK));
      if (error) return `${bucket}: ${error.message}`;
    }
  }
  return null;
}

type Step = [table: string, run: () => PromiseLike<{ error: { message: string } | null }>];

/** Строки базы — в порядке, обратном зависимостям: сначала то, что смотрит на встречу, потом она сама. */
async function deleteRows(supabase: SupabaseClient, plan: PurgePlan): Promise<Failure | null> {
  const ids = plan.meetingIds;
  const entryId = plan.entryId;
  const pairs = () => supabase.from("manual_meeting_pair_decisions").delete();
  const steps: Step[] = [
    ["tasks", () => supabase.from("tasks").delete().in("meeting_id", plan.taskKeys)],
    ["model_usage", () => supabase.from("model_usage").update({ meeting_id: null }).in("meeting_id", ids)],
    ["meeting_audio_backups", () => supabase.from("meeting_audio_backups").delete().in("meeting_id", ids)],
    ["stalled_meeting_alerts", () => supabase.from("stalled_meeting_alerts").delete().in("meeting_id", ids)],
    ["meeting_join_outcomes", () => supabase.from("meeting_join_outcomes").delete().in("meeting_id", ids)],
    ["meeting_invites", () => supabase.from("meeting_invites").delete().in("meeting_id", ids)],
    ["manual_meeting_pair_decisions", () => pairs().in("source_meeting_id", ids)],
    ["manual_meeting_pair_decisions", () => pairs().in("target_meeting_id", ids)],
    ["manual_meeting_pair_decisions", () => pairs().in("canonical_meeting_id", ids)],
  ];
  if (entryId) {
    steps.splice(2, 0, [
      "model_usage",
      () => supabase.from("model_usage").update({ entry_id: null }).eq("entry_id", entryId),
    ]);
    steps.push(["manual_meeting_pair_decisions", () => pairs().eq("target_entry_id", entryId)]);
  }
  steps.push(["meetings", () => supabase.from("meetings").delete().in("id", ids)]);
  // archive-ok: окончательное удаление суперадмином (решение 13.12.2026) — физическое стирание, не архив
  if (entryId) steps.push(["entries", () => supabase.from("entries").delete().eq("id", entryId)]);
  for (const [step, run] of steps) {
    const { error } = await run();
    if (error) return dbFail(step, error.message);
  }
  return null;
}

export async function purgeMeeting(supabase: SupabaseClient, target: PurgeTarget): Promise<PurgeResult> {
  const resolved = await resolveRows(supabase, target);
  if (resolved === null) return { ok: false, reason: "not_found" };
  if ("error" in resolved) return dbFail("lookup", resolved.error);
  const { entry, meetingIds } = resolved;

  let plan: PurgePlan;
  try {
    const [backups, registry] = await Promise.all([
      meetingIds.length === 0
        ? { data: [], error: null }
        : supabase.from("meeting_audio_backups").select("id, parts").in("meeting_id", meetingIds),
      entry
        ? supabase.from("storage_files").select("bucket, path").eq("entry_id", entry.id as string)
        : { data: [], error: null },
    ]);
    if (backups.error) return dbFail("meeting_audio_backups", backups.error.message);
    if (registry.error) return dbFail("storage_files", registry.error.message);
    const audioPaths = (await Promise.all(meetingIds.map((id) => listAllFiles(supabase, AUDIO_BUCKET, id)))).flat();
    plan = buildPurgePlan({
      entry: entry ? { id: entry.id as string, metadata: entry.metadata as Row | null } : null,
      meetingIds,
      audioPaths,
      backups: (backups.data ?? []) as Array<{ parts: unknown }>,
      storageFiles: (registry.data ?? []) as Array<{ bucket: string; path: string }>,
    });
  } catch (err) {
    return { ok: false, reason: "storage", message: err instanceof Error ? err.message : String(err) };
  }

  const storageError = await removeFiles(supabase, plan);
  if (storageError) return { ok: false, reason: "storage", message: storageError };

  const failure = await deleteRows(supabase, plan);
  if (failure) return failure;
  return { ok: true, removedFiles: plan.files.reduce((n, f) => n + f.paths.length, 0) };
}

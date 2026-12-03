import type { SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2";
import { apiErr, json } from "./http.ts";
import { serverError } from "./client-error.ts";
import { buildEntriesQuery, EntryAccessError, getEntrySecure } from "./entries-guard.ts";
import { archiveEntry } from "../_shared/entries/archive.ts";
import {
  DEFAULT_LINK_CATEGORIES,
  linkFields,
  linkText,
  USEFUL_LINK_SOURCE,
  usefulLinkContent,
  UsefulLinkError,
} from "./useful-links-core.ts";
import { usefulLinkImage, usefulLinkPreview } from "./useful-link-preview.ts";

type Ctx = {
  supabase: SupabaseClient;
  telegramId: number;
  groupId: string | null;
  origin: string;
  resolveNames: (ids: number[]) => Promise<Map<number, string>>;
  embed: (text: string) => Promise<number[] | null>;
  preview?: typeof usefulLinkPreview;
};
type Category = { id: string; name: string; name_en?: string };
const SELECT = "id,metadata,owner_id,created_at,updated_at";
const ITEM = /^\/useful-links\/([a-f\d-]{36})(\/preview)?$/i;

async function categories(ctx: Ctx): Promise<Category[]> {
  const prefix = categoryPrefix(ctx.groupId!);
  const { data, error } = await ctx.supabase.from("app_settings").select("value")
    .like("key", `${prefix.replace(/[\\%_]/g, (c) => `\\${c}`)}%`).order("key").limit(200);
  if (error) throw error;
  return [...DEFAULT_LINK_CATEGORIES, ...(data ?? []).map((row) => row.value as Category)];
}

function categoryPrefix(groupId: string) {
  return `useful-link-category:${encodeURIComponent(groupId)}:`;
}

async function categoryId(name: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(name.toLocaleLowerCase()));
  return [...new Uint8Array(digest)].map((v) => v.toString(16).padStart(2, "0")).join("");
}

type LinkRow = {
  id: string;
  metadata: Record<string, unknown>;
  owner_id: number;
  created_at: string;
  updated_at?: string;
};
async function present(ctx: Ctx, rows: LinkRow[]) {
  const names = await ctx.resolveNames([...new Set(rows.map((r) => r.owner_id))]);
  // Other knowledge entry points accept arbitrary source labels; incomplete records are not tiles.
  const valid = rows.flatMap((r) => {
    try {
      return [{ row: r, fields: linkFields({ ...r.metadata, description: r.metadata.description ?? "" }) }];
    } catch {
      return [];
    }
  });
  return valid.map(({ row: r, fields }) => ({
    id: r.id,
    ...fields,
    has_preview: typeof r.metadata.preview_url === "string" && !!r.metadata.preview_url,
    owner_name: names.get(r.owner_id) ?? "",
    can_manage: r.owner_id === ctx.telegramId,
    created_at: r.created_at,
  }));
}

async function saveLink(ctx: Ctx, req: Request, id?: string): Promise<Response> {
  const previous = id
    ? await getEntrySecure(ctx.supabase, id, {
      groupId: ctx.groupId!,
      telegramId: ctx.telegramId,
      requireOwner: true,
    })
    : null;
  if (previous && previous.source !== USEFUL_LINK_SOURCE) throw new UsefulLinkError(404, "not_found");
  const body = await req.json().catch(() => null);
  if (!body || typeof body !== "object" || Array.isArray(body)) throw new UsefulLinkError(400, "invalid_fields");
  const fields = linkFields(body);
  const category = (await categories(ctx)).find((c) => c.id === fields.category_id);
  if (!category) throw new UsefulLinkError(400, "invalid_category");
  const content = usefulLinkContent(fields, category.name);
  const [embedding, preview] = await Promise.all([
    ctx.embed(content),
    previous?.metadata.url === fields.url
      ? Promise.resolve(previous.metadata.preview_url ?? null)
      : (ctx.preview ?? usefulLinkPreview)(fields.url),
  ]);
  const row = {
    content,
    summary: content,
    embedding,
    metadata: { ...fields, preview_url: preview },
  };
  const query = id
    ? ctx.supabase.from("entries").update(row).eq("id", id).eq("group_id", ctx.groupId).eq("owner_id", ctx.telegramId)
      .eq("source", USEFUL_LINK_SOURCE).is("archived_at", null)
    : ctx.supabase.from("entries").insert({
      ...row,
      source: USEFUL_LINK_SOURCE,
      entry_type: "note",
      group_id: ctx.groupId,
      owner_id: ctx.telegramId,
      added_by: "web",
      is_private: false,
      countries: ["General"],
      entry_date: new Date().toISOString().slice(0, 10),
    });
  const { data, error } = await query.select(SELECT).single();
  if (error) throw error;
  return json((await present(ctx, [data as LinkRow]))[0], id ? 200 : 201, ctx.origin);
}

export async function handleUsefulLinkRoutes(ctx: Ctx, req: Request, path: string): Promise<Response | null> {
  if (path !== "/useful-links" && !path.startsWith("/useful-links/")) return null;
  if (!ctx.groupId) return apiErr(403, "workspace_required", ctx.origin);
  try {
    if (path === "/useful-links/categories") {
      if (req.method === "GET") return json(await categories(ctx), 200, ctx.origin);
      if (req.method !== "POST") return apiErr(405, "Method not allowed", ctx.origin);
      const body = await req.json().catch(() => null);
      const name = linkText(body?.name, 60, true);
      const existing = await categories(ctx);
      if (existing.some((c) => [c.name, c.name_en].some((n) => n?.toLocaleLowerCase() === name.toLocaleLowerCase()))) {
        return apiErr(409, "category_exists", ctx.origin);
      }
      if (existing.length >= 100) return apiErr(409, "category_limit", ctx.origin);
      const value = { id: await categoryId(name), name };
      const { error } = await ctx.supabase.from("app_settings").insert({
        key: categoryPrefix(ctx.groupId) + value.id,
        value,
      });
      if (error?.code === "23505") return apiErr(409, "category_exists", ctx.origin);
      if (error) throw error;
      return json(value, 201, ctx.origin);
    }
    if (path === "/useful-links" && req.method === "GET") {
      const params = new URL(req.url).searchParams;
      const offset = Math.max(0, Math.min(10000, Number.parseInt(params.get("offset") ?? "0") || 0));
      const category = params.get("category");
      let query = buildEntriesQuery(ctx.supabase, SELECT, {
        groupId: ctx.groupId,
        telegramId: ctx.telegramId,
      }).eq("source", USEFUL_LINK_SOURCE);
      if (category) query = query.eq("metadata->>category_id", category.slice(0, 80));
      const needle = (params.get("q") ?? "").trim().slice(0, 100);
      if (needle) query = query.ilike("content", `%${needle.replace(/[\\%_]/g, (c) => `\\${c}`)}%`);
      const { data, error } = await query.order("created_at", { ascending: false }).order("id").range(
        offset,
        offset + 60,
      );
      if (error) throw error;
      const rows = (data ?? []) as unknown as LinkRow[];
      return json(
        { links: await present(ctx, rows.slice(0, 60)), next_offset: rows.length > 60 ? offset + 60 : null },
        200,
        ctx.origin,
      );
    }
    if (path === "/useful-links" && req.method === "POST") return await saveLink(ctx, req);
    const match = path.match(ITEM);
    if (!match) return apiErr(404, "not_found", ctx.origin);
    const [, id, image] = match;
    if (image && req.method === "GET") {
      const entry = await getEntrySecure(ctx.supabase, id, { groupId: ctx.groupId, telegramId: ctx.telegramId });
      if (entry.source !== USEFUL_LINK_SOURCE || typeof entry.metadata.preview_url !== "string") {
        return apiErr(404, "not_found", ctx.origin);
      }
      const preview = await usefulLinkImage(entry.metadata.preview_url);
      if (!preview) return apiErr(404, "preview_unavailable", ctx.origin);
      return new Response(new Uint8Array(preview.bytes), {
        headers: {
          "Content-Type": preview.type,
          "Cache-Control": "no-store",
          "X-Content-Type-Options": "nosniff",
        },
      });
    }
    if (image) return apiErr(405, "Method not allowed", ctx.origin);
    if (req.method === "PATCH") return await saveLink(ctx, req, id);
    if (req.method === "DELETE") {
      const entry = await getEntrySecure(ctx.supabase, id, {
        groupId: ctx.groupId,
        telegramId: ctx.telegramId,
        requireOwner: true,
      });
      if (entry.source !== USEFUL_LINK_SOURCE) return apiErr(404, "not_found", ctx.origin);
      const archived = await archiveEntry(ctx.supabase, entry, ctx.telegramId);
      if (archived.error) throw new Error(archived.error);
      return json({ ok: true }, 200, ctx.origin);
    }
    return apiErr(405, "Method not allowed", ctx.origin);
  } catch (e) {
    if (e instanceof UsefulLinkError) return apiErr(e.status, e.code, ctx.origin);
    if (e instanceof EntryAccessError) return apiErr(e.status, e.message, ctx.origin);
    return serverError(ctx.origin, "useful links", e);
  }
}

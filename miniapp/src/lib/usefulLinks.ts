import { mcpApiFetch } from "./api";

export type LinkCategory = { id: string; name: string; name_en?: string };
export type UsefulLink = {
  id: string;
  title: string;
  url: string;
  description: string;
  category_id: string;
  owner_name: string;
  can_manage: boolean;
  has_preview: boolean;
  created_at: string;
};
export type UsefulLinkInput = Pick<UsefulLink, "title" | "url" | "description" | "category_id">;
export type UsefulLinkPage = { links: UsefulLink[]; next_offset: number | null };

export function listUsefulLinks(query = "", category = "", offset = 0) {
  const params = new URLSearchParams({ q: query, category, offset: String(offset) });
  return mcpApiFetch<UsefulLinkPage>(`/useful-links?${params}`);
}
export const listLinkCategories = () => mcpApiFetch<LinkCategory[]>("/useful-links/categories");
export const addLinkCategory = (name: string) => mcpApiFetch<LinkCategory>("/useful-links/categories", {
  method: "POST", body: JSON.stringify({ name }),
});
export const saveUsefulLink = (input: UsefulLinkInput, id?: string) => mcpApiFetch<UsefulLink>(
  id ? `/useful-links/${id}` : "/useful-links", { method: id ? "PATCH" : "POST", body: JSON.stringify(input) },
);
export const removeUsefulLink = (id: string) => mcpApiFetch(`/useful-links/${id}`, { method: "DELETE" });

export function shortResourceAddress(raw: string): string {
  try {
    const url = new URL(raw);
    const path = url.pathname === "/" ? "" : url.pathname;
    return url.hostname.replace(/^www\./, "") + path;
  } catch { return raw; }
}

export function resourceHost(raw: string): string {
  try { return new URL(raw).hostname.replace(/^www\./, ""); }
  catch { return shortResourceAddress(raw); }
}

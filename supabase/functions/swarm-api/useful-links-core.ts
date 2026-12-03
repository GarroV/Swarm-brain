import { normalizeTargetUrl } from "./short-links-core.ts";

export const USEFUL_LINK_SOURCE = "useful-link";
export const DEFAULT_LINK_CATEGORIES = [
  { id: "technical", name: "Техническое состояние", name_en: "Technical health" },
  { id: "dodo-is", name: "Додо ИС", name_en: "Dodo IS" },
  { id: "external", name: "Сторонние ресурсы", name_en: "External resources" },
  { id: "other", name: "Прочее", name_en: "Other" },
];

export class UsefulLinkError extends Error {
  constructor(public status: number, public code: string) {
    super(code);
  }
}

export function linkText(value: unknown, max: number, required = false): string {
  if (typeof value !== "string" || value.trim().length > max || (required && !value.trim())) {
    throw new UsefulLinkError(400, "invalid_fields");
  }
  return value.trim();
}

export function linkFields(body: Record<string, unknown>) {
  const title = linkText(body.title, 160, true);
  const raw = linkText(body.url, 2048, true);
  const parsed = normalizeTargetUrl(raw, []);
  if (!parsed.ok) throw new UsefulLinkError(400, "invalid_url");
  return {
    title,
    url: parsed.url,
    description: body.description === undefined ? "" : linkText(body.description, 2000),
    category_id: linkText(body.category_id, 80, true),
  };
}

/** The exact author-provided title, category and address participate in lexical and semantic search. */
export function usefulLinkContent(fields: ReturnType<typeof linkFields>, category: string): string {
  return [fields.title, `Категория: ${category}`, fields.url, fields.description].filter(Boolean).join("\n");
}

import { specificCountries } from "./meta-extract.ts";

export interface BackfillEntry {
  id: string;
  content: string | null;
  summary: string | null;
  countries: string[] | null;
  /** Пространство записи: чьим ключом индексировать (#233). */
  group_id: string | null;
  metadata?: { kind?: string } | null;
}

export function backfillText(e: BackfillEntry): string {
  const specific = specificCountries(e.countries ?? []);
  return [
    e.metadata?.kind === "personal_notes" ? e.content?.trim() || "" : e.summary?.trim() || e.content?.trim() || "",
    specific.length > 0 ? `Страны: ${specific.join(", ")}` : "",
  ].filter(Boolean).join("\n").slice(0, 8000);
}

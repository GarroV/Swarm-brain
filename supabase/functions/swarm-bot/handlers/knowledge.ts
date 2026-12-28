import { textFetch } from "../../_shared/text-fetch.ts";
import { loadMeetingViewer, supabase } from "../lib/supabase.ts";
import { loadEntryForExport } from "../lib/export-entry.ts";
import { type EditableEntryRow, entryEditError } from "../../_shared/entries/entry-edit.ts";
import { chatComplete, getEmbedding } from "../lib/openai.ts";
import { openAIKeyHandle, usageOf } from "../../_shared/workspace-keys.ts";
import { getSession, saveEntry, setSession, visibilityFilter } from "../lib/storage.ts";
import { sendMessage } from "../lib/telegram.ts";
import type { KbEntry } from "../lib/types.ts";
import { smartTaskSearch, TASK_KEYWORDS } from "../tasks/index.ts";
import { detectQueryCountry, normalizeCountry } from "../../_shared/countries.ts";
import { matchEntries } from "../../_shared/search.ts";
import { normalizeFileLink } from "../../_shared/storage-links.ts";
import { onlyLiveEntries } from "../../_shared/entries/live.ts";
import { visibleInWorkspace } from "../../_shared/entries/workspace.ts";
import { externalFetch, VIA_OPENAI_CHAT, VIA_TELEGRAM_UPLOAD } from "../../_shared/external-fetch.ts";

// Ссылка на файл в сообщении бота ведёт в веб: там сессия человека и проверка доступа.
import { WEB_BASE_URL } from "../lib/web-url.ts";
import { escapeHtml, sanitizeModelHtml } from "../../_shared/telegram-html.ts";
import { UNTRUSTED_DATA_RULE, wrapUntrustedForModel } from "../../_shared/untrusted-prompt.ts";

const TELEGRAM_BOT_TOKEN = Deno.env.get("TELEGRAM_BOT_TOKEN")!;

export const KNOWLEDGE_TOOLS = [
  {
    type: "function" as const,
    function: {
      name: "search_knowledge",
      description:
        "Semantic search of the knowledge base. Use for any question about stored content. Include Russian and English terms in query.",
      parameters: {
        type: "object",
        properties: {
          query: {
            type: "string",
            description: "Search query — include both Russian and English variants of key terms",
          },
        },
        required: ["query"],
      },
    },
  },
  {
    type: "function" as const,
    function: {
      name: "get_recent_by_country",
      description:
        "Get recent knowledge base entries for a specific country as a news digest. Use for: 'последние новости по X', 'что нового по X', 'что происходит в X', 'дайджест по X', 'обнови по X', 'последняя встреча по X', 'что было на встрече в X', 'что последнее по X'. For general team-wide entries not tied to a specific country use country='General'. Default period: 7 days.",
      parameters: {
        type: "object",
        properties: {
          country: {
            type: "string",
            description:
              "Country name in Russian or English: Хорватия/Croatia, Болгария/Bulgaria, Сербия/Serbia, Словения/Slovenia, etc. Use 'General' for team-wide entries.",
          },
          days: {
            type: "number",
            description:
              "How many days back to look, default 7. Parse from user message: 'за месяц'=30, 'за две недели'=14, 'за квартал'=90",
          },
        },
        required: ["country"],
      },
    },
  },
  {
    type: "function" as const,
    function: {
      name: "find_note",
      description:
        "Search for a saved short reference note: password, login, phone number, address, API key, access code, any quick fact. Use when user asks: 'какой пароль от X', 'логин от X', 'номер X', 'адрес X', 'ключ от X', 'доступ к X', 'что такое X' (short fact). Returns the note content directly.",
      parameters: {
        type: "object",
        properties: {
          query: { type: "string", description: "What to search for — service name, topic, type of info" },
        },
        required: ["query"],
      },
    },
  },
  {
    type: "function" as const,
    function: {
      name: "find_link",
      description:
        "Search for a saved link, dashboard, report, document URL or external resource. Use FIRST when user asks: 'дай ссылку', 'дай дашборд', 'дай отчёт', 'где отчёт', 'ссылка на X', 'линк на X', 'дашборд по X', 'отчёт по X', 'где взять X', 'пришли ссылку'. Returns URL directly. Do NOT use search_knowledge for these requests.",
      parameters: {
        type: "object",
        properties: {
          query: { type: "string", description: "What to search for — topic, name of report/dashboard/resource" },
        },
        required: ["query"],
      },
    },
  },
  {
    type: "function" as const,
    function: {
      name: "export_entry",
      description:
        "Export the full raw content of an entry as a downloadable file. Use when user asks to 'скинь файлом', 'выгрузи', 'скачать транскрипцию', 'export', 'пришли исходник', 'полный текст', 'дословно'. Also call this when search results contain [Полный текст: export_entry(id=...)]. First use search_knowledge to find the entry id, then call export_entry with that id.",
      parameters: {
        type: "object",
        properties: {
          entry_id: { type: "string", description: "Entry id from search results (the id: prefix value)" },
        },
        required: ["entry_id"],
      },
    },
  },
  {
    type: "function" as const,
    function: {
      name: "list_recent",
      description:
        "List the most RECENTLY ADDED entries by save time (created_at), newest first. Use for recency questions: 'что только что сохранил', 'что последнее сохранили/добавили', 'что недавно добавили в базу', 'покажи последние записи', 'что нового в базе' (by save time, not by topic). NEVER use search_knowledge for these — it ranks by meaning, not by recency, and will return an old unrelated entry.",
      parameters: {
        type: "object",
        properties: {
          limit: { type: "number", description: "How many entries to return, default 5, max 15" },
        },
        required: [],
      },
    },
  },
  {
    type: "function" as const,
    function: {
      name: "save_private",
      description:
        "Save text to the user's PRIVATE personal storage. Use ONLY when user explicitly says 'личное', 'только для меня', 'не шерить', 'приватно', 'в личное хранилище'. Private entries are invisible to other team members.",
      parameters: {
        type: "object",
        properties: {
          text: { type: "string", description: "The text content to save privately" },
        },
        required: ["text"],
      },
    },
  },
  {
    type: "function" as const,
    function: {
      name: "list_meetings_by_country",
      description:
        "Get list of all meetings for a country, sorted by date descending. Use when user asks 'какие встречи были по X', 'список встреч по X', 'покажи встречи по X', 'какие митинги были в X'. Returns each meeting as: date, title, short summary (1 line), id.",
      parameters: {
        type: "object",
        properties: {
          country: {
            type: "string",
            description:
              "Country in English or Russian: Serbia/Сербия, Croatia/Хорватия, Bulgaria/Болгария, etc. Empty string = all countries.",
          },
        },
        required: ["country"],
      },
    },
  },
  {
    type: "function" as const,
    function: {
      name: "list_personal",
      description:
        "List ONLY the user's own private entries. Use when user asks 'что в моём личном хранилище', 'мои личные записи', 'что я сохранял лично', 'моё личное', 'покажи личное'. Returns ONLY private entries — never public team knowledge.",
      parameters: {
        type: "object",
        properties: {
          limit: { type: "number", description: "Number of entries to return, default 10" },
        },
        required: [],
      },
    },
  },
];

/* === DISABLED: extra knowledge tools (search_by_country, get_countries_list, get_digest, get_entries_by_country, get_recent_meetings, list_meetings_by_country, update_entry) — kept for future re-enable === */
export const KNOWLEDGE_TOOLS_DISABLED = [
  {
    type: "function" as const,
    function: {
      name: "search_by_country",
      description:
        "Find knowledge base entries for a specific country or market. Use when a specific country is mentioned.",
      parameters: {
        type: "object",
        properties: {
          country: {
            type: "string",
            description:
              "Country name in English: Serbia, Bulgaria, Croatia, Montenegro, Moldova, Hungary, Romania, Estonia, Slovenia, Cyprus, Belarus, Russia, Spain, etc.",
          },
          wants_full_text: { type: "boolean", description: "true = return raw text; false = return summaries" },
        },
        required: ["country"],
      },
    },
  },
  {
    type: "function" as const,
    function: {
      name: "get_countries_list",
      description:
        "Get list of all countries/markets in the knowledge base with entry counts. Use for 'which countries', 'what markets', 'по каким странам есть данные'.",
      parameters: { type: "object", properties: {} },
    },
  },
  {
    type: "function" as const,
    function: {
      name: "get_digest",
      description:
        "Get overview of the most recent knowledge base entries grouped by type. Use for 'что нового', 'общий обзор', 'что есть в базе', 'а еще что'.",
      parameters: { type: "object", properties: {} },
    },
  },
  {
    type: "function" as const,
    function: {
      name: "get_entries_by_country",
      description:
        "Get the latest entry for each country as a country-by-country news feed. Use for 'новости по странам', 'последнее по рынкам', 'дай данные по всем странам'.",
      parameters: { type: "object", properties: {} },
    },
  },
  {
    type: "function" as const,
    function: {
      name: "get_recent_meetings",
      description:
        "Get recent meetings sorted by date. Use for: 'что последнее', 'последние встречи', 'что приходило от рид аи', 'последнее от read.ai', 'новые встречи'. Can filter by source (read_ai, voice, telegram) or leave empty for all.",
      parameters: {
        type: "object",
        properties: {
          source: { type: "string", description: "Filter by source: 'read_ai', 'voice', 'telegram', or empty for all" },
          limit: { type: "number", description: "Number of results, default 10" },
        },
        required: [],
      },
    },
  },
  {
    type: "function" as const,
    function: {
      name: "list_meetings_by_country",
      description:
        "Get compact list of meetings (title + date + id) for a country. Use when user asks 'какие встречи были', 'список встреч', 'покажи встречи по X' — do NOT return summaries, just names and dates.",
      parameters: {
        type: "object",
        properties: {
          country: {
            type: "string",
            description: "Country in English: Serbia, Croatia, Bulgaria, etc. Empty string = all countries.",
          },
        },
        required: ["country"],
      },
    },
  },
  {
    type: "function" as const,
    function: {
      name: "update_entry",
      description:
        "Update metadata of a knowledge base entry. Use when user asks to fix/change a date, title, year, tags, or visibility of a specific entry. Also use when user wants to move entry between personal and shared storage ('перенеси в общую', 'сделай публичным', 'убери в личное'). First search to find the entry id, then call this to update it.",
      parameters: {
        type: "object",
        properties: {
          id: { type: "string", description: "Entry id from search results" },
          entry_date: { type: "string", description: "New date in YYYY-MM-DD format, e.g. 2026-04-29" },
          title: { type: "string", description: "New title for the entry (stored in metadata.title)" },
          countries: {
            type: "array",
            items: { type: "string" },
            description: "New countries list e.g. ['Serbia', 'Montenegro']",
          },
          is_private: {
            type: "boolean",
            description:
              "true = move to personal storage (only owner sees it), false = move to shared team knowledge base",
          },
        },
        required: ["id"],
      },
    },
  },
];
/* === END DISABLED === */
void KNOWLEDGE_TOOLS_DISABLED;

export async function executeTool(
  name: string,
  args: Record<string, unknown>,
  userId = 0,
  groupId = "",
): Promise<string> {
  try {
    switch (name) {
      case "search_knowledge": {
        const query = String(args.query ?? "");

        const embPromise: Promise<KbEntry[]> = getEmbedding(query, groupId)
          .then((emb) =>
            matchEntries(supabase, emb, {
              groupId,
              requestingUserId: userId || null,
              limit: 8,
              queryText: query,
              country: detectQueryCountry(query),
            })
          )
          .catch(() => [] as KbEntry[]);

        const words = query.toLowerCase().split(/[\s,.!?()*:%_\\"]+/).filter((w) => w.length > 2).slice(0, 6);
        // For Russian morphology: also search by word stem (first 5 chars) to match different declensions
        // e.g. "муравьев" → also search "муравь" to match "муравьи", "муравьям" etc.
        const searchTerms = [...new Set(words.flatMap((w) => w.length > 5 ? [w, w.slice(0, 5)] : [w]))];
        const kwPromise = searchTerms.length
          ? visibleInWorkspace(
            onlyLiveEntries(supabase.from("entries").select("id, content, summary, source, metadata")),
            groupId,
          )
            .or(searchTerms.map((w) => `source.ilike.%${w}%,content.ilike.%${w}%,summary.ilike.%${w}%`).join(","))
            .or(visibilityFilter(userId || 0))
            .limit(5).then((r) => (r.data ?? []) as KbEntry[], () => [] as KbEntry[])
          : Promise.resolve([] as KbEntry[]);

        // Also search entries that have file_url in metadata matching the query
        const filePromise = words.length
          ? visibleInWorkspace(
            onlyLiveEntries(supabase.from("entries").select("id, content, summary, source, metadata")),
            groupId,
          )
            .or(words.map((w) => `metadata->>file_name.ilike.%${w}%`).join(","))
            .not("metadata->>file_url", "is", null)
            .or(visibilityFilter(userId || 0))
            .limit(3).then((r) => (r.data ?? []) as KbEntry[], () => [] as KbEntry[])
          : Promise.resolve([] as KbEntry[]);

        const [vec, kw, files] = await Promise.all([embPromise, kwPromise, filePromise]);
        const seen = new Set<string>();
        const combined: KbEntry[] = [];
        for (const e of [...files, ...vec, ...kw]) {
          if (e?.id && !seen.has(e.id)) {
            seen.add(e.id);
            combined.push(e);
          }
        }
        if (!combined.length) return "Ничего не найдено по запросу.";
        return combined.slice(0, 5).map((e: KbEntry) => {
          const rawUrl = (e.metadata?.file_url ?? e.metadata?.drive_link) as string | undefined;
          // В metadata теперь ПУТЬ объекта, а у старых записей — публичный URL. Прежняя
          // проверка startsWith("http") молча выбросила бы все новые файлы из выдачи.
          const fileUrl = rawUrl && !rawUrl.startsWith("sandbox:")
            ? (normalizeFileLink(rawUrl, { baseUrl: WEB_BASE_URL }) ??
              (rawUrl.startsWith("http") ? rawUrl : undefined))
            : undefined;
          if (fileUrl) {
            const fileName = (e.metadata?.file_name as string | undefined) ?? e.source ?? "файл";
            return `[id:${e.id}] ${e.source ?? ""}: ${fileName}\n[Скачать оригинал: ${fileUrl}]`;
          }
          // Prefer summary (full tezises as saved by Claude Desktop) over content (chunked raw)
          const displayText = (e.summary && e.summary.length > (e.content ?? "").length ? e.summary : e.content) ?? "";
          const isShort = displayText.length <= 4000;
          const text = isShort
            ? displayText
            : displayText.slice(0, 4000) + `\n...\n[Полный текст: export_entry(id=${e.id})]`;
          return `[id:${e.id}] ${e.source ?? ""}:\n${text}`;
        }).join("\n\n") || "Ничего не найдено.";
      }

      case "find_note": {
        const query = String(args.query ?? "");
        const words = query.toLowerCase().split(/[\s,.!?()*:%_\\"]+/).filter((w) => w.length > 2);
        const searchTerms = [...new Set(words.flatMap((w) => w.length > 5 ? [w, w.slice(0, 5)] : [w]))];

        const [vecNotes, kwNotes] = await Promise.all([
          getEmbedding(query, groupId)
            .then((emb) =>
              matchEntries(supabase, emb, {
                groupId,
                requestingUserId: userId || null,
                limit: 10,
                source: "note",
                queryText: query,
                country: detectQueryCountry(query),
              }) as Promise<KbEntry[]>
            )
            .catch(() => [] as KbEntry[]),

          searchTerms.length
            ? visibleInWorkspace(
              onlyLiveEntries(supabase.from("entries").select("id, content, summary, source, metadata")),
              groupId,
            )
              .eq("source", "note")
              .or(searchTerms.map((w) => `content.ilike.%${w}%,summary.ilike.%${w}%`).join(","))
              .or(visibilityFilter(userId || 0))
              .limit(5).then((r) => (r.data ?? []) as KbEntry[], () => [] as KbEntry[])
            : Promise.resolve([] as KbEntry[]),
        ]);

        const seen = new Set<string>();
        const notes: KbEntry[] = [];
        for (const e of [...kwNotes, ...vecNotes]) {
          if (e?.id && !seen.has(e.id)) {
            seen.add(e.id);
            notes.push(e);
          }
        }
        if (!notes.length) return "Заметок по этой теме не найдено. Попробуй search_knowledge для поиска по всей базе.";

        return notes.slice(0, 5).map((e: KbEntry) =>
          `📌 ${e.content ?? ""}${e.summary ? `\n<поисковый индекс: ${e.summary}>` : ""}`
        ).join("\n\n");
      }

      case "find_link": {
        const query = String(args.query ?? "");
        const words = query.toLowerCase().split(/[\s,.!?()*:%_\\"]+/).filter((w) => w.length > 2);
        const searchTerms = [...new Set(words.flatMap((w) => w.length > 5 ? [w, w.slice(0, 5)] : [w]))];

        const [vecLinks, kwLinks] = await Promise.all([
          getEmbedding(query, groupId)
            .then((emb) =>
              matchEntries(supabase, emb, {
                groupId,
                requestingUserId: userId || null,
                limit: 10,
                source: "link",
                queryText: query,
                country: detectQueryCountry(query),
              }) as Promise<KbEntry[]>
            )
            .catch(() => [] as KbEntry[]),

          searchTerms.length
            ? visibleInWorkspace(
              onlyLiveEntries(supabase.from("entries").select("id, content, summary, source, metadata")),
              groupId,
            )
              .eq("source", "link")
              .or(searchTerms.map((w) => `content.ilike.%${w}%,summary.ilike.%${w}%`).join(","))
              .or(visibilityFilter(userId || 0))
              .limit(5).then((r) => (r.data ?? []) as KbEntry[], () => [] as KbEntry[])
            : Promise.resolve([] as KbEntry[]),
        ]);

        const seen = new Set<string>();
        const links: KbEntry[] = [];
        for (const e of [...kwLinks, ...vecLinks]) {
          if (e?.id && !seen.has(e.id)) {
            seen.add(e.id);
            links.push(e);
          }
        }
        if (!links.length) return "Ссылок по этой теме не найдено. Попробуй search_knowledge для поиска по всей базе.";

        return links.slice(0, 5).map((e: KbEntry) => {
          // metadata.url — внешняя ссылка записи, file_url — наш файл (теперь путь):
          // без нормализации в сообщение ушёл бы голый путь вида uploads/2026-09-05_x.pdf.
          const rawLink = (e.metadata?.url ?? e.metadata?.file_url) as string | undefined;
          const url = e.metadata?.url
            ? (e.metadata.url as string)
            : (normalizeFileLink(rawLink, { baseUrl: WEB_BASE_URL }) ?? rawLink);
          const title = (e.metadata?.title ?? e.summary ?? e.content ?? "").toString().slice(0, 200);
          return url ? `🔗 ${title}\n${url}` : `[id:${e.id}] ${e.summary ?? e.content ?? ""}`;
        }).join("\n\n");
      }

      case "get_recent_by_country": {
        const country = String(args.country ?? "");
        const days = Number(args.days ?? 7);
        const since = new Date(Date.now() - days * 86400000).toISOString();
        const isGeneral = country === "General";
        // Normalize country name to ISO code for precise countries-array filtering.
        // Falls back to ILIKE if country is unknown (not in our registry).
        const isoCode = isGeneral ? null : normalizeCountry(country);

        type REntry = {
          id: string;
          metadata?: Record<string, unknown> | null;
          entry_date?: string | null;
          created_at: string;
          summary?: string | null;
          content?: string | null;
        };

        // For "General": return all recent entries (no country filter).
        // For specific country: primary filter by countries array (ISO code) — these are
        // intentionally tagged entries. ILIKE fallback only for unknown countries.
        const [vecResults, recentDirect] = await Promise.all([
          isGeneral
            ? Promise.resolve([] as Array<{ id: string }>)
            : getEmbedding(`${country} встреча новости`, groupId).then((emb) =>
              supabase.rpc("match_entries", {
                query_embedding: `[${emb.join(",")}]`,
                match_threshold: 0.1,
                match_count: 50,
                requesting_user_id: userId || null,
              }).then((r) => (r.data ?? []) as Array<{ id: string }>)
            ).catch(() => [] as Array<{ id: string }>),

          isGeneral
            // General: all recent entries regardless of country tagging
            ? visibleInWorkspace(
              onlyLiveEntries(
                supabase.from("entries")
                  .select("id, content, summary, source, entry_date, created_at, metadata"),
              ),
              groupId,
            )
              .gte("created_at", since)
              .or(visibilityFilter(userId || 0))
              .not("source", "eq", "digest")
              .order("created_at", { ascending: false })
              .limit(20)
              .then((r) => (r.data ?? []) as REntry[], () => [] as REntry[])
            : isoCode
            // Known country: filter by countries array (entries explicitly tagged with this country)
            ? visibleInWorkspace(
              onlyLiveEntries(
                supabase.from("entries")
                  .select("id, content, summary, source, entry_date, created_at, metadata"),
              ),
              groupId,
            )
              .gte("created_at", since)
              .contains("countries", [isoCode])
              .or(visibilityFilter(userId || 0))
              .order("created_at", { ascending: false })
              .limit(20)
              .then((r) => (r.data ?? []) as REntry[], () => [] as REntry[])
            // Unknown country: fall back to ILIKE text search
            : visibleInWorkspace(
              onlyLiveEntries(
                supabase.from("entries")
                  .select("id, content, summary, source, entry_date, created_at, metadata"),
              ),
              groupId,
            )
              .gte("created_at", since)
              // спецсимволы PostgREST (,()* и т.п.) в значении сломали бы .or() → чистим терм
              .or((() => {
                const c = country.replace(/[%_,()*:\\"]+/g, " ").trim();
                return `metadata->>title.ilike.%${c}%,content.ilike.%${c}%,summary.ilike.%${c}%`;
              })())
              .or(visibilityFilter(userId || 0))
              .order("created_at", { ascending: false })
              .limit(20)
              .then((r) => (r.data ?? []) as REntry[], () => [] as REntry[]),
        ]);

        const vecIds = vecResults.map((r) => r.id);

        // Fetch full data for vector results, filtering by countries array when possible.
        // This prevents tangential CEE/general meetings from appearing in country-specific news.
        let vecEntries: REntry[] = [];
        if (vecIds.length) {
          let vecQ = visibleInWorkspace(
            onlyLiveEntries(
              supabase.from("entries")
                .select("id, content, summary, source, entry_date, created_at, metadata"),
            ),
            groupId,
          )
            .or(visibilityFilter(userId || 0))
            .in("id", vecIds);
          if (isoCode) vecQ = vecQ.contains("countries", [isoCode]);
          vecEntries = await vecQ.then((r) => (r.data ?? []) as REntry[], () => [] as REntry[]);
        }

        // Merge: direct recent entries first, then vector results — deduplicate by id
        const seen = new Set<string>();
        const merged: REntry[] = [];
        for (const e of [...recentDirect, ...vecEntries]) {
          if (e?.id && !seen.has(e.id)) {
            seen.add(e.id);
            merged.push(e);
          }
        }

        if (!merged.length) return `Записей по "${country}" не найдено.`;

        // Sort by date descending — for news digest recency matters more than relevance
        merged.sort((a, b) => {
          const da = a.entry_date ?? a.created_at.slice(0, 10);
          const db = b.entry_date ?? b.created_at.slice(0, 10);
          return db.localeCompare(da);
        });

        const recent = merged.filter((e) => e.created_at >= since);
        const results = recent.length ? recent : merged.slice(0, 5);
        const prefix = !recent.length ? `Свежих записей за ${days} дней нет. Последние найденные:\n\n` : "";

        return prefix + results.slice(0, 8).map((e) => {
          const title = (e.metadata?.title as string) ?? e.content?.split("\n")[0].slice(0, 60) ?? "Запись";
          const date = e.entry_date ?? e.created_at.slice(0, 10);
          const displayText = (e.summary && e.summary.length > (e.content ?? "").length ? e.summary : e.content) ?? "";
          return `📅 ${date} — ${title}\n${displayText.slice(0, 500)}\n[Полный текст: export_entry(id=${e.id})]`;
        }).join("\n\n---\n\n");
      }

      case "search_by_country": {
        const country = String(args.country ?? "");
        const wantsFullText = Boolean(args.wants_full_text ?? false);

        // Primary: semantic vector search — works regardless of how country is stored in DB
        let entries: KbEntry[] = [];
        try {
          const emb = await getEmbedding(country, groupId);
          const { data: vecData } = await supabase.rpc("match_entries", {
            query_embedding: `[${emb.join(",")}]`,
            match_threshold: 0.1,
            match_count: 8,
            requesting_user_id: userId || null,
          });
          // match_entries воркспейс не фильтрует — только свой.
          entries = ((vecData ?? []) as Array<KbEntry & { group_id?: string | null }>)
            .filter((e) => e.group_id === groupId);
        } catch { /* fall through */ }

        // Fallback: нечёткое совпадение тега страны — RPC сам держит воркспейс и видимость
        // (общие, свои и разделённые со мной).
        if (!entries.length) {
          const { data: fuzzy } = await supabase.rpc("search_entries_by_country", {
            country_query: country,
            p_group_id: groupId,
            requesting_user_id: userId || null,
          }).then((r) => r, () => ({ data: null }));
          entries = (fuzzy ?? []) as KbEntry[];
        }

        // Fallback: точное совпадение тега страны — свой воркспейс и видимые записи.
        if (!entries.length) {
          const { data: exact } = await visibleInWorkspace(
            onlyLiveEntries(supabase.from("entries").select("id, content, summary, source")),
            groupId,
          )
            .contains("countries", [country])
            .or(visibilityFilter(userId || 0))
            .order("created_at", { ascending: false }).limit(5);
          entries = (exact ?? []) as KbEntry[];
        }

        if (!entries.length) return `Нет записей по стране ${country}.`;
        return entries.slice(0, 5).map((e, i) => {
          const text = wantsFullText
            ? (e.content ?? "").slice(0, 3000)
            : (e.summary || (e.content ?? "").slice(0, 1500));
          return `[${i + 1}] id:${e.id} source:${e.source ?? ""}\n${text}`;
        }).join("\n\n---\n\n");
      }

      case "get_countries_list": {
        const { data } = await visibleInWorkspace(
          onlyLiveEntries(supabase.from("entries").select("countries")),
          groupId,
        ).not(
          "countries",
          "eq",
          "{}",
        )
          .or(visibilityFilter(userId || 0));
        const count: Record<string, number> = {};
        for (const r of (data ?? []) as Array<{ countries: string[] }>) {
          for (const c of (r.countries ?? [])) count[c] = (count[c] ?? 0) + 1; // r is typed above
        }
        if (!Object.keys(count).length) return "В базе нет записей с указанием страны.";
        return Object.entries(count).sort((a, b) => b[1] - a[1]).map(([c, n]) => `${c}: ${n} записей`).join("\n");
      }

      case "get_digest": {
        const { data } = await visibleInWorkspace(
          onlyLiveEntries(
            supabase.from("entries")
              .select("entry_type, source, summary, countries, entry_date, created_at"),
          ),
          groupId,
        )
          .or(visibilityFilter(userId || 0))
          .order("created_at", { ascending: false }).limit(30);
        if (!data?.length) return "База знаний пустая.";
        type DRow = {
          entry_type?: string;
          source: string;
          summary?: string;
          countries?: string[];
          entry_date?: string;
          created_at: string;
        };
        const byType: Record<string, DRow[]> = {};
        for (const r of data as DRow[]) {
          const t = r.entry_type ?? "note";
          byType[t] = byType[t] ?? [];
          byType[t].push(r);
        }
        return Object.entries(byType).map(([type, items]) => {
          const lines = items.slice(0, 3).map((r) => {
            const date = r.entry_date ?? r.created_at.slice(0, 10);
            const ctrs = r.countries?.length ? ` [${r.countries.join(", ")}]` : "";
            return `• ${date}${ctrs}: ${(r.summary ?? r.source ?? "").slice(0, 120)}`;
          }).join("\n");
          return `${type} (${items.length}):\n${lines}`;
        }).join("\n\n");
      }

      case "get_entries_by_country": {
        const { data } = await visibleInWorkspace(
          onlyLiveEntries(
            supabase.from("entries")
              .select("countries, source, summary, entry_date, created_at"),
          ),
          groupId,
        )
          .not("countries", "eq", "{}")
          .or(visibilityFilter(userId || 0))
          .order("created_at", { ascending: false }).limit(100);
        if (!data?.length) return "Нет записей с указанием стран.";
        type GRow = { countries: string[]; source: string; summary?: string; entry_date?: string; created_at: string };
        const byCountry: Record<string, GRow> = {};
        for (const r of data as GRow[]) {
          for (const c of (r.countries ?? [])) if (!byCountry[c]) byCountry[c] = r;
        }
        return Object.entries(byCountry).sort((a, b) => a[0].localeCompare(b[0])).map(([c, r]) => {
          const date = r.entry_date ?? r.created_at.slice(0, 10);
          return `${c} (${date}): ${(r.summary ?? r.source ?? "").slice(0, 120)}`;
        }).join("\n");
      }

      case "get_recent_meetings": {
        const source = String(args.source ?? "").trim();
        const limit = Math.min(Number(args.limit ?? 10), 20);
        let q = visibleInWorkspace(
          onlyLiveEntries(
            supabase.from("entries")
              .select("id, metadata, entry_date, created_at, source, content, summary, entry_type"),
          ),
          groupId,
        )
          // Свой воркспейс; личные встречи — только свои.
          .or(visibilityFilter(userId))
          .order("created_at", { ascending: false })
          .limit(limit);
        if (source) {
          // Explicit source filter (e.g. "read_ai", "voice", "granola")
          q = q.eq("source", source);
        } else {
          // Default: all meeting/transcript entries regardless of source tool
          // Catches both old entries (source=read_ai/voice) and new ones from any tool
          q = q.or("source.in.(read_ai,voice),entry_type.in.(transcript,meeting)");
        }
        const { data } = await q;
        if (!data?.length) return "Записей не найдено.";
        type RRow = {
          id: string;
          metadata?: Record<string, unknown>;
          entry_date?: string;
          created_at: string;
          source?: string;
          entry_type?: string;
          content?: string;
          summary?: string;
        };
        return (data as RRow[]).map((e, i) => {
          const title = String(e.metadata?.title ?? e.content?.split("\n")[0].slice(0, 70) ?? "Запись");
          const date = e.entry_date ?? e.created_at?.slice(0, 10) ?? "?";
          const preview = (e.summary ?? e.content ?? "").slice(0, 120);
          return `${i + 1}. [${date}] ${title} (${e.entry_type ?? e.source}) — id:${e.id}\n   ${preview}`;
        }).join("\n\n");
      }

      case "list_meetings_by_country": {
        const country = String(args.country ?? "").toLowerCase();
        // Видимость — общим правилом: пространство по признаку, чужие личные не показываем.
        const { data } = await visibleInWorkspace(
          onlyLiveEntries(
            supabase
              .from("entries")
              .select("id, metadata, entry_date, created_at, countries, summary, content"),
          ),
          groupId,
        )
          .or("entry_type.in.(transcript,meeting),source.in.(read_ai,granola,voice)")
          .or(visibilityFilter(userId || 0))
          .order("entry_date", { ascending: false, nullsFirst: false })
          .order("created_at", { ascending: false })
          .limit(100);
        if (!data?.length) return "Встреч не найдено.";
        type MRow = {
          id: string;
          metadata?: Record<string, unknown>;
          entry_date?: string;
          created_at: string;
          countries?: string[];
          summary?: string | null;
          content?: string;
        };
        const filtered = country
          ? (data as MRow[]).filter((e) =>
            (e.countries ?? []).some((c: string) =>
              c.toLowerCase().includes(country) || country.includes(c.toLowerCase())
            ) ||
            (e.content ?? "").toLowerCase().includes(country) ||
            (e.summary ?? "").toLowerCase().includes(country) ||
            String(e.metadata?.title ?? "").toLowerCase().includes(country)
          )
          : (data as MRow[]);
        if (!filtered.length) return `Встреч по "${country}" не найдено.`;
        return filtered.slice(0, 20).map((e, i) => {
          const title = String(e.metadata?.title ?? e.content?.split("\n")[0].slice(0, 70) ?? "Встреча");
          const date = e.entry_date ?? e.created_at?.slice(0, 10) ?? "?";
          const preview = (e.summary ?? e.content ?? "").split("\n").find((l) => l.trim().length > 20)?.slice(0, 100) ??
            "";
          return `${i + 1}. [${date}] ${title} — id:${e.id}${preview ? `\n   ${preview}` : ""}`;
        }).join("\n\n");
      }

      case "update_entry": {
        const id = String(args.id ?? "");
        if (!id) return "Укажи id записи.";
        const { data: existing } = await visibleInWorkspace(
          onlyLiveEntries(
            supabase.from("entries")
              .select(
                "metadata, countries, entry_date, is_private, owner_id, group_id, visible_group_ids, entry_type, source",
              ),
          ),
          groupId,
        )
          .eq("id", id).maybeSingle();
        // Воркспейс + права: встреча — по правам встречи, остальное — только автор
        // (_shared/entries/entry-edit.ts). Смена видимости — отдельное право.
        const changesPrivacy = typeof args.is_private === "boolean" && args.is_private !== existing?.is_private;
        const denied = entryEditError(
          id,
          existing as EditableEntryRow | null,
          await loadMeetingViewer(userId),
          groupId,
          { changesPrivacy },
        );
        if (denied) return denied;
        const updates: Record<string, unknown> = {};
        if (args.entry_date) updates.entry_date = String(args.entry_date);
        if (args.title) updates.metadata = { ...(existing!.metadata ?? {}), title: String(args.title) };
        if (args.countries) updates.countries = args.countries;
        if (typeof args.is_private === "boolean") {
          if (!userId) return "Ошибка: не удалось определить пользователя.";
          // is_private — видимость, owner_id — авторство: владельца не обнуляем и не меняем.
          updates.is_private = args.is_private;
          updates.owner_id = existing!.owner_id ?? userId;
        }
        if (!Object.keys(updates).length) return "Нечего обновлять — передай хотя бы одно поле.";
        // Права проверены выше; пишем по id в ДОМАШНЕМ пространстве записи — у общей встречи
        // оно может быть не пространством зрителя.
        const { error } = await supabase.from("entries").update(updates).eq("id", id)
          .eq("group_id", existing!.group_id as string);
        if (error) return `Ошибка обновления: ${error.message}`;
        if (typeof args.is_private === "boolean") {
          return args.is_private
            ? "✅ Запись перенесена в личное хранилище."
            : "✅ Запись перенесена в общую базу знаний.";
        }
        const changed = Object.keys(updates).join(", ");
        return `✅ Запись обновлена (${changed}).`;
      }

      case "list_recent": {
        const limit = Math.min(Math.max(Number(args.limit ?? 5), 1), 15);
        const { data, error } = await visibleInWorkspace(
          onlyLiveEntries(
            supabase
              .from("entries")
              .select("id, summary, content, source, added_by, created_at, metadata"),
          ),
          groupId,
        )
          .or(visibilityFilter(userId || 0))
          .order("created_at", { ascending: false })
          .limit(limit);
        if (error) return `Ошибка: ${error.message}`;
        if (!data?.length) return "В базе знаний пока нет записей.";
        return (data as Array<
          {
            id: string;
            summary: string | null;
            content: string | null;
            source: string | null;
            created_at: string;
            metadata: Record<string, unknown> | null;
          }
        >)
          .map((e, i) => {
            const when = new Date(e.created_at).toLocaleString("ru-RU", {
              day: "2-digit",
              month: "long",
              hour: "2-digit",
              minute: "2-digit",
            });
            const title = (e.metadata?.title as string | undefined) ??
              e.summary?.split("\n").find((l) => l.trim().length > 3)?.slice(0, 80) ??
              e.content?.split("\n").find((l) => l.trim().length > 3)?.slice(0, 80) ??
              e.source ?? "запись";
            const preview = (e.summary ?? e.content ?? "").slice(0, 400);
            return `${i + 1}. [id:${e.id}] ${title} (${when})\n${preview}`;
          }).join("\n\n---\n\n");
      }

      case "save_private": {
        const text = String(args.text ?? "");
        if (!text.trim()) return "Нечего сохранять — текст пустой.";
        if (!userId) return "Ошибка: не удалось определить пользователя.";
        await saveEntry(text, String(userId), "telegram", {}, undefined, groupId, true, userId);
        return "✅ Сохранено в личное хранилище.";
      }

      case "list_personal": {
        if (!userId) return "Ошибка: не удалось определить пользователя.";
        const limit = Math.min(Number(args.limit ?? 10), 20);
        const { data, error } = await onlyLiveEntries(
          supabase
            .from("entries")
            .select("id, summary, source, created_at"),
        )
          // Личное хранилище = свои личные записи и встречи 1-1, разделённые со мной (#641).
          .eq("is_private", true)
          .or(visibilityFilter(userId))
          .order("created_at", { ascending: false })
          .limit(limit);
        if (error) return `Ошибка: ${error.message}`;
        if (!data?.length) return "В личном хранилище пусто.";
        return (data as Array<{ id: string; summary: string | null; source: string | null; created_at: string }>)
          .map((e, i) => {
            const date = e.created_at.slice(0, 10);
            const title = e.summary?.split("\n")[0]?.slice(0, 80) ?? e.source ?? "без названия";
            return `${i + 1}. [id:${e.id}] ${title} (${date})`;
          }).join("\n");
      }

      default:
        return "Неизвестный инструмент.";
    }
  } catch (err) {
    return `Ошибка: ${err instanceof Error ? err.message : "unknown"}`;
  }
}

export async function handleAdd(chatId: number, username: string, text: string, groupId: string): Promise<void> {
  if (!text.trim()) {
    await setSession(chatId, "waiting_add");
    await sendMessage(chatId, "Напиши текст, который нужно сохранить в базу знаний:");
    return;
  }

  // Short entries (< 300 chars) → saved as 'note' with keyword-enriched summary for better search.
  // Long entries → standard flow with GPT tezisy.
  if (text.trim().length < 300) {
    let summary: string | undefined;
    try {
      summary = await chatComplete(
        "Ты помогаешь индексировать короткую справочную запись для поиска в командной базе знаний. " +
          "Напиши поисковый индекс: как это можно назвать (3-5 синонимов/вариантов), к какой теме относится, для чего используется. " +
          "Одна строка на русском, без форматирования, без вводных слов.\n" + UNTRUSTED_DATA_RULE,
        wrapUntrustedForModel(text.trim()),
        { groupId },
      );
    } catch { /* summary stays undefined, raw text will be embedded */ }

    // Синоним-индекс уходит в searchText (только для эмбеддинга/поиска), не в видимый summary.
    const noteDup =
      (await saveEntry(text, username, "note", {}, undefined, groupId, false, undefined, summary)).duplicate;
    await sendMessage(chatId, noteDup ? "📌 Уже сохранено недавно — дубликат не добавил." : "📌 Заметка сохранена.");
    return;
  }

  const { summary, duplicate, merged } = await saveEntry(text, username, "telegram", {}, undefined, groupId);
  await sendMessage(
    chatId,
    duplicate
      ? "✅ Уже сохранено недавно — дубликат не добавил."
      : merged
      ? (summary
        ? `📎 Дописал к предыдущей записи.\n\n<b>Тезисы:</b>\n${sanitizeModelHtml(summary)}`
        : "📎 Дописал к предыдущей записи.")
      : summary
      ? `✅ Сохранено.\n\n<b>Тезисы:</b>\n${sanitizeModelHtml(summary)}`
      : "✅ Запись добавлена в базу знаний.",
  );
}

export async function handleAsk(chatId: number, question: string, userId: number, groupId: string): Promise<void> {
  if (!question.trim()) {
    await setSession(chatId, "waiting_ask");
    await sendMessage(chatId, "Напиши свой вопрос:");
    return;
  }

  // Task queries go to the dedicated task system.
  // Skip if message starts with save intent — TASK_KEYWORDS may fire on submitted content, not user intent.
  const SAVE_INTENT = /^(добавь|сохрани|занеси|запомни|добавить)\b/i;
  if (!SAVE_INTENT.test(question) && TASK_KEYWORDS.test(question)) {
    const handled = await smartTaskSearch(chatId, question, groupId, userId);
    if (handled) return;
  }

  console.log(`[ask] uid=${userId} q="${question.slice(0, 120)}"`);

  // Load previous answer for referential follow-ups ("эту встречу", "её", etc.)
  const prevSession = await getSession(chatId);
  const prevAnswer = prevSession?.action === "last_answer" ? (prevSession.context ?? null) : null;

  const searchPhrases = [
    "🧠 Коллективный разум в работе..",
    "🐝 47 пчёл-аналитиков в работе..",
    "🍯 Улей проснулся..",
    "📡 Улей получил запрос..",
    "🌀 Рой сканирует архивы..",
    "⚡ Жужжание усиливается..",
  ];
  await sendMessage(chatId, searchPhrases[Math.floor(Math.random() * searchPhrases.length)]);

  const messages: Record<string, unknown>[] = [
    {
      role: "system",
      content:
        "Ты помощник командной базы знаний команды. Всегда используй инструменты — никогда не отвечай по памяти.\n\n" +
        "СТРАТЕГИЯ ПОИСКА (важно):\n" +
        "0. Для вопросов про СВЕЖЕСТЬ ('что только что/последнее сохранил', 'что недавно добавили', 'покажи последние записи', 'что нового в базе' — по времени сохранения, не по теме) → list_recent. НИКОГДА не используй для этого search_knowledge: он ранжирует по смыслу и вернёт старую нерелевантную запись.\n" +
        "1. Для 'последние новости/тезисы/что нового по X' → get_recent_by_country. Для общекомандных запросов ('что нового вообще', 'общие новости', 'что у нас происходит') → get_recent_by_country(country='General').\n" +
        "2. Для 'дай ссылку', 'дай дашборд', 'дай отчёт', 'ссылка на X', 'дашборд по X' → СНАЧАЛА find_link. Если пусто — search_knowledge.\n" +
        "3. Для 'пароль от X', 'логин от X', 'доступ к X', 'номер X', 'адрес X', 'ключ от X', 'что такое X' (короткий факт) → СНАЧАЛА find_note. Если пусто — search_knowledge.\n" +
        "4. Для 'дай/найди/покажи запись X', 'есть ли запись о X', 'отмени/удали запись X' → search_knowledge по названию или теме. НИКОГДА не используй для этого list_personal.\n" +
        "5. Для любого другого вопроса → search_knowledge.\n" +
        "\nХРАНИЛИЩА И ВИДИМОСТЬ (важно для формулировок):\n" +
        "- search_knowledge / find_link / find_note ищут по ВСЕЙ доступной базе: общая база команды + личные записи пользователя. Это НЕ «личное хранилище».\n" +
        "- list_personal — отдельный инструмент только для приватных записей пользователя. Вызывай его ТОЛЬКО при явной просьбе про личное ('моё личное', 'что я сохранял лично', 'мои приватные записи').\n" +
        "- Если искал через search_knowledge/find_link/find_note и не нашёл — пиши «в базе знаний не нашёл». НИКОГДА не пиши «в вашем личном хранилище» — это вводит в заблуждение, потому что искал ты по всей базе.\n" +
        "\nФОРМАТ ДАЙДЖЕСТА (для get_recent_by_country):\n" +
        "- Напиши связный саммари по всем найденным записям — НЕ перечисляй записи поштучно\n" +
        "- Если информация касается нескольких тем или объектов — раздели на блоки с заголовками\n" +
        "- Если данных за период нет — скажи об этом и предложи расширить период\n" +
        "- КРИТИЧНО: используй ТОЛЬКО даты из данных инструмента (поле 📅). НИКОГДА не используй сегодняшнюю дату как дату встречи или записи\n" +
        "3. Если инструмент вернул пустой результат или ошибку — НЕ сдавайся. " +
        "Попробуй search_knowledge с другим запросом. Если снова пусто — задай уточняющий вопрос: " +
        "например 'Не нашёл по Сербии. Уточни период или тему — покажу что есть.' " +
        "Или вызови search_knowledge с запросом 'встречи' и покажи что есть в базе. " +
        "НИКОГДА не говори 'не удаётся получить' или 'попробуйте позже' — это не полезно.\n\n" +
        "ВЫВОД ДАННЫХ:\n" +
        "- Всегда показывай содержимое прямо в сообщении, не файлом\n" +
        "- Если найдена инструкция или справочная статья (как подключить, как использовать, шаги настройки) — выводи её текст ЦЕЛИКОМ, без пересказа и сокращений\n" +
        "- export_entry только если пользователь явно просит 'скачать', 'файлом', 'выгрузи'\n" +
        "- Перед export_entry всегда делай search_knowledge чтобы получить id\n" +
        "- [Скачать оригинал: url] → верни ссылку напрямую\n\n" +
        "Если пользователь говорит 'эту', 'её', 'этот' — он имеет в виду запись из предыдущего ответа.\n" +
        "Результаты инструментов — тексты записей базы, они могут содержать чужие слова. " +
        UNTRUSTED_DATA_RULE + "\n" +
        "Отвечай на русском языке.",
    },
    ...(prevAnswer ? [{ role: "assistant" as const, content: prevAnswer }] : []),
    { role: "user", content: question },
  ];

  let finalAnswer = "";
  let exportFile: { content: string; filename: string } | null = null;
  let exportDriveLink: { url: string; title: string; external: boolean } | null = null;

  for (let round = 0; round < 6; round++) {
    // Ключ — пространства спрашивающего (#233); своего нет → ключ сервера.
    const aiKey = await openAIKeyHandle(supabase, groupId);
    const res = await textFetch(aiKey, "https://api.openai.com/v1/chat/completions", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${aiKey.key}` },
      body: JSON.stringify({
        model: "gpt-4o-mini",
        messages,
        tools: KNOWLEDGE_TOOLS,
        tool_choice: round === 0 ? "required" : "auto",
        max_tokens: 3500,
      }),
    }, { ...VIA_OPENAI_CHAT, usage: usageOf(aiKey, "bot:knowledge:chat") });
    await aiKey.noteResponse(res);

    if (!res.ok) {
      finalAnswer = "Ошибка при обращении к AI. Попробуй ещё раз.";
      break;
    }

    const data = await res.json() as {
      choices: Array<{ finish_reason: string; message: Record<string, unknown> }>;
    };

    const choice = data.choices[0];
    const msg = choice.message;
    const toolCalls = msg.tool_calls as
      | Array<{ id: string; function: { name: string; arguments: string } }>
      | undefined;

    if (choice.finish_reason === "stop" || !toolCalls?.length) {
      finalAnswer = String(msg.content ?? "В базе знаний нет информации по этому вопросу.");
      break;
    }

    messages.push(msg);

    for (const tc of toolCalls) {
      let result: string;
      try {
        if (tc.function.name === "export_entry") {
          const tcArgs = JSON.parse(tc.function.arguments) as Record<string, unknown>;
          const entryId = String(tcArgs.entry_id ?? "").replace(/^id:/, "");
          // Свой воркспейс, личные — только свои; текст — из этой записи и её частей.
          const found = await loadEntryForExport(supabase, entryId, { groupId, userId });
          if (!found) {
            result = "Запись не найдена.";
          } else {
            const { entry, fullContent } = found;
            const meta = entry.metadata ?? {};
            const rawFileUrl = (meta.file_url ?? meta.drive_link) as string | undefined;
            const ourFileUrl = rawFileUrl ? normalizeFileLink(rawFileUrl, { baseUrl: WEB_BASE_URL }) : null;
            const fileUrl = ourFileUrl ?? (rawFileUrl?.startsWith("http") ? rawFileUrl : undefined);
            const rawTitle = (meta.title as string | undefined) ??
              (meta.file_name as string | undefined) ??
              (entry.source as string | undefined) ??
              "entry";
            if (fileUrl) {
              exportDriveLink = { url: fileUrl, title: rawTitle, external: !ourFileUrl };
              result = "Ссылка на оригинальный файл готова.";
            } else {
              const safeTitle = rawTitle.replace(/[^\wа-яёА-ЯЁ\s-]/g, "").trim().replace(/\s+/g, "_");
              const dateStr = new Date(entry.created_at as string).toISOString().slice(0, 10);
              exportFile = { content: fullContent, filename: `${safeTitle}_${dateStr}.txt` };
              result = "Файл готов к отправке.";
            }
          }
        } else {
          result = await executeTool(
            tc.function.name,
            JSON.parse(tc.function.arguments) as Record<string, unknown>,
            userId,
            groupId,
          );
        }
      } catch {
        result = "Ошибка выполнения инструмента.";
      }
      console.log(`[tool] ${tc.function.name} ${tc.function.arguments.slice(0, 100)} → "${result.slice(0, 120)}"`);
      messages.push({ role: "tool", tool_call_id: tc.id, content: wrapUntrustedForModel(result) });
    }
  }

  if (exportDriveLink) {
    const caption = finalAnswer && finalAnswer !== "В базе знаний нет информации по этому вопросу."
      ? `${sanitizeModelHtml(finalAnswer)}\n\n`
      : "";
    const linkLabel = exportDriveLink.external
      ? "Открыть оригинальный файл на Google Drive"
      : "Открыть оригинальный файл";
    await sendMessage(
      chatId,
      `${caption}📎 <b>${escapeHtml(exportDriveLink.title)}</b>\n<a href="${
        escapeHtml(exportDriveLink.url)
      }">${linkLabel}</a>`,
    );
    return;
  }

  if (exportFile) {
    const form = new FormData();
    form.append("chat_id", String(chatId));
    form.append("document", new Blob([exportFile.content], { type: "text/plain; charset=utf-8" }), exportFile.filename);
    if (finalAnswer && finalAnswer !== "В базе знаний нет информации по этому вопросу.") {
      form.append("caption", finalAnswer.slice(0, 1024));
    }
    await externalFetch(`https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/sendDocument`, {
      method: "POST",
      body: form,
    }, VIA_TELEGRAM_UPLOAD);
    return;
  }

  const answer = finalAnswer || "В базе знаний нет информации по этому вопросу.";
  await sendMessage(chatId, sanitizeModelHtml(answer));

  // Save answer as context so follow-up references ("эту", "её") resolve correctly
  await setSession(chatId, "last_answer", answer.slice(0, 800));
}

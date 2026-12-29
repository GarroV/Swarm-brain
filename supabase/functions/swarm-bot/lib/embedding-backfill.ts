// Дозаполнение эмбеддингов (issue #373). Когда OpenAI не отвечает, запись всё равно сохраняется,
// но с embedding = null: семантический поиск и «спросить» её не видят, а человек видел «сохранено».
// 18.09.2026 так легли 7 записей команды и пролежали без индекса две недели. Раз в час (ветка
// granola_poll в index.ts) берём порцию таких записей и индексируем заново.
//
// Текст для эмбеддинга — тот же состав, что у reindex_entry в swarm-mcp: саммари (или содержимое)
// плюс строка стран. Без повторного вызова чат-модели: дозаполнение чинит индекс, а не переписывает
// саммари, и стоит одного запроса эмбеддинга на запись.
import { type BackfillEntry, backfillText } from "../../_shared/embedding-input.ts";
export { type BackfillEntry, backfillText } from "../../_shared/embedding-input.ts";

/** Порция за проход: при долгом отказе модели записей может набраться много, а час спустя будет
 *  следующий проход — догонять одним вызовом незачем. */
export const BACKFILL_BATCH = 20;

/** Демо пересеивается каждые 30 минут (demo_reset) — индексировать его записи бессмысленно. */
export const BACKFILL_SKIP_GROUPS = ["demo"];

/** Узкая граница к базе: legacy pure test seam; production uses _shared/embedding-drain.ts. */
export interface BackfillStore {
  missing(limit: number): Promise<BackfillEntry[]>;
  save(id: string, embedding: number[]): Promise<void>;
}

export interface BackfillResult {
  filled: number;
  failed: number;
}

/**
 * Один проход. Отказ модели на одной записи не останавливает остальные, но и не глотается:
 * счётчик failed уходит в ответ cron и в лог, чтобы «модель снова лежит» было видно.
 */
export async function backfillMissingEmbeddings(
  store: BackfillStore,
  embed: (text: string, groupId: string | null) => Promise<number[]>,
  limit = BACKFILL_BATCH,
): Promise<BackfillResult> {
  const rows = await store.missing(limit);
  let filled = 0;
  let failed = 0;
  for (const row of rows) {
    const text = backfillText(row);
    if (!text) continue; // пустой записи нечего индексировать — и пытаться каждый час незачем
    try {
      await store.save(row.id, await embed(text, row.group_id));
      filled++;
    } catch (err) {
      failed++;
      console.error(`embedding backfill: запись ${row.id} не проиндексирована:`, err);
    }
  }
  return { filled, failed };
}

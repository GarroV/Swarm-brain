// Фейк supabase-клиента для тестов окончательного удаления встречи (purge.ts, meeting-purge-routes.ts):
// таблицы в памяти и бакеты Storage с вложенными «папками». Поддерживает ровно те вызовы, которыми
// ходит purge.ts: select / eq / in / delete / update / maybeSingle и storage list / remove.
import type { SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2";

type Row = Record<string, unknown>;

export interface FakePurgeDb {
  client: SupabaseClient;
  tables: Record<string, Row[]>;
  /** Бакет → множество путей объектов. */
  buckets: Record<string, Set<string>>;
  /** Журнал побочных действий по порядку: `storage.remove <bucket>` и `<table>.<op>`. */
  log: string[];
  /** Storage.remove падает. */
  failStorageRemove: boolean;
  /** Таблица → текст ошибки на delete/update этой таблицы. */
  failTable: Record<string, string>;
}

export function fakePurgeDb(seed: { tables?: Record<string, Row[]>; files?: Record<string, string[]> }): FakePurgeDb {
  const db: FakePurgeDb = {
    tables: Object.fromEntries(Object.entries(seed.tables ?? {}).map(([t, rows]) => [t, rows.map((r) => ({ ...r }))])),
    buckets: Object.fromEntries(Object.entries(seed.files ?? {}).map(([b, paths]) => [b, new Set(paths)])),
    log: [],
    failStorageRemove: false,
    failTable: {},
    client: null as unknown as SupabaseClient,
  };

  const from = (table: string) => {
    const filters: Array<(r: Row) => boolean> = [];
    let op: "select" | "delete" | "update" = "select";
    let patch: Row = {};

    const run = (): { data: Row[] | null; error: { message: string } | null } => {
      const rows = db.tables[table] ?? [];
      if (op !== "select") {
        db.log.push(`${table}.${op}`);
        if (db.failTable[table]) return { data: null, error: { message: db.failTable[table] } };
      }
      const hit = rows.filter((r) => filters.every((f) => f(r)));
      if (op === "delete") db.tables[table] = rows.filter((r) => !hit.includes(r));
      if (op === "update") hit.forEach((r) => Object.assign(r, patch));
      return { data: hit.map((r) => ({ ...r })), error: null };
    };

    const q: Record<string, unknown> = {
      select: () => q,
      eq: (col: string, v: unknown) => (filters.push((r) => r[col] === v), q),
      in: (col: string, vs: unknown[]) => (filters.push((r) => vs.includes(r[col])), q),
      delete: () => ((op = "delete"), q),
      update: (p: Row) => ((op = "update"), (patch = p), q),
      maybeSingle: () => {
        const r = run();
        return Promise.resolve({ data: r.data?.[0] ?? null, error: r.error });
      },
      then: (ok: (v: unknown) => unknown, bad?: (e: unknown) => unknown) => Promise.resolve(run()).then(ok, bad),
    };
    return q;
  };

  const storage = {
    from: (bucket: string) => ({
      // Как Storage API: непосредственные потомки префикса; папка — запись с id === null.
      list: (prefix: string, opts: { limit?: number; offset?: number } = {}) => {
        const dir = prefix.endsWith("/") ? prefix : `${prefix}/`;
        const seen = new Map<string, boolean>();
        for (const p of db.buckets[bucket] ?? []) {
          if (!p.startsWith(dir)) continue;
          const rest = p.slice(dir.length);
          const slash = rest.indexOf("/");
          if (slash === -1) seen.set(rest, true);
          else if (!seen.has(rest.slice(0, slash))) seen.set(rest.slice(0, slash), false);
        }
        const all = [...seen.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([name, isFile]) => ({
          name,
          id: isFile ? `id-${name}` : null,
        }));
        const offset = opts.offset ?? 0;
        return Promise.resolve({ data: all.slice(offset, offset + (opts.limit ?? 100)), error: null });
      },
      remove: (paths: string[]) => {
        db.log.push(`storage.remove ${bucket}`);
        if (db.failStorageRemove) return Promise.resolve({ error: { message: "remove failed" } });
        paths.forEach((p) => db.buckets[bucket]?.delete(p));
        return Promise.resolve({ error: null });
      },
    }),
  };

  db.client = { from, storage } as unknown as SupabaseClient;
  return db;
}

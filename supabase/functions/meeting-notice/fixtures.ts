import { BOT_PROFILE } from "../_shared/bot-profile.ts";
import type { SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2";
import { ON_BEHALF_OF_HEADER, sha256Hex } from "../_shared/agent-auth.ts";
const BOT_TOKEN = "bot-container-secret";
const HUMAN_TOKEN = "recorder-token-of-a-real-person";
const OWNER = { telegram_id: 111, group_id: "alpha" };
const MEETING = "5f0c6b1e-8a2d-4c3f-9b7e-1d2a3c4b5e6f";
const FOREIGN_WS = "6f0c6b1e-8a2d-4c3f-9b7e-1d2a3c4b5e6f";
const FOREIGN_OWNER = "7f0c6b1e-8a2d-4c3f-9b7e-1d2a3c4b5e6f";
const KEY = "abc123@google.com:2026-09-23";
// Вторая встреча того же владельца в том же воркспейсе: её пропуск бота на MEETING не открывает.
const OWN_OTHER = "8f0c6b1e-8a2d-4c3f-9b7e-1d2a3c4b5e6f";
/** Пропуск бота (T165): токен → встреча, к которой он привязан, или ключ события до заявки. */
const grantToken = (meeting: string | null, key: string | null = null) => `sgr_${meeting ?? "none"}_${key ?? "none"}`;

type Row = Record<string, unknown>;

/** Встречи и журнал — живые таблицы в памяти; личность — как её ищет agent-auth. */
interface Store {
  meetings: Row[];
  meeting_notices: Row[];
  /** Задания календаря: `notice_recipients` — принявшие встречу, которым тоже уходят нотисы бота. */
  meeting_calendar_jobs: Row[];
  /** Что ответит функция резерва. По умолчанию — занять слот с номером 1. */
  reserve?: (args: Row) => { data: unknown; error: { code: string; message: string } | null };
  /** С какими аргументами звали резерв. */
  reserveCalls: Row[];
  /** Участники воркспейсов (`allowed_users`): из них сервер выбирает со-получателей. */
  allowedUsers: Row[];
  /** Какие таблицы записывали (insert/update) — «встречи самостоятельны» проверяется по этому списку. */
  writes: string[];
  /** Ломает чтение участников воркспейса. */
  failAllowedUsersRead?: boolean;
  failPreferenceRead?: boolean;
  /** Ломает чтение задания календаря. */
  failJobsRead?: boolean;
}

function newStore(): Store {
  return {
    meetings: [
      { id: MEETING, title: "Weekly sync", group_id: "alpha", claim_owner: OWNER.telegram_id },
      { id: FOREIGN_WS, title: "Board", group_id: "beta", claim_owner: OWNER.telegram_id },
      { id: FOREIGN_OWNER, title: "Salary review", group_id: "alpha", claim_owner: 222 },
      { id: OWN_OTHER, title: "Another meeting", group_id: "alpha", claim_owner: OWNER.telegram_id },
    ],
    meeting_notices: [],
    meeting_calendar_jobs: [],
    reserveCalls: [],
    allowedUsers: [],
    writes: [],
  };
}

type Filter = (row: Row) => boolean;

/** Минимальный построитель запроса поверх массива: eq/neq/gte, select, insert, update. */
function tableQuery(store: Store, table: "meetings" | "meeting_notices" | "meeting_calendar_jobs") {
  const filters: Filter[] = [];
  let pending: { insert?: Row; update?: Row } = {};
  const rows = () => store[table].filter((r) => filters.every((f) => f(r)));
  const run = () => {
    if (pending.update) {
      for (const r of rows()) Object.assign(r, pending.update);
      return { data: null, error: null };
    }
    return { data: rows().map((r) => ({ ...r })), error: null };
  };
  const q: Record<string, unknown> = {
    select: () => q,
    eq: (c: string, v: unknown) => (filters.push((r) => r[c] === v), q),
    neq: (c: string, v: unknown) => (filters.push((r) => r[c] !== v), q),
    gte: (c: string, v: string) => (filters.push((r) => String(r[c]) >= v), q),
    maybeSingle: () =>
      store.failJobsRead && table === "meeting_calendar_jobs"
        ? Promise.resolve({ data: null, error: { message: "boom" } })
        : Promise.resolve({ data: rows()[0] ?? null, error: null }),
    insert: (row: Row) => ((pending = { insert: row }), store.writes.push(table), q),
    update: (patch: Row) => ((pending = { update: patch }), store.writes.push(table), q),
    single: () => {
      const row = pending.insert!;
      const clash = store.meeting_notices.some((r) =>
        r.status !== "failed" && r.recipient_id === row.recipient_id && r.kind === row.kind &&
        r.attempt === row.attempt && r.meeting_id === row.meeting_id && r.meeting_key === row.meeting_key
      );
      if (clash) return Promise.resolve({ data: null, error: { code: "23505", message: "duplicate key" } });
      const saved = { id: store.meeting_notices.length + 1, sent_at: new Date().toISOString(), ...row };
      store.meeting_notices.push(saved);
      return Promise.resolve({ data: { id: saved.id }, error: null });
    },
    then: (ok: (v: unknown) => unknown, bad: (e: unknown) => unknown) => Promise.resolve().then(run).then(ok, bad),
  };
  return q;
}

/** Поддельная база: личность как в agent-auth, встречи и журнал — из store. */
async function makeSupabase(store: Store = newStore()): Promise<SupabaseClient> {
  const botHash = await sha256Hex(BOT_TOKEN);
  const humanHash = await sha256Hex(HUMAN_TOKEN);
  const agent = {
    id: `${BOT_PROFILE.name}-1`,
    name: BOT_PROFILE.name,
    group_id: "alpha",
    token_hash: botHash,
    token_expires_at: null,
    is_active: true,
  };
  const human = {
    telegram_id: OWNER.telegram_id,
    group_id: OWNER.group_id,
    claude_mcp_token_hash: null,
    claude_mcp_token_expires_at: null,
    recorder_token_hash: humanHash,
    recorder_token_expires_at: null,
    recorder_token_prev_hash: null,
    recorder_token_prev_expires_at: null,
  };
  const client = {
    rpc(fn: string, args: Row) {
      if (fn !== "meeting_notice_reserve") throw new Error(`unexpected rpc ${fn}`);
      store.reserveCalls.push(args);
      if (store.reserve) return Promise.resolve(store.reserve(args));
      const id = store.meeting_notices.length + 1;
      store.meeting_notices.push({ id, status: "sending", ...args });
      return Promise.resolve({ data: { id, attempt: 1 }, error: null });
    },
    from(table: string) {
      if (table === "meetings" || table === "meeting_notices" || table === "meeting_calendar_jobs") {
        return tableQuery(store, table);
      }
      let byToken: string | null = null;
      let byId: number | null = null;
      let byAgentId: string | null = null;
      let groupEq: string | null = null;
      let inIds: number[] | null = null;
      let projection = "";
      const builder: Record<string, unknown> = {
        select: (columns: string) => {
          projection = columns;
          return builder;
        },
        or: (expr: string) => {
          byToken = expr.includes(humanHash) ? humanHash : "other";
          return builder;
        },
        eq: (column: string, value: unknown) => {
          if (column === "token_hash") byToken = String(value);
          if (column === "telegram_id") byId = Number(value);
          if (column === "id") byAgentId = String(value);
          if (column === "group_id") groupEq = String(value);
          return builder;
        },
        in: (_column: string, values: number[]) => {
          inIds = values;
          return builder;
        },
        // Чтение списка участников (`.in`) — единственный запрос к allowed_users, который ждут без maybeSingle.
        then: (ok: (v: unknown) => unknown, bad: (e: unknown) => unknown) =>
          Promise.resolve().then(() => {
            if (store.failAllowedUsersRead) return { data: null, error: { message: "boom" } };
            const rows = store.allowedUsers.filter((u) =>
              (inIds === null || inIds.includes(Number(u.telegram_id))) && (groupEq === null || u.group_id === groupEq)
            );
            return { data: rows, error: null };
          }).then(ok, bad),
        maybeSingle: async () => {
          let data: Row | null = null;
          if (table === "meeting_agent_grants") {
            for (const m of [MEETING, FOREIGN_WS, FOREIGN_OWNER, OWN_OTHER, null]) {
              for (const k of [KEY, null]) {
                const token = grantToken(m, k);
                if (byToken !== await sha256Hex(token)) continue;
                data = {
                  id: `g-${token}`,
                  token_hash: byToken,
                  agent_id: agent.id,
                  group_id: "alpha",
                  telegram_id: OWNER.telegram_id,
                  invite_id: null,
                  calendar_job_id: "job-1",
                  join_url: "https://meet.google.com/abc-defg-hij",
                  calendar_key: k ?? "other@google.com:2026-09-23",
                  title: "Weekly sync (calendar)",
                  meeting_id: m,
                  expires_at: "2099-01-01T00:00:00Z",
                };
              }
            }
          }
          if (table === "service_agents" && byAgentId === agent.id) data = agent;
          if (table === "allowed_users" && byToken === humanHash) data = human;
          if (table === "allowed_users" && byId === OWNER.telegram_id) {
            data = { telegram_id: OWNER.telegram_id, group_id: OWNER.group_id };
          }
          if (table === "allowed_users" && byId !== null) {
            data = store.allowedUsers.find((u) => Number(u.telegram_id) === byId) ?? data;
            if (store.failPreferenceRead && projection === BOT_PROFILE.notifications.consentColumn) {
              return { data: null, error: { message: "boom" } };
            }
          }
          if (table === "service_agents" && byToken === botHash) data = agent;
          return Promise.resolve({ data });
        },
      };
      return builder;
    },
  };
  return client as unknown as SupabaseClient;
}

interface Sent {
  chatId: number;
  text: string;
}

function makeDeps(supabase: SupabaseClient, fail?: string) {
  const sent: Sent[] = [];
  const state = { fail };
  const deps = {
    supabase,
    sendTelegram: (chatId: number, text: string): Promise<void> => {
      if (state.fail !== undefined) return Promise.reject(new Error(state.fail));
      sent.push({ chatId, text });
      return Promise.resolve();
    },
  };
  return { deps, sent, state };
}

function request(body: unknown, opts: { token?: string; onBehalfOf?: number; method?: string } = {}): Request {
  const headers = new Headers({ "Content-Type": "application/json" });
  headers.set("Authorization", `Bearer ${opts.token ?? BOT_TOKEN}`);
  if (opts.onBehalfOf !== undefined) headers.set(ON_BEHALF_OF_HEADER, String(opts.onBehalfOf));
  const method = opts.method ?? "POST";
  return new Request("http://localhost/meeting-notice", {
    method,
    headers,
    ...(method === "GET" ? {} : { body: typeof body === "string" ? body : JSON.stringify(body) }),
  });
}

/** Запрос бота от имени владельца — с пропуском встречи (по умолчанию привязан к MEETING). */
function asBot(body: unknown, grant: string = grantToken(MEETING)): Request {
  return request(body, { token: grant, onBehalfOf: OWNER.telegram_id });
}

async function payload(res: Response): Promise<Record<string, unknown>> {
  return (await res.json()) as Record<string, unknown>;
}

const CO_MEETING = "9f0c6b1e-8a2d-4c3f-9b7e-1d2a3c4b5e6f";

/**
 * Календарное задание встречи MEETING (ключ из пропуска бота — в поддельной базе он «other@google.com:…»): `accepted` — принявшие встречу,
 * которых посчитал meeting-calendar. 222 и 333 — участники воркспейса, -5 — веб без Telegram,
 * 999 — другой воркспейс, 404 — нет в allowed_users.
 */
function withParticipants(store: Store, accepted: number[]): Store {
  store.meeting_calendar_jobs = [{
    group_id: "alpha",
    calendar_key: "other@google.com:2026-09-23",
    notice_recipients: accepted,
  }];
  store.allowedUsers = [
    { telegram_id: OWNER.telegram_id, group_id: "alpha" },
    { telegram_id: 222, group_id: "alpha" },
    { telegram_id: 333, group_id: "alpha" },
    { telegram_id: 999, group_id: "beta" },
  ];
  return store;
}

const chatIds = (sent: Sent[]) => sent.map((m) => m.chatId).sort((a, b) => a - b);

export {
  asBot,
  chatIds,
  CO_MEETING,
  FOREIGN_OWNER,
  FOREIGN_WS,
  grantToken,
  HUMAN_TOKEN,
  KEY,
  makeDeps,
  makeSupabase,
  MEETING,
  newStore,
  OWN_OTHER,
  OWNER,
  payload,
  request,
  withParticipants,
};

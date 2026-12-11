// Общий модуль MCP-токена (Claude Desktop). Единый источник для бота (/setup, /mytoken)
// и swarm-api (веб «Настройки → Claude Desktop»). Функции принимают supabase-клиент.
//
// MCP-токен — для подключения Claude Desktop к базе знаний через swarm-mcp. Отдельный от
// токена рекордера (recorder-token.ts). Живёт 3 месяца и продлевается при использовании
// (MCP_TOKEN_TTL_DAYS, renewMcpToken); swarm-mcp сверяет срок на каждый вызов. Хранится только sha256-хэшем в
// allowed_users.claude_mcp_token_hash. Гасит токен и триггер БД при смене воркспейса/роли.

import type { SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2";
import { type AccessContext, logAccess } from "./access-events.ts";
import { markClientSeen } from "./client-seen.ts";
import { FUNCTIONS_BASE_URL } from "./public-url.ts";
import { SETUP_SCRIPT, sha256Hex } from "./mcp-setup-script.ts";

export const SETUP_URL = `${FUNCTIONS_BASE_URL}/swarm-setup`;

/**
 * Срок жизни личных MCP-токенов (Claude Desktop `smcp_` и мост ChatGPT `smcp_gpt_`): 3 месяца,
 * и каждое использование сдвигает срок на 3 месяца вперёд (решение владельца 11.12.2026). Команда
 * массово ходит в MCP раз в месяц, на отчёты, и 30-дневный токен протухал ровно к ним: молча,
 * с пустым списком инструментов. Работающий клиент не протухает; брошенный умирает через 3 месяца.
 */
export const MCP_TOKEN_TTL_DAYS = 90;
const DAY_MS = 24 * 60 * 60 * 1000;
/** Продлеваем не чаще раза в сутки: токен проверяется на каждом вызове. */
const RENEW_STEP_MS = DAY_MS;

/** Момент истечения токена, выпущенного или использованного в `nowMs`. */
export function mcpTokenExpiry(nowMs: number = Date.now()): string {
  return new Date(nowMs + MCP_TOKEN_TTL_DAYS * DAY_MS).toISOString();
}

export type McpTokenClient = "claude" | "chatgpt";

const TOKEN_COLUMNS: Record<McpTokenClient, { hash: string; expires: string }> = {
  claude: { hash: "claude_mcp_token_hash", expires: "claude_mcp_token_expires_at" },
  chatgpt: { hash: "chatgpt_mcp_token_hash", expires: "chatgpt_mcp_token_expires_at" },
};

/**
 * Скользящее продление после успешной проверки токена. Привязано к хэшу, поэтому
 * перевыпущенный или отозванный токен не продлевается. Ошибка не роняет запрос.
 */
export async function renewMcpToken(
  supabase: SupabaseClient,
  tokenHash: string,
  client: McpTokenClient,
  nowMs: number = Date.now(),
): Promise<void> {
  const col = TOKEN_COLUMNS[client];
  const threshold = new Date(nowMs + MCP_TOKEN_TTL_DAYS * DAY_MS - RENEW_STEP_MS).toISOString();
  try {
    const { error } = await supabase
      .from("allowed_users")
      .update({ [col.expires]: mcpTokenExpiry(nowMs) })
      .eq(col.hash, tokenHash)
      .lt(col.expires, threshold);
    if (error) console.warn(`mcp-token: не удалось продлить токен ${client}: ${error.message}`);
  } catch (e) {
    console.warn(`mcp-token: не удалось продлить токен ${client}: ${e instanceof Error ? e.message : e}`);
  }
}

/** Успешная проверка личного MCP-токена: отметка «клиент жив» (#921) и продление на 3 месяца. */
export async function markMcpTokenUsed(
  supabase: SupabaseClient,
  telegramId: number,
  tokenHash: string,
  client: McpTokenClient,
): Promise<void> {
  await markClientSeen(supabase, telegramId, client === "chatgpt" ? "chatgpt" : "mcp");
  await renewMcpToken(supabase, tokenHash, client);
}

export interface MintedToken {
  token: string;
}

// Минтит новый smcp_-токен на 3 месяца, перезаписывая старый (старый сразу мёртв). null при ошибке.
export async function mintMcpToken(
  supabase: SupabaseClient,
  telegramId: number,
  ctx: AccessContext = { via: "unknown" },
): Promise<MintedToken | null> {
  // Без дефисов: на десктоп-Telegram двойной клик по <code> выделяет «слово» до дефиса.
  const token = "smcp_" + crypto.randomUUID().replaceAll("-", "");
  const hashBuffer = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token));
  const hashHex = Array.from(new Uint8Array(hashBuffer))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
  const { error } = await supabase
    .from("allowed_users")
    .update({ claude_mcp_token_hash: hashHex, claude_mcp_token_expires_at: mcpTokenExpiry() })
    .eq("telegram_id", telegramId);
  if (error) return null;
  await logAccess(supabase, telegramId, "mcp_token_issued", ctx);
  return { token };
}

// Статус MCP-токена: активен ли + срок (expiresAt = null у токена без срока — такие остались только до миграции 20261027120001).
export async function getMcpTokenStatus(
  supabase: SupabaseClient,
  telegramId: number,
): Promise<{ active: boolean; expiresAt: string | null; lastSeenAt: string | null }> {
  const { data } = await supabase
    .from("allowed_users")
    .select("claude_mcp_token_hash, claude_mcp_token_expires_at, mcp_last_seen_at")
    .eq("telegram_id", telegramId)
    .maybeSingle();
  if (!data) return { active: false, expiresAt: null, lastSeenAt: null };
  const row = data as {
    claude_mcp_token_hash: string | null;
    claude_mcp_token_expires_at: string | null;
    mcp_last_seen_at: string | null;
  };
  const active = !!row.claude_mcp_token_hash &&
    (!row.claude_mcp_token_expires_at || Date.parse(row.claude_mcp_token_expires_at) >= Date.now());
  return { active, expiresAt: row.claude_mcp_token_expires_at, lastSeenAt: row.mcp_last_seen_at };
}

export async function hasActiveMcpToken(supabase: SupabaseClient, telegramId: number): Promise<boolean> {
  return (await getMcpTokenStatus(supabase, telegramId)).active;
}

// Однострочник для Терминала с уже вшитым токеном (Claude Desktop + Claude Code). Скрипт качается
// во временный файл и запускается только после сверки SHA-256 (`shasum -a 256 -c`) — слепого
// `curl | bash` нет. Токен — в окружении запуска, а не в аргументах скрипта.
export async function buildSetupOneLiner(token: string): Promise<string> {
  const sha = await sha256Hex(SETUP_SCRIPT);
  return `f=$(mktemp) && curl -fsSL ${SETUP_URL} -o "$f" && echo "${sha}  $f" | shasum -a 256 -c - && ` +
    `SWARM_TOKEN='${token}' bash "$f"; rm -f "$f"`;
}

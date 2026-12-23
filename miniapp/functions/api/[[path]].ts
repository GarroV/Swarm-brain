// Cloudflare Pages Function: прокси /api/* → swarm-api (same-origin для фронта).
// Ключ варианта B+: httpOnly-cookie roj_session недоступна JS и не уходит cross-origin,
// поэтому здесь, на сервере, перекладываем её в Authorization: Bearer при форварде.
//
// Здесь же живёт ПРОДЛЕНИЕ сессии (issue #50): раз в сутки активной работы cookie
// переиздаётся с новым сроком, поэтому человек, который пользуется сервисом, не вылетает
// никогда. Это единственная точка, через которую ходит весь фронт, — другого места, где
// можно поймать «пользователь ещё жив», у нас нет.
import {
  authTimeForRefresh,
  isRenewableSession,
  verifyJWT,
  signJWT,
  shouldRefreshSession,
  SESSION_TTL_SEC,
} from "../_lib/jwt";
import { swarmApiUrl } from "../_lib/api-url";
import { mcpMutationAllowed } from "../_lib/mcp-oauth-proxy";
import { readSessionCookie, sessionCookie } from "../_lib/session-cookie";

type Env = { SWARM_API_URL?: string; WEB_JWT_SECRET?: string };
type Ctx = { request: Request; env: Env };

export async function onRequest(ctx: Ctx): Promise<Response> {
  const { request, env } = ctx;
  if (!mcpMutationAllowed(request)) {
    return Response.json({ error: "same_origin_required" }, { status: 403 });
  }
  const url = new URL(request.url);
  const path = url.pathname.replace(/^\/api\//, "");
  const target = `${swarmApiUrl(env)}/${path}${url.search}`;

  const headers = new Headers(request.headers);
  const { token: sessionToken, miniApp } = readSessionCookie(request.headers.get("Cookie"));
  if (miniApp && !["GET", "HEAD", "OPTIONS"].includes(request.method) && request.headers.get("Origin") !== url.origin) return new Response(null, { status: 403 });
  if (sessionToken) {
    headers.set("Authorization", `Bearer ${sessionToken}`);
  }
  headers.delete("Cookie");
  headers.delete("Host");

  const init: RequestInit & { duplex?: "half" } = {
    method: request.method,
    headers,
    redirect: "manual",
  };
  if (request.method !== "GET" && request.method !== "HEAD") {
    init.body = request.body;
    init.duplex = "half";
  }

  const taskDetail = request.method === "GET" && /^tasks\/[^/]+$/.test(path);
  const incomingId = headers.get("X-Swarm-Request-Id") ?? "";
  const requestId = /^[0-9a-f-]{36}$/.test(incomingId) ? incomingId : crypto.randomUUID();
  if (taskDetail) headers.set("X-Swarm-Request-Id", requestId);
  let res: Response;
  try {
    res = await fetch(target, init);
  } catch (error) {
    if (!taskDetail) throw error;
    console.warn("task-detail", { requestId, stage: "proxy_transport", status: 502 });
    return Response.json({ error: "Upstream unavailable" }, { status: 502, headers: { "X-Swarm-Request-Id": requestId } });
  }
  if (taskDetail && !res.ok) console.warn("task-detail", { requestId, stage: "proxy_response", status: res.status });
  const renewed = await renewSessionCookie(sessionToken, res.status, env.WEB_JWT_SECRET, miniApp);

  // Пересобираем ответ, потому что headers у ответа fetch иммутабельны. Тело передаём
  // потоком как есть — не буферизуем, чтобы не ломать стриминг.
  const out = new Response(res.body, res);
  if (taskDetail) out.headers.set("X-Swarm-Request-Id", requestId);
  stripCors(out.headers);
  if (renewed) out.headers.append("Set-Cookie", renewed);
  return out;
}

// CORS-заголовки апстрима (swarm-api отдаёт `*`) прокси наружу не пропускает: фронт ходит сюда
// со своего же адреса, где CORS не нужен вовсе. За этим адресом сессионная кука — чужим страницам
// здесь разрешать нечего, даже если кто-то потом включит credentials.
export function stripCors(headers: Headers): void {
  for (const name of [...headers.keys()]) {
    if (name.toLowerCase().startsWith("access-control-")) headers.delete(name);
  }
}

// Возвращает готовый Set-Cookie, если сессию пора продлить, иначе null.
// Вынесено отдельно, чтобы решение «продлевать или нет» читалось без прокси-обвязки.
async function renewSessionCookie(
  token: string | null,
  upstreamStatus: number,
  secret: string | undefined,
  miniApp = false,
): Promise<string | null> {
  if (!token || !secret) return null;
  // Апстрим не признал эту сессию — продлевать нечего.
  if (upstreamStatus === 401 || upstreamStatus === 403) return null;

  try {
    const claims = await verifyJWT(token, secret);
    if (!claims) return null; // истёкшая/битая подпись — пусть человек войдёт заново
    if (!isRenewableSession(claims)) return null; // короткий токен, не сессия входа
    // Старый формат переиздаём сразу — так он переезжает на новый при первом же запросе.
    if (!claims.legacy && !shouldRefreshSession(claims.exp, Math.floor(Date.now() / 1000))) return null;
    // Момент входа переносим как был: продление не должно «омолаживать» сессию относительно
    // «выйти везде» (swarm-api сверяет его с allowed_users.sessions_revoked_at).
    // Метка второго шага (палец, #955) переезжает на новую куку: продление не должно её терять.
    const fresh = await signJWT(
      { telegram_id: claims.telegram_id, auth_time: authTimeForRefresh(claims), second_step: claims.secondStep },
      secret,
    );
    return sessionCookie(fresh, SESSION_TTL_SEC, miniApp);
  } catch {
    // Продление — удобство, а не авторизация: сбой крипты не должен ронять запрос к API.
    // Худшее следствие — сессия доживёт до своего срока и попросит войти заново.
    return null;
  }
}

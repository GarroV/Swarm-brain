import { readCookie } from "./oauth-state";

export function readSessionCookie(cookie: string | null): { token: string | null; miniApp: boolean } {
  const miniApp = readCookie(cookie, "roj_miniapp_session");
  return miniApp ? { token: miniApp, miniApp: true } : { token: readCookie(cookie, "roj_session"), miniApp: false };
}

export function sessionCookie(token: string, maxAge: number, miniApp = false): string {
  const name = miniApp ? "roj_miniapp_session" : "roj_session";
  const mode = miniApp ? "SameSite=None; Partitioned" : "SameSite=Lax";
  return `${name}=${token}; HttpOnly; Secure; ${mode}; Path=/; Max-Age=${maxAge}`;
}

const enc = new TextEncoder();
export const MINIAPP_AUTH_MAX_AGE = 300;

async function hmac(key: Uint8Array<ArrayBuffer>, value: string): Promise<Uint8Array<ArrayBuffer>> {
  const cryptoKey = await crypto.subtle.importKey("raw", key, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return new Uint8Array(await crypto.subtle.sign("HMAC", cryptoKey, enc.encode(value)));
}

/** Telegram's signed launch data; never trust initDataUnsafe or a caller-supplied user id. */
export async function verifyMiniAppData(
  raw: string,
  botToken: string,
  now = Math.floor(Date.now() / 1000),
  allowExpired = false,
): Promise<{ telegramId: number; authTime: number } | null> {
  if (!raw || raw.length > 16384 || !botToken) return null;
  const params = new URLSearchParams(raw);
  if (new Set(params.keys()).size !== [...params.keys()].length) return null;
  const hash = params.get("hash") ?? "";
  if (!/^[a-f0-9]{64}$/.test(hash)) return null;
  params.delete("hash");
  const check = [...params.entries()].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)
    .map(([key, value]) => `${key}=${value}`).join("\n");
  const secret = await hmac(enc.encode("WebAppData"), botToken);
  const expected = await hmac(secret, check);
  let diff = 0;
  for (let i = 0; i < expected.length; i++) diff |= expected[i] ^ parseInt(hash.slice(i * 2, i * 2 + 2), 16);
  if (diff !== 0) return null;
  const authTime = Number(params.get("auth_date"));
  if (
    !Number.isSafeInteger(authTime) || authTime <= 0 || authTime > now + 30 ||
    (!allowExpired && now - authTime > MINIAPP_AUTH_MAX_AGE)
  ) return null;
  try {
    const user = JSON.parse(params.get("user") ?? "null");
    if (!user || user.is_bot || !Number.isSafeInteger(user.id) || user.id <= 0) return null;
    return { telegramId: user.id, authTime };
  } catch {
    return null;
  }
}

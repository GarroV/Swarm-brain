// Шифрование секретов пространств: AES-256-GCM на Web Crypto, без зависимостей.
//
// Ключ шифрования — секрет сервера WORKSPACE_SECRETS_KEY (base64 от 32 байт), в базе его нет:
// утечка таблицы `workspace_secrets` сама по себе ключи не раскрывает. AAD (`<group_id>:<kind>`)
// привязывает шифротекст к пространству — строка, перенесённая в другое пространство или
// подменённая, не расшифруется. Нет или кривой ключ шифрования — бросаем понятную ошибку,
// а не возвращаем null: тихий пропуск выглядел бы как «секрета нет».

export type SealedSecret = { ciphertext: string; iv: string };

const KEY_ENV = "WORKSPACE_SECRETS_KEY";
const KEY_BYTES = 32;
const IV_BYTES = 12;

function fromBase64(b64: string): Uint8Array<ArrayBuffer> {
  const bin = atob(b64);
  const out = new Uint8Array(new ArrayBuffer(bin.length));
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function toBase64(bytes: Uint8Array): string {
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin);
}

function importKey(envName: string = KEY_ENV): Promise<CryptoKey> {
  const raw = Deno.env.get(envName);
  if (!raw) return Promise.reject(new Error(`${envName} не задан: секреты пространств не зашифровать и не прочитать`));
  let bytes: Uint8Array<ArrayBuffer>;
  try {
    bytes = fromBase64(raw.trim());
  } catch {
    return Promise.reject(new Error(`${envName} не base64`));
  }
  if (bytes.length !== KEY_BYTES) {
    return Promise.reject(new Error(`${envName} должен быть base64 от ${KEY_BYTES} байт (сейчас ${bytes.length})`));
  }
  return crypto.subtle.importKey("raw", bytes, "AES-GCM", false, ["encrypt", "decrypt"]);
}

// ── Версии ключа (ротация, GarroV/backlog#1524) ───────────────────────────────────────────────
// Версия 1 — прежний `WORKSPACE_SECRETS_KEY`, он не меняется никогда: им по-прежнему шифруются
// ключи интеграций людей (`integration-keys.ts`, без версии в строке). Новые версии — отдельные
// секреты `WORKSPACE_SECRETS_KEY_V2`, `_V3`…, активная версия для НОВЫХ записей — `WORKSPACE_SECRETS_KEY_ACTIVE`
// (по умолчанию 1: пока не задана, поведение ровно прежнее). Строка несёт свою версию, поэтому
// после смены активной версии старые строки читаются своим ключом и перешифровываются при обращении.

const ACTIVE_ENV = "WORKSPACE_SECRETS_KEY_ACTIVE";
const MAX_KEY_VERSION = 1000;

/** Секрет с версией ключа, которым он зашифрован (колонка `key_version`; нет значения = 1). */
export type VersionedSecret = SealedSecret & { key_version: number };

/** Версия ключа для новых записей. Негодное значение — ошибка, а не тихий возврат на версию 1. */
export function activeKeyVersion(): number {
  const raw = (Deno.env.get(ACTIVE_ENV) ?? "").trim();
  if (raw === "") return 1;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1 || n > MAX_KEY_VERSION) {
    throw new Error(`${ACTIVE_ENV} должен быть целым от 1 до ${MAX_KEY_VERSION} (сейчас ${JSON.stringify(raw)})`);
  }
  return n;
}

const keyEnvFor = (version: number): string => (version === 1 ? KEY_ENV : `${KEY_ENV}_V${version}`);

/** Зашифровать активной версией ключа; версия возвращается для записи в строку. */
export async function sealSecretVersioned(plain: string, aad: string): Promise<VersionedSecret> {
  const version = activeKeyVersion();
  const sealed = await sealWith(await importKey(keyEnvFor(version)), plain, aad);
  return { ...sealed, key_version: version };
}

/** Расшифровать ключом той версии, что записана в строке (нет значения — версия 1). */
export function openSecretVersioned(
  sealed: SealedSecret & { key_version?: number | null },
  aad: string,
): Promise<string> {
  const version = sealed.key_version ?? 1;
  if (!Number.isInteger(version) || version < 1) return Promise.reject(new Error("секрет: негодная версия ключа"));
  return openWith(importKey(keyEnvFor(version)), sealed, aad);
}

/** Задан ли годный ключ шифрования (base64 от 32 байт). Без него секреты пространств недоступны. */
export function secretsKeyConfigured(): boolean {
  let raw: string | undefined;
  try {
    raw = Deno.env.get(keyEnvFor(activeKeyVersion()));
  } catch {
    return false;
  }
  if (!raw) return false;
  try {
    return fromBase64(raw.trim()).length === KEY_BYTES;
  } catch {
    return false;
  }
}

async function sealWith(key: CryptoKey, plain: string, aad: string): Promise<SealedSecret> {
  const iv = crypto.getRandomValues(new Uint8Array(IV_BYTES));
  const enc = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv, additionalData: new TextEncoder().encode(aad) },
    key,
    new TextEncoder().encode(plain),
  );
  return { ciphertext: toBase64(new Uint8Array(enc)), iv: toBase64(iv) };
}

async function openWith(keyPromise: Promise<CryptoKey>, sealed: SealedSecret, aad: string): Promise<string> {
  const key = await keyPromise;
  try {
    const dec = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: fromBase64(sealed.iv), additionalData: new TextEncoder().encode(aad) },
      key,
      fromBase64(sealed.ciphertext),
    );
    return new TextDecoder().decode(dec);
  } catch {
    throw new Error("секрет не расшифровывается: шифротекст повреждён, подменён или ключ шифрования сменился");
  }
}

/** Зашифровать `plain` ключом версии 1 (`WORKSPACE_SECRETS_KEY`); `aad` = `<group_id>:<kind>`. Версий нет — ключи интеграций. */
export async function sealSecret(plain: string, aad: string): Promise<SealedSecret> {
  return await sealWith(await importKey(), plain, aad);
}

/** Расшифровать ключом версии 1. Подмена шифротекста/iv или чужой `aad` — ошибка, не пустое значение. */
export function openSecret(sealed: SealedSecret, aad: string): Promise<string> {
  return openWith(importKey(), sealed, aad);
}

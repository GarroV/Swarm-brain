// Сторож серверных текстов (этап 7 плана GarroV/backlog#1527): в логике нет сравнений с кодом
// языка и закрытых перечислений языков вне реестра (`i18n/locales/index.ts`). Добавление словаря
// не должно требовать правки логики; такое сравнение — ровно то место, где она понадобится.
// Старые места перечислены ниже явно; список только сокращается — перенесённое из него убирается.
import { assert, assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { fromFileUrl } from "https://deno.land/std@0.224.0/path/mod.ts";

const ROOT = fromFileUrl(new URL("../../", import.meta.url));

/** Код языка в сравнении или закрытый тип «ru | en». */
const LANG_LITERAL = new RegExp(
  [
    String.raw`(?:===?|!==?)\s*["'](?:ru|en)["']`,
    String.raw`["'](?:ru|en)["']\s*(?:===?|!==?)`,
    String.raw`["']ru["']\s*\|\s*["']en["']`,
    String.raw`["']en["']\s*\|\s*["']ru["']`,
    // Тег Intl вписан в код: формат человеку идёт через intlTag()/serverLocale() реестра.
    String.raw`["']ru-RU["']`,
  ].join("|"),
  "g",
);

/**
 * Не тексты человеку, а язык содержания встречи/распознавания речи (этап 5 плана): подсказка
 * распознавателю `auto | ru | en` — отдельная сущность, словарь интерфейса к ней не относится.
 */
const CONTENT_LANGUAGE_FILES = ["_shared/stt-reserve.ts"];

/** Долг: файл → сколько мест. Перенос на словари уменьшает число; новых записей не добавлять. */
const LEGACY: Readonly<Record<string, number>> = {
  "_shared/calendar-missed.ts": 1,
  // Монолиты из реестра размера исходников: не имеют права вырасти даже на строку импорта
  // `serverLocale()`. Переносятся вместе с выносом кода из файла.
  "swarm-api/index.ts": 5,
  "swarm-bot/handlers/granola.ts": 6,
  "swarm-bot/handlers/knowledge.ts": 1,
  "swarm-bot/handlers/meetings.ts": 4,
  "swarm-bot/index.ts": 2,
  "swarm-bot/tasks/handlers.ts": 4,
  "swarm-mcp/index.ts": 5,
};

/** Число мест с языком-литералом в исходнике; комментарии не считаются. Чистая функция. */
export function languageLiteralHits(src: string): number {
  const code = src.split("\n").filter((line) => !line.trim().startsWith("//")).join("\n");
  return code.match(LANG_LITERAL)?.length ?? 0;
}

async function listCode(dir = ""): Promise<string[]> {
  const out: string[] = [];
  for await (const entry of Deno.readDir(`${ROOT}${dir}`)) {
    const path = `${dir}${entry.name}`;
    if (entry.isDirectory) out.push(...await listCode(`${path}/`));
    else if (entry.name.endsWith(".ts") && !/\.(test|db\.test)\.ts$/.test(entry.name)) out.push(path);
  }
  return out.sort();
}

Deno.test("БЛОКИРУЮЩИЙ: в серверной логике нет новых сравнений с кодом языка и закрытых перечислений", async () => {
  const files = (await listCode()).filter((p) => !p.startsWith("_shared/i18n/") && !CONTENT_LANGUAGE_FILES.includes(p));
  assert(files.includes("_shared/notices.ts"), "обход не видит серверный код — проверка пустая");
  const found: Record<string, number> = {};
  for (const path of files) {
    const hits = languageLiteralHits(await Deno.readTextFile(`${ROOT}${path}`));
    if (hits > 0) found[path] = hits;
  }
  assertEquals(
    found,
    LEGACY,
    'язык — данные реестра (_shared/i18n/): вместо `lang === "ru"` берите словарь и t(); ' +
      "перенесли старое место — уменьшите LEGACY",
  );
});

Deno.test("сторож краснеет на сравнении с кодом языка и на закрытом перечислении", () => {
  assertEquals(languageLiteralHits('const a = lang === "ru" ? 1 : 2;'), 1);
  assertEquals(languageLiteralHits("if ('en' !== lang) return;"), 1);
  assertEquals(languageLiteralHits('type L = "ru" | "en";'), 1);
  assertEquals(languageLiteralHits('type L = "en" | "ru";'), 1);
  assertEquals(languageLiteralHits('d.toLocaleDateString("ru-RU")'), 1);
  assertEquals(languageLiteralHits('// lang === "ru" — в комментарии не считается'), 0);
  assertEquals(languageLiteralHits('const x = t(lang, "notice.captcha");'), 0);
});

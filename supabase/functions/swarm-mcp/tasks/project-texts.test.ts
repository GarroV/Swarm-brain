import { assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { PROJECT_TEXTS } from "./project-texts.ts";

// Тексты archive-проекта перенесены в словари без правки формулировок: эталон снят до переноса.
Deno.test("БЛОКИРУЮЩИЙ: тексты archive-проекта en/ru не изменились после переноса в словари", async () => {
  const golden = JSON.parse(await Deno.readTextFile(new URL("./project-texts.golden.json", import.meta.url)));
  assertEquals({ en: PROJECT_TEXTS.en, ru: PROJECT_TEXTS.ru }, golden.project);
});

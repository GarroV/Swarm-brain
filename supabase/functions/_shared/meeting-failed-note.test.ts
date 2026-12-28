import { assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { meetingFailedNote } from "./meeting-processor.ts";

Deno.test("meetingFailedNote: с названием — в кавычках, HTML экранирован", () => {
  assertEquals(
    meetingFailedNote("Синк <CEE> & World"),
    "⚠️ Не удалось расшифровать запись встречи «Синк &lt;CEE&gt; &amp; World». Запись сохранена, мы обработаем её повторно — перезаписывать не нужно.",
  );
});

Deno.test("meetingFailedNote: без названия — без пустых кавычек", () => {
  for (const t of [null, undefined, "", "   "]) {
    assertEquals(
      meetingFailedNote(t),
      "⚠️ Не удалось расшифровать запись встречи. Запись сохранена, мы обработаем её повторно — перезаписывать не нужно.",
    );
  }
});

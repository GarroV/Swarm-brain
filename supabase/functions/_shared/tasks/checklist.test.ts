// Тесты разбора чеклиста (backlog#1420). Запуск: deno test -A --no-check supabase/functions/_shared/tasks/checklist.test.ts
import { assertEquals, assertThrows } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { CHECKLIST_MAX, CHECKLIST_TITLE_MAX, parseChecklist } from "./checklist.ts";

const item = (id: string, extra: Record<string, unknown> = {}) => ({ id, title: `пункт ${id}`, ...extra });

Deno.test("parseChecklist: нет поля — пустой список", () => {
  assertEquals(parseChecklist(undefined), []);
  assertEquals(parseChecklist(null), []);
});

Deno.test("parseChecklist: пункт принимается, done по умолчанию false, срок по умолчанию null", () => {
  assertEquals(parseChecklist([item("a")]), [{ id: "a", title: "пункт a", done: false, due_date: null }]);
  assertEquals(parseChecklist([item("a", { done: true, due_date: "2026-12-31" })]), [
    { id: "a", title: "пункт a", done: true, due_date: "2026-12-31" },
  ]);
  assertEquals(parseChecklist([item("a", { due_date: "" })])[0].due_date, null);
});

Deno.test("parseChecklist: пустое название — пункт тихо отбрасывается, порядок сохраняется", () => {
  const r = parseChecklist([item("a"), { id: "b", title: "   " }, item("c")]);
  assertEquals(r.map((x) => x.id), ["a", "c"]);
});

Deno.test("parseChecklist: длинное название режется, пункт не теряется", () => {
  const r = parseChecklist([{ id: "a", title: "я".repeat(CHECKLIST_TITLE_MAX + 50) }]);
  assertEquals(r[0].title.length, CHECKLIST_TITLE_MAX);
});

Deno.test("parseChecklist: негодное — отказ с номером пункта", () => {
  assertThrows(() => parseChecklist("x"), Error, "списком");
  assertThrows(() => parseChecklist([item("a"), 5]), Error, "Пункт 2");
  assertThrows(() => parseChecklist([{ title: "без id" }]), Error, "Пункт 1");
  assertThrows(() => parseChecklist([item("bad id!")]), Error, "id");
  assertThrows(() => parseChecklist([item("a"), item("a")]), Error, "уже есть");
  assertThrows(() => parseChecklist([item("a", { done: "yes" })]), Error, "done");
  assertThrows(() => parseChecklist([item("a", { due_date: "31.12.2026" })]), Error, "ГГГГ-ММ-ДД");
  assertThrows(() => parseChecklist([item("a", { due_date: "2026-02-30" })]), Error, "ГГГГ-ММ-ДД");
});

Deno.test("parseChecklist: лимит пунктов", () => {
  const many = Array.from({ length: CHECKLIST_MAX + 1 }, (_, i) => item(`i${i}`));
  assertThrows(() => parseChecklist(many), Error, "Слишком много");
  assertEquals(parseChecklist(many.slice(0, CHECKLIST_MAX)).length, CHECKLIST_MAX);
});

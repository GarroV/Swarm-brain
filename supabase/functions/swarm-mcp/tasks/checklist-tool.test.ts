import { assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { checklistFromArgs, checklistLine } from "./checklist-tool.ts";

Deno.test("checklistFromArgs: пунктам без id выдаются уникальные id, прежние id сохраняются", () => {
  const r = checklistFromArgs([{ title: "a" }, { title: "b", done: true, due_date: "2026-12-31" }, {
    id: "keep",
    title: "c",
  }]);
  if (!r.ok) throw new Error(r.error);
  assertEquals(r.items.length, 3);
  assertEquals(new Set(r.items.map((i) => i.id)).size, 3);
  assertEquals(r.items[2].id, "keep");
  assertEquals([r.items[1].done, r.items[1].due_date], [true, "2026-12-31"]);
});

Deno.test("checklistFromArgs: негодное — ошибка текстом, а не исключение", () => {
  assertEquals(checklistFromArgs("x").ok, false);
  const bad = checklistFromArgs([{ title: "a", due_date: "завтра" }]);
  assertEquals(bad.ok, false);
  assertEquals(checklistFromArgs([]).ok, true);
});

Deno.test("checklistLine: считает сделанные из всех названных; пусто без пунктов", () => {
  assertEquals(checklistLine([]), "");
  assertEquals(checklistLine(undefined), "");
  assertEquals(
    checklistLine([{ title: "a", done: true }, { title: "b", done: false }, { title: " ", done: true }]),
    " | чеклист: 1 из 2",
  );
});

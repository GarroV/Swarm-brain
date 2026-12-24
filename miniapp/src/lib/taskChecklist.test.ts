import { assertEquals } from "@std/assert";
import { addItem, CHECKLIST_MAX, isOverdue, patchItem, progress, removeItem } from "@/lib/taskChecklist";
import type { ChecklistItem } from "@/types";

const it = (id: string, extra: Partial<ChecklistItem> = {}): ChecklistItem => ({
  id, title: `пункт ${id}`, done: false, due_date: null, ...extra,
});

Deno.test("операции не меняют исходный список", () => {
  const src = [it("a")];
  const added = addItem(src, "b");
  assertEquals(src.length, 1);
  assertEquals(added.map((x) => x.id), ["a", "b"]);
  assertEquals(patchItem(src, "a", { done: true })[0].done, true);
  assertEquals(src[0].done, false);
  assertEquals(removeItem(src, "a"), []);
  assertEquals(src.length, 1);
});

Deno.test("лимит пунктов не превышается", () => {
  const full = Array.from({ length: CHECKLIST_MAX }, (_, i) => it(`i${i}`));
  assertEquals(addItem(full, "extra").length, CHECKLIST_MAX);
});

Deno.test("progress не считает пункты без названия", () => {
  assertEquals(progress([it("a", { done: true }), it("b"), it("c", { title: "  " })]), { done: 1, total: 2 });
});

Deno.test("isOverdue: просрочен только несделанный пункт с прошедшим сроком", () => {
  assertEquals(isOverdue(it("a", { due_date: "2026-01-01" }), "2026-01-02"), true);
  assertEquals(isOverdue(it("a", { due_date: "2026-01-02" }), "2026-01-02"), false);
  assertEquals(isOverdue(it("a", { due_date: "2026-01-01", done: true }), "2026-01-02"), false);
  assertEquals(isOverdue(it("a"), "2026-01-02"), false);
});

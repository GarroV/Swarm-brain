import { assertEquals, assertThrows } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { parseListFields } from "./list-fields.ts";

Deno.test("parseListFields: не присланное поле не попадает в результат (PATCH не затрёт)", () => {
  assertEquals(parseListFields({ title: "x" }), {});
  assertEquals(parseListFields({ links: [] }), { links: [] });
  assertEquals(parseListFields({ checklist: [{ id: "a", title: "t" }] }), {
    checklist: [{ id: "a", title: "t", done: false, due_date: null }],
  });
});

Deno.test("parseListFields: негодный чеклист и негодная ссылка бросают", () => {
  assertThrows(() => parseListFields({ checklist: "x" }), Error, "списком");
  assertThrows(() => parseListFields({ links: ["javascript:alert(1)"] }), Error, "http");
});

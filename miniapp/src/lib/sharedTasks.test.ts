import { assertEquals } from "@std/assert";
import { matchesLens } from "./smartLists.ts";
import type { Task } from "../types.ts";

Deno.test("shared tasks stay visible in each member's personal view", () => {
  const common = { assignee_telegram_ids: [], created_by_telegram_id: 1 } as unknown as Task;
  for (const telegram_id of [1, 2]) {
    for (const lens of ["mine", "team", "all"] as const) {
      assertEquals(matchesLens(common, lens, { telegram_id }), true);
    }
  }
});

Deno.test("personal view does not include tasks assigned only to another member", () => {
  const assigned = { assignee_telegram_ids: [1] } as unknown as Task;
  assertEquals(matchesLens(assigned, "mine", { telegram_id: 1 }), true);
  assertEquals(matchesLens(assigned, "mine", { telegram_id: 2 }), false);
  assertEquals(matchesLens(assigned, "all", { telegram_id: 2 }), false);
  assertEquals(matchesLens(assigned, "team", { telegram_id: 1 }), false);
});

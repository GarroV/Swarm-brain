import { fromFileUrl } from "@std/path";
import { assertEquals, assertMatch, assertRejects } from "@std/assert";
import {
  isFullTask,
  loadTaskDetail,
  TaskHydrationError,
} from "./taskHydration.ts";

Deno.test("task detail: full DTO, bounded transient retry, permanent failure and cancellation", async () => {
  const warn = console.warn;
  console.warn = () => {};
  try {
    const id = "synthetic";
    const full = { id, description: "preserved description" };
    const controller = new AbortController();
    const signal = controller.signal;
    assertEquals(isFullTask(null, id), false);
    assertEquals(isFullTask({ id }, id), false);
    assertEquals(isFullTask({ ...full, id: "other" }, id), false);
    assertEquals(isFullTask({ id, description: null }, id), true);
    assertEquals(
      (await loadTaskDetail(id, () => Promise.resolve(full), signal))
        .description,
      full.description,
    );
    const dtoError = await assertRejects(
      () => loadTaskDetail(id, () => Promise.resolve({ id }), signal),
      TaskHydrationError,
    );
    assertEquals(dtoError.code, "invalid_detail");
    for (
      const failure of [
        new TypeError("synthetic"),
        Object.assign(new Error(), { status: 503 }),
      ]
    ) {
      let calls = 0;
      const loaded = await loadTaskDetail(
        id,
        () => ++calls === 1 ? Promise.reject(failure) : Promise.resolve(full),
        signal,
      );
      assertEquals(loaded.description, full.description);
      assertEquals(calls, 2);
    }
    for (const status of [401, 403, 404, 503]) {
      let calls = 0;
      const error = await assertRejects(() =>
        loadTaskDetail(id, () => {
          calls++;
          return Promise.reject({ status });
        }, signal), TaskHydrationError);
      assertEquals(error.status, status);
      assertEquals(calls, status === 503 ? 2 : 1);
    }
    controller.abort();
    let calls = 0;
    await assertRejects(() =>
      loadTaskDetail(id, () => {
        calls++;
        return Promise.resolve(full);
      }, signal), DOMException);
    assertEquals(calls, 0);
  } finally {
    console.warn = warn;
  }
});

Deno.test("task detail: real endpoint integration remains mandatory in an isolated runtime", async () => {
  // The full legacy router/API import graph is a different coverage population.
  // Run all original endpoint assertions; any child failure fails this required test.
  const env = Deno.env.toObject();
  env.NO_COLOR = "1";
  delete env.DENO_COVERAGE_DIR; // Deno propagates --coverage to child processes via this variable.
  const result = await new Deno.Command(Deno.execPath(), {
    args: [
      "test",
      "-A",
      "--no-check",
      "--config",
      fromFileUrl(new URL("../../../deno.json", import.meta.url)),
      new URL(
        "../../../scripts/fixtures/task-detail-hydration.ts",
        import.meta.url,
      ).pathname,
    ],
    clearEnv: true,
    env,
    stdout: "piped",
    stderr: "piped",
  }).output();
  assertMatch(
    new TextDecoder().decode(result.stdout),
    /\b1 passed \| 0 failed\b/,
  );
  assertEquals(
    result.code,
    0,
    new TextDecoder().decode(result.stdout) +
      new TextDecoder().decode(result.stderr),
  );
});

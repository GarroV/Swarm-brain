import { assert, assertEquals, assertRejects } from "@std/assert";
import { type AnthropicMessage, anthropicRequest, normalizedAnthropic } from "./anthropic-messages.ts";
import { textFetch } from "./text-fetch.ts";
import { costUsd, parseUsage } from "./model-usage.ts";
import { TextProviderError } from "./text-provider.ts";
import { parseExtractorReply } from "./task-extract.ts";
import type { KeyHandle } from "./workspace-keys.ts";
const model = "claude-haiku-5-5";
const key: KeyHandle = {
  key: "legacy-unused",
  groupId: "synthetic",
  noteResponse: async () => {},
  noteError: async () => {},
  textConfig: () => Promise.resolve({ provider: "anthropic", model, key: "synthetic-secret", source: "workspace" }),
};
const reply = (patch: Partial<AnthropicMessage> = {}): AnthropicMessage => ({
  model,
  stop_reason: "end_turn",
  content: [{ type: "text", text: "[]" }],
  usage: { input_tokens: 100, output_tokens: 20, cache_read_input_tokens: 50 },
  ...patch,
});
const init = {
  method: "POST",
  body: JSON.stringify({
    model: "gpt-4o-mini",
    messages: [{ role: "system", content: "instructions" }, { role: "user", content: "synthetic" }],
    max_tokens: 100,
  }),
};
Deno.test("native Messages request: system/content/model/max_tokens/tools/vision/schema", () => {
  const body = anthropicRequest({
    messages: [{ role: "system", content: "rules" }, {
      role: "user",
      content: [{ type: "image_url", image_url: { url: "data:image/png;base64,AA==" } }, {
        type: "text",
        text: "read",
      }],
    }],
    tools: [{ type: "function", function: { name: "search", parameters: { type: "object" } } }],
    tool_choice: "required",
    response_format: { type: "json_schema", json_schema: { schema: { type: "object" } } },
    max_tokens: 123,
  }, model);
  assertEquals(body.model, model);
  assertEquals(body.max_tokens, 123);
  assertEquals(body.tool_choice, { type: "any" });
  assertEquals(body.output_config, { format: { type: "json_schema", schema: { type: "object" } } });
  assertEquals((body.messages as Array<{ content: unknown[] }>)[0].content[0], {
    type: "image",
    source: { type: "base64", media_type: "image/png", data: "AA==" },
  });
  const history = anthropicRequest({
    messages: [{
      role: "assistant",
      content: null,
      tool_calls: [{ id: "tool1", function: { name: "search", arguments: '{"q":"x"}' } }],
    }, { role: "tool", tool_call_id: "tool1", content: "found" }],
  }, model);
  assert(JSON.stringify(history).includes("tool_result"));
  assert(JSON.stringify(history).includes("tool_use"));
});
Deno.test("realistic Anthropic wire and usage retain domain validation", async () => {
  let calls = 0;
  let accounted = 0;
  const res = await textFetch(key, "https://api.openai.com/v1/chat/completions", init, {
    service: "openai",
    timeoutMs: 1000,
    fetchFn: ((url, req) => {
      calls++;
      assertEquals(url, "https://api.anthropic.com/v1/messages");
      assertEquals(req?.redirect, "error");
      const headers = new Headers(req?.headers);
      assertEquals(headers.get("x-api-key"), "synthetic-secret");
      assertEquals(headers.get("anthropic-version"), "2023-06-01");
      assertEquals(headers.get("Authorization"), null);
      const body = JSON.parse(String(req?.body));
      assertEquals(body.model, model);
      assert(!("response_format" in body));
      assert(!("stream_options" in body));
      return Promise.resolve(Response.json(reply()));
    }) as typeof fetch,
    recordUsageFn: async (url, _init, response, label) => {
      accounted++;
      assertEquals(url, "https://api.anthropic.com/v1/messages");
      assertEquals(label?.provider, "anthropic");
      assertEquals(parseUsage("chat", await response.clone().json()).promptTokens, 150);
    },
  });
  assertEquals(parseExtractorReply(await res.json(), "2026-12-28"), { ok: true, tasks: [] });
  assertEquals(calls, 1);
  assertEquals(accounted, 1);
  assertEquals(
    parseExtractorReply(
      normalizedAnthropic(reply({ content: [{ type: "text", text: '{"unexpected":true}' }] })),
      "2026-12-28",
    ),
    { ok: false, reason: "malformed" },
  );
});
Deno.test("auth/quota/limit/refusal/truncation fail without OpenAI fallback or raw errors", async () => {
  for (const status of [401, 429, 529]) {
    let count = 0;
    const res = await textFetch(key, "unused", init, {
      service: "openai",
      timeoutMs: 1000,
      fetchFn: (() => {
        count++;
        return Promise.resolve(
          Response.json({ error: { message: "synthetic-secret", type: "authentication_error" } }, { status }),
        );
      }) as typeof fetch,
    });
    assertEquals(res.status, status);
    assertEquals(count, 1);
    assert(!(await res.text()).includes("synthetic-secret"));
  }
  for (const stop_reason of ["max_tokens", "refusal"]) {
    const res = await textFetch(key, "unused", init, {
      service: "openai",
      timeoutMs: 1000,
      fetchFn: (() => Promise.resolve(Response.json(reply({ stop_reason })))) as typeof fetch,
      recordUsageFn: async () => {},
    });
    assert(!res.ok);
    await res.body?.cancel();
  }
  await assertRejects(
    () =>
      textFetch({ ...key, textConfig: () => Promise.reject(new TextProviderError("key_missing")) }, "unused", init, {
        service: "openai",
        timeoutMs: 1000,
        fetchFn: (() => {
          throw new Error("must not fetch");
        }) as typeof fetch,
      }),
    TextProviderError,
    "key_missing",
  );
});
Deno.test("legacy OpenAI request remains intact", async () => {
  const res = await textFetch("legacy-key", "https://api.openai.com/v1/chat/completions", init, {
    service: "openai",
    timeoutMs: 1000,
    fetchFn: ((url, req) => {
      assertEquals(url, "https://api.openai.com/v1/chat/completions");
      assertEquals(req?.body, init.body);
      return Promise.resolve(Response.json({ choices: [] }));
    }) as typeof fetch,
    recordUsageFn: async () => {},
  });
  await res.body?.cancel();
});
Deno.test("Anthropic usage tier includes cache reads; unknown/write price remains null", () => {
  const usage = parseUsage("chat", reply());
  assertEquals(usage.promptTokens, 150);
  assertEquals(usage.cachedTokens, 50);
  assertEquals(costUsd({ ...usage, kind: "chat" }), 0.000021);
  assertEquals(costUsd({ model, kind: "chat", promptTokens: 100001, completionTokens: 1 }), 0.050003);
  assertEquals(costUsd({ model: "claude-custom", kind: "chat", promptTokens: 100 }), null);
  assertEquals(costUsd({ model, kind: "chat", promptTokens: 100, cacheCreationTokens: 10 }), null);
});

Deno.test("reserve policy: successful/invalid/streaming primary never calls reserve; quota/network calls once", async () => {
  for (const status of [200, 400, 403, 429, 503, 0]) {
    const calls: string[] = [];
    const handle: KeyHandle = {
      ...key,
      textConfig: () => Promise.resolve(null),
      reserveEnabled: () => Promise.resolve(true),
      reserveConfig: key.textConfig,
    };
    const res = await textFetch(handle, "https://api.openai.com/v1/chat/completions", init, {
      service: "openai",
      timeoutMs: 1000,
      attempts: 4,
      fetchFn: ((url) => {
        calls.push(String(url));
        if (String(url).includes("anthropic")) return Promise.resolve(Response.json(reply()));
        if (status === 0) return Promise.reject(new TypeError("synthetic network failure"));
        return Promise.resolve(Response.json(
          status === 200
            ? { choices: [{ message: { content: "primary" } }] }
            : { error: { code: "project_spend_limit_exceeded" } },
          { status },
        ));
      }) as typeof fetch,
      recordUsageFn: async () => {},
    });
    assertEquals(calls.length, status === 0 || status === 429 || status === 503 ? 2 : 1);
    assertEquals(
      calls.filter((u) => u.includes("anthropic")).length,
      status === 0 || status === 429 || status === 503 ? 1 : 0,
    );
    await res.body?.cancel();
  }
  let calls = 0;
  const handle: KeyHandle = {
    ...key,
    textConfig: () => Promise.resolve(null),
    reserveEnabled: () => Promise.resolve(false),
    reserveConfig: () => {
      throw new Error("disabled reserve accessed");
    },
  };
  const res = await textFetch(handle, "https://api.openai.com/v1/chat/completions", init, {
    service: "openai",
    timeoutMs: 1000,
    fetchFn: (() => {
      calls++;
      return Promise.resolve(Response.json({ error: { code: "insufficient_quota" } }, { status: 429 }));
    }) as typeof fetch,
  });
  assertEquals(calls, 1);
  assertEquals(res.status, 429);
  await res.body?.cancel();
});
Deno.test("reserve primary stream is not replayed and tools keep completed history", async () => {
  let calls = 0;
  const handle: KeyHandle = {
    ...key,
    textConfig: () => Promise.resolve(null),
    reserveEnabled: () => Promise.resolve(true),
    reserveConfig: () => {
      throw new Error("reserve after stream");
    },
  };
  const res = await textFetch(handle, "https://api.openai.com/v1/chat/completions", {
    ...init,
    body: JSON.stringify({ messages: [{ role: "user", content: "synthetic" }], stream: true }),
  }, {
    service: "openai",
    timeoutMs: 1000,
    fetchFn: (() => {
      calls++;
      return Promise.resolve(
        new Response('data: {"choices":[{"delta":{"content":"primary"}}]}\n\ndata: [DONE]\n\n', {
          headers: { "content-type": "text/event-stream" },
        }),
      );
    }) as typeof fetch,
    recordUsageFn: async () => {},
  });
  assert((await res.text()).includes("primary"));
  assertEquals(calls, 1);
});

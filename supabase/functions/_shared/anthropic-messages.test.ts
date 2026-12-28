import { assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { anthropicRequest, type ChatRequest } from "./anthropic-messages.ts";

const withTools: ChatRequest = {
  messages: [{ role: "user", content: "создай задачу" }],
  tools: [{ type: "function", function: { name: "create_task", description: "d", parameters: { type: "object" } } }],
  tool_choice: "required",
} as ChatRequest;

Deno.test("Sonnet 5.5: required → auto (forced tool_choice даёт 400) и effort medium", () => {
  const r = anthropicRequest(withTools, "claude-sonnet-5-5");
  assertEquals(r.tool_choice, { type: "auto" });
  assertEquals(r.output_config, { effort: "medium" });
});

Deno.test("Sonnet 5.5: effort не затирает json_schema", () => {
  const r = anthropicRequest({
    messages: [{ role: "user", content: "x" }],
    response_format: { type: "json_schema", json_schema: { schema: { type: "object" } } },
  } as ChatRequest, "claude-sonnet-5-5");
  assertEquals(r.output_config, { format: { type: "json_schema", schema: { type: "object" } }, effort: "medium" });
});

Deno.test("Haiku 5.5: required → any, без effort", () => {
  const r = anthropicRequest(withTools, "claude-haiku-5-5");
  assertEquals(r.tool_choice, { type: "any" });
  assertEquals(r.output_config, undefined);
});

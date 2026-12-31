import { assert, assertEquals } from "jsr:@std/assert@1";
import { TOKEN_STUB_TOOL_NAME, tokenStubTool } from "./token-stub.ts";
import { TOKEN_EXPIRED_MESSAGE } from "./token-state.ts";
import { TOOLS } from "./tool-definitions.ts";

Deno.test("stub tool carries the rejection reason and the reissue path", () => {
  const tool = tokenStubTool(TOKEN_EXPIRED_MESSAGE);
  assertEquals(tool.name, TOKEN_STUB_TOOL_NAME);
  assert(tool.description.includes("Token expired"));
  assert(tool.description.includes("issue a new token"));
});

Deno.test("stub tool name never collides with a real tool", () => {
  assertEquals(TOOLS.some((t) => t.name === TOKEN_STUB_TOOL_NAME), false);
});

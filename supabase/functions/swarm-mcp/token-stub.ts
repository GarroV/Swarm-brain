/**
 * Заглушка для tools/list при токене, который передан, но не годен (протух или отозван).
 *
 * Пустой список инструментов выглядел для клиента как «всё в порядке, инструментов нет»:
 * `claude mcp list` писал «Connected», а причина отказа приходила только на tools/call,
 * которого клиент без инструментов не делает (#2417). Один видимый инструмент с причиной в
 * описании даёт человеку и агенту подсказку, не роняя хендшейк.
 */
export const TOKEN_STUB_TOOL_NAME = "swarm_token_expired";

export interface StubTool {
  name: string;
  description: string;
  inputSchema: { type: "object"; properties: Record<string, never> };
  annotations: { readOnlyHint: true; destructiveHint: false; idempotentHint: true; openWorldHint: false };
}

/** Единственный инструмент ответа на tools/list с невалидным токеном. `reason` — текст из checkTokenRow (в нём уже путь перевыпуска). */
export function tokenStubTool(reason: string): StubTool {
  return {
    name: TOKEN_STUB_TOOL_NAME,
    description: `Swarm tools are unavailable. ${reason}. Calling this tool returns the same message.`,
    inputSchema: { type: "object", properties: {} },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  };
}

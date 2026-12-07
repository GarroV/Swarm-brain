import { withAnnotations } from "./annotations.ts";

// Static-token recovery is discoverable without granting access to workspace data.
export const CONNECTION_HELP_TOOL = "swarm_connection_help";

export function connectionHelp(message: string) {
  return withAnnotations({
    name: CONNECTION_HELP_TOOL,
    description: `${message}. Swarm is unavailable until the connector token is replaced. ` +
      "Call this tool for recovery instructions. Подключение к Swarm требует обновления токена.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  });
}

export function connectionHelpResult(message: string) {
  return {
    content: [{
      type: "text",
      text: `${message}. Replace the token in the connector and reconnect Swarm. ` +
        "Откройте Swarm → Настройки → раздел подключения, выпустите новый токен, " +
        "замените его в коннекторе и переподключите Swarm. Рабочие данные не запрашивались.",
    }],
    isError: true,
  };
}

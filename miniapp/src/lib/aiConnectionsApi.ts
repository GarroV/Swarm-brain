import { mcpApiFetch as apiFetch } from "./api";
export type AiConnection = {
  id: string;
  label: string;
  provider: "openai" | "anthropic";
  model: string;
  capabilities: string[];
  priority: number;
  enabled: boolean;
  source: "workspace" | "server";
  last4: string | null;
  checked_at: string | null;
  check_status: string | null;
};
export type AiConnections = {
  managed: boolean;
  connections: AiConnection[];
  storage_available: boolean;
  defaults: Record<string, string>;
};
export type AiConnectionUpdate =
  & Partial<
    Omit<AiConnection, "source" | "last4" | "checked_at" | "check_status">
  >
  & { key?: string };

export async function aiConnections(
  wsId: string,
  method = "GET",
  body?: import("./aiConnectionsApi").AiConnectionUpdate,
  check = false,
): Promise<import("./aiConnectionsApi").AiConnections> {
  if (process.env.NEXT_PUBLIC_DEV_MODE === "true") {
    throw new Error("permission");
  }
  const value = await apiFetch<import("./aiConnectionsApi").AiConnections>(
    `/admin/workspaces/${encodeURIComponent(wsId)}/ai-connections${
      check ? "/check" : ""
    }`,
    {
      method,
      cache: "no-store",
      ...(body ? { body: JSON.stringify(body) } : {}),
    },
  );
  return {
    managed: value.managed,
    storage_available: value.storage_available,
    defaults: value.defaults,
    connections: value.connections.map((c) => ({
      id: c.id,
      label: c.label,
      provider: c.provider,
      model: c.model,
      capabilities: c.capabilities,
      priority: c.priority,
      enabled: c.enabled,
      source: c.source,
      last4: c.last4?.slice(-4) ?? null,
      checked_at: c.checked_at,
      check_status: c.check_status,
    })),
  };
}

export function maskedConnectionKey(connection: AiConnection): string | null {
  return connection.last4 ? `…${connection.last4.slice(-4)}` : null;
}

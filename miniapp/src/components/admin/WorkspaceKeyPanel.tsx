"use client";
import { AiConnectionsPanel } from "./AiConnectionsPanel";
export function WorkspaceKeyPanel({ wsId }: { wsId: string }) {
  return <AiConnectionsPanel key={wsId} wsId={wsId} />;
}

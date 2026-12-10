export async function miniappApproval(action: "start" | "status" | "approve", id?: string): Promise<Record<string, unknown>> {
  const response = await fetch("/api/auth/miniapp-approval", {
    method: "POST", credentials: "same-origin", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ action, id }),
  });
  const body = await response.json().catch(() => ({})) as Record<string, unknown>;
  if (!response.ok) throw new Error(response.status === 410 ? "expired" : "failed");
  return body;
}

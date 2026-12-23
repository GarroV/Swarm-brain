import type { Task } from "@/types";

export class TaskHydrationError extends Error {
  constructor(public code: string, public requestId: string, public status: number | null) {
    super(code);
  }
}

/** A list projection is never a writable detail, even when returned with HTTP 200. */
export function isFullTask(value: unknown, id: string): value is Task {
  if (!value || typeof value !== "object") return false;
  const task = value as Record<string, unknown>;
  return task.id === id && (task.description === null || typeof task.description === "string");
}

export async function loadTaskDetail(
  id: string,
  read: (id: string, options: { requestId: string; signal: AbortSignal }) => Promise<unknown>,
  signal: AbortSignal,
): Promise<Task> {
  for (let attempt = 0; ; attempt++) {
    signal.throwIfAborted();
    const requestId = crypto.randomUUID();
    try {
      const full = await read(id, { requestId, signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]) });
      signal.throwIfAborted();
      if (!isFullTask(full, id)) throw new TaskHydrationError("invalid_detail", requestId, 200);
      return full;
    } catch (error) {
      signal.throwIfAborted();
      const status = error && typeof error === "object" && "status" in error && typeof error.status === "number" ? error.status : null;
      const transient = status === 408 || (status !== null && status >= 500 && status <= 599) || error instanceof TypeError || (error instanceof DOMException && ["TimeoutError", "AbortError"].includes(error.name));
      const code = error instanceof TaskHydrationError ? error.code : status !== null ? `http_${status}` : transient ? "transport" : "unexpected";
      // No task identifiers, content, session data or raw exceptions.
      console.warn("task-detail", { requestId, code, status, attempt });
      if (attempt === 0 && transient) continue;
      throw new TaskHydrationError(code, requestId, status);
    }
  }
}

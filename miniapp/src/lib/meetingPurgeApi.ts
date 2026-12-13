import { mcpApiFetch } from "./api";

// «Удалить навсегда» — только суперадмин (решение 13.12.2026): без архива и без восстановления.
// Отдельный модуль: api.ts под гейтом размера и расти не может.

/** Опубликованная встреча — по id записи (`DELETE /meetings/:entryId/purge`). */
export function purgeMeeting(entryId: string): Promise<void> {
  return mcpApiFetch<void>(`/meetings/${encodeURIComponent(entryId)}/purge`, { method: "DELETE" });
}

/** Черновик или исходная строка встречи (`DELETE /agent-meetings/:meetingId/purge`). */
export function purgeAgentMeeting(meetingId: string): Promise<void> {
  return mcpApiFetch<void>(`/agent-meetings/${encodeURIComponent(meetingId)}/purge`, { method: "DELETE" });
}

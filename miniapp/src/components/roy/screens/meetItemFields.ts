import type { MeetItem } from "./meetAdminPresentation";
import { entryImporterName } from "../entry";
import { formatDate } from "@/lib/displayFormat";
import { meetingSourceLabel } from "@/lib/sourceLabels";

// Поля строки очереди встреч (MeetAdminScreen): чистые функции от MeetItem. Вынесены из экрана, чтобы он
// не рос (гейт размера исходников).

export function itemId(it: MeetItem): string {
  return it.data.id;
}

export function itemDate(it: MeetItem): string | null {
  if (it.kind === "entry") return it.data.entry_date ?? it.data.created_at;
  return it.data.started_at ?? it.data.created_at;
}

export function fmtDate(iso: string | null): string | null {
  return formatDate(iso, { day: "numeric", month: "short" });
}

export function itemSource(it: MeetItem, dt: (ru: string, en: string) => string): string {
  return meetingSourceLabel(it.data, dt);
}

// Кто принёс запись: для entry — резолвнутое имя импортёра через общий хелпер (прячет системные
// источники и голый telegram_id); для рекордера — имена записавших (recorder_names с сервера).
// null, если неизвестно.
export function itemRecorder(it: MeetItem): string | null {
  if (it.kind === "entry") {
    return entryImporterName(it.data) || null;
  }
  const names = it.data.recorder_names?.filter(Boolean) ?? [];
  return names.length ? names.join(", ") : null;
}

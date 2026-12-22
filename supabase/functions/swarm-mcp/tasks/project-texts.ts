import type { NoticeLang } from "../../_shared/notices.ts";

// Use the existing server language registry; English is the fallback.
export const PROJECT_TEXTS = {
  en: {
    definition:
      "Archive a board project and its subprojects by id from get_projects. They disappear from the board; tasks and their project links are preserved. Delete tasks separately only when explicitly requested. Sprint spaces are a different entity (archive_sprint_space).",
    id: "Full project UUID from get_projects",
    invalidId: "A full project UUID from get_projects is required.",
    notFound: "Project not found or unavailable in your workspace.",
    privateChildren: "The project has subprojects you cannot see; their authors must archive them first.",
    failed: "Could not archive the project. No successful result was confirmed; check the project before retrying.",
    archived: "✅ Project and its subprojects archived. Tasks and their project links are preserved.",
  },
  ru: {
    definition:
      "Архивировать проект доски и его подпроекты по id из get_projects. Они исчезнут с доски; задачи и связи с проектами сохранятся. Задачи удаляются отдельно только по явной просьбе. Пространства спринтов — другая сущность (archive_sprint_space).",
    id: "Полный UUID проекта из get_projects",
    invalidId: "Нужен полный UUID проекта из get_projects.",
    notFound: "Проект не найден или недоступен в твоём пространстве.",
    privateChildren: "В проекте есть недоступные тебе подпроекты; сначала их должны архивировать авторы.",
    failed: "Не удалось архивировать проект. Успех не подтверждён; перед повтором проверь состояние проекта.",
    archived: "✅ Проект и его подпроекты архивированы. Задачи и их связи с проектами сохранены.",
  },
} satisfies Record<NoticeLang, Record<string, string>>;

/** Accept-Language is supplied by the MCP client, never by the project being archived. */
export function projectTexts(language: string | null = null): typeof PROJECT_TEXTS.en {
  const dictionaries: Record<string, typeof PROJECT_TEXTS.en> = PROJECT_TEXTS;
  const requested = (language ?? "").split(",")[0].split(";")[0].trim().toLowerCase();
  return dictionaries[requested] ?? dictionaries[requested.split("-")[0]] ?? PROJECT_TEXTS.en;
}

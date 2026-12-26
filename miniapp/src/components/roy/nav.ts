"use client";
import { createContext, useCallback, useContext } from "react";
import type { Me, Task } from "@/types";
import type { Lens, SmartListId } from "@/lib/smartLists";
import { getDictionaryTranslator, legacyTranslation } from "@/lib/i18n";

// Навигация в стиле прототипа: 4 корневых таба + push-стек детальных/создающих экранов.
// Вынесено в отдельный модуль, чтобы RoyApp и экраны не образовывали циклический импорт.

// Типы маршрутов живут в lib/royRoute.ts (данные отдельно от React — их типизирует
// чистая логика lib/royUrl.ts, которую проверяет Deno). Ре-экспорт оставлен: полтора
// десятка файлов импортируют RoyTab/RoyRoute отсюда.
import type { RoyRoute, RoyTab } from "@/lib/royRoute";
export type { RoyRoute, RoyTab };

export type RoyNav = {
  me: Me | null;
  tab: RoyTab;
  setTab: (t: RoyTab) => void;
  push: (r: RoyRoute) => void;
  pop: () => void;
  toast: (msg: string) => void;
  // Открыть задачу в едином контекстном окне-редакторе (модал, рендерится в корне RoyApp).
  // Любой клик по задаче (главная/мобайл/встречи/доска) ведёт сюда — не на отдельный экран.
  openTask: (task: Task) => void;
  // Открыть ответ: на десктопе — контекстное окно (модал поверх дашборда), на мобайле —
  // полноэкранный push (AnswerScreen). Все поиски/«углубиться» ведут сюда.
  openAnswer: (query: string) => void;
  // Счётчик ревизии задач: модал бампает его при сохранении/удалении → списки задач,
  // включившие его в deps, перезапрашиваются (общий рефреш без per-caller колбэков).
  tasksVersion: number;
  // Бампнуть tasksVersion вручную (например, после inline-чекбокса на дашборде).
  bumpTasks: () => void;
  // Открыть доску задач с заданной стартовой линзой/списком (вход из панелей дашборда
  // «Мои задачи»/«Задачи команды»). Применяется один раз при монтировании доски, затем
  // обычный setTab сбрасывает в null (дефолт). null → доска открывается с дефолтом (mine/today).
  taskView: { lens: Lens; list?: SmartListId } | null;
  openTasks: (lens: Lens, list?: SmartListId) => void;
};

// Источник /ask или /digest (AskSource) может быть встречей (entry_type="meeting") — тогда
// нужен полноценный MeetingDetail, а не общая RecordDetail. Раньше «Ответ»/дайджест всегда
// вели на record независимо от типа, хотя entry_type уже был в ответе — теряли транскрипт/
// reprocess/задачи для встреч (владелец: «почему у нас открывается разное окно…»). Общий
// хелпер — чтобы все потребители AskSource (AnswerScreen/AnswerModal/PersonalDigest) решали
// одинаково, не дублируя ветвление.
export function openSourceRoute(push: (r: RoyRoute) => void) {
  return (source: { id: string; entry_type: string }) => {
    push(source.entry_type === "meeting" ? { view: "meetingDetail", params: { id: source.id } } : { view: "record", params: { id: source.id } });
  };
}

export const RoyNavContext = createContext<RoyNav | null>(null);

export function useRoyNav(): RoyNav {
  const ctx = useContext(RoyNavContext);
  if (!ctx) throw new Error("useRoyNav must be used within RoyApp");
  return ctx;
}

// Демо-онли i18n: демо-сессия (me.is_demo) рендерится по-английски — витрина для
// портфолио garrov.github.io (встраивается в iframe на англоязычной странице).
// Совместимость для ещё не перенесённых разделов: dt("русский", "english"). Вне демо — RU.
export function useDt(): (ru: string, en: string) => string {
  const ctx = useContext(RoyNavContext);
  const demo = !!ctx?.me?.is_demo;
  // Стабильная ссылка обязательна: dt сидит в зависимостях useCallback/useEffect, и новая
  // функция на каждом рендере зацикливала загрузку «Спринтов» (сотни запросов в секунду).
  return useCallback((ru: string, en: string) => legacyTranslation(demo ? "en" : "ru", ru, en), [demo]);
}

/** Stable, language-bound dictionary function; existing demo/profile policy is unchanged. */
export function useT() {
  return getDictionaryTranslator(useLang());
}

/** Это демо-сессия? Демо подключать интеграции не может (сервер отказывает, issue #573) —
 *  экраны по этому флагу прячут кнопки подключения и объясняют почему. */
export function useIsDemo(): boolean {
  const ctx = useContext(RoyNavContext);
  return !!ctx?.me?.is_demo;
}

/** Имя системы продаж в подписях источника данных: в демо — нейтральное, без бренда сети. */
export function useSalesSource(): string {
  return useIsDemo() ? "POS" : "Dodo IS";
}

/** Язык интерфейса для форматтеров дат (`lib/calendar`): то же правило, что у `useDt`.
 *  Вне RoyApp (нет контекста) — RU, как и у `useDt`. */
export function useLang(): "ru" | "en" {
  const ctx = useContext(RoyNavContext);
  return ctx?.me?.is_demo ? "en" : "ru";
}

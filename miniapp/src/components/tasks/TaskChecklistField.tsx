"use client";
import type { ChecklistItem } from "@/types";
import { RoyIcon } from "@/components/roy/icons";
import { useT } from "@/components/roy/nav";
import { DatePicker } from "@/components/ui/DatePicker";
import { CardSectionHeader } from "@/components/tasks/CardSectionMenu";
import { addItem, isOverdue, patchItem, progress, removeItem } from "@/lib/taskChecklist";

// Чеклист в карточке задачи (GarroV/backlog#1420). Пункт — не подзадача: название, галочка и свой
// срок, без исполнителя и статуса. Раздела по умолчанию нет: включается кнопкой «Чеклист»
// (ChecklistToggle), после чего появляется список с первым пунктом. Пустой список = раздела нет.

const todayIso = () => new Date().toISOString().slice(0, 10);
const newId = () => `c${Math.random().toString(36).slice(2, 10)}${Date.now().toString(36)}`;

/** Кнопка включения чеклиста — видна, пока в задаче пунктов нет. */
export function ChecklistToggle(
  { items, onChange, disabled = false }: {
    items: ChecklistItem[];
    onChange: (next: ChecklistItem[]) => void;
    disabled?: boolean;
  },
) {
  const t = useT();
  if (items.length > 0) return null;
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={() => onChange(addItem(items, newId()))}
      data-checklist-enable
      className="inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-ink-mute transition-colors hover:bg-surface hover:text-ink disabled:pointer-events-none disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]"
      style={{ fontSize: 12.5 }}
    >
      <RoyIcon name="check" size={14} strokeWidth={1.8} />
      {t("tasks.checklist.title")}
    </button>
  );
}

/** Непустой раздел «Чеклист»: заголовок со счётчиком «3/5», пункты и «+ Пункт». */
export function TaskChecklistList(
  { items, onChange, disabled = false }: {
    items: ChecklistItem[];
    onChange: (next: ChecklistItem[]) => void;
    disabled?: boolean;
  },
) {
  const t = useT();
  if (items.length === 0) return null;
  const { done, total } = progress(items);
  const today = todayIso();
  return (
    <div data-checklist>
      <CardSectionHeader
        title={t("tasks.checklist.title")}
        count={total > 0 ? `${done}/${total}` : undefined}
      />
      <ul className="space-y-1">
        {items.map((item) => (
          <li key={item.id} className="flex items-center gap-2">
            <input
              type="checkbox"
              checked={item.done}
              disabled={disabled}
              onChange={(e) => onChange(patchItem(items, item.id, { done: e.target.checked }))}
              aria-label={t("tasks.checklist.done")}
              className="size-4 shrink-0 accent-[var(--primary)]"
            />
            <input
              value={item.title}
              disabled={disabled}
              onChange={(e) => onChange(patchItem(items, item.id, { title: e.target.value }))}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  onChange(addItem(items, newId()));
                }
              }}
              placeholder={t("tasks.checklist.itemPlaceholder")}
              aria-label={t("tasks.checklist.itemTitle")}
              maxLength={300}
              className={`min-w-0 flex-1 bg-transparent outline-none placeholder:text-ink-mute ${
                item.done ? "text-ink-mute line-through" : "text-ink"
              }`}
              style={{ fontSize: 13.5 }}
            />
            <span className={isOverdue(item, today) ? "text-destructive" : undefined}>
              <DatePicker
                variant="pill"
                value={item.due_date ?? ""}
                onChange={(iso) => onChange(patchItem(items, item.id, { due_date: iso || null }))}
                placeholder={t("tasks.checklist.due")}
                ariaLabel={t("tasks.checklist.itemDue")}
              />
            </span>
            <button
              type="button"
              disabled={disabled}
              onClick={() => onChange(removeItem(items, item.id))}
              aria-label={t("tasks.checklist.delete")}
              className="grid size-[22px] shrink-0 place-items-center rounded-full text-ink-mute transition-colors hover:bg-surface hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]"
            >
              <RoyIcon name="x" size={13} strokeWidth={2} />
            </button>
          </li>
        ))}
      </ul>
      <button
        type="button"
        disabled={disabled}
        onClick={() => onChange(addItem(items, newId()))}
        className="mt-1 inline-flex items-center gap-1 text-ink-mute transition-colors hover:text-ink disabled:opacity-50"
        style={{ fontSize: 12.5 }}
      >
        <RoyIcon name="plus" size={13} strokeWidth={2} />
        {t("tasks.checklist.itemPlaceholder")}
      </button>
    </div>
  );
}

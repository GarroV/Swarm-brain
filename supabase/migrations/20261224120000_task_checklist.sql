-- Чеклист в карточке задачи (GarroV/backlog#1420): пункты с названием, галочкой и своим сроком.
-- Хранится массивом в самой задаче, как `links`: пункт — не подзадача (нет исполнителя, статуса и
-- карточки), отдельная таблица и связи не нужны. Схема пункта и лимиты — `_shared/tasks/checklist.ts`.
-- Аддитивная миграция: пустой массив у всех существующих задач, чтение и запись прежних колонок не меняются.
alter table public.tasks
  add column if not exists checklist jsonb not null default '[]'::jsonb;

alter table public.tasks
  drop constraint if exists tasks_checklist_is_array;
alter table public.tasks
  add constraint tasks_checklist_is_array check (jsonb_typeof(checklist) = 'array');

-- Колокольчик: «тебя назначили на задачу» и «задачу закрыли» (беклог GarroV/backlog#213).
-- Миграция идемпотентна целиком (её накатывает повторно порча, scripts/porcha-sql). Только расширение
-- check-ограничения: новых колонок нет, `payload` уже есть (плановые работы). Пуша в бота у новых
-- типов нет — только строка в ленте.
alter table public.notifications drop constraint if exists notifications_type_check;
alter table public.notifications add constraint notifications_type_check
  check (type in ('task_comment', 'task_assigned', 'task_status_changed', 'task_reminder', 'task_due_soon', 'maintenance'));

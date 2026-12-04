-- Personal Telegram notices; autojoin and recorder settings remain independent.
alter table public.allowed_users
  add column if not exists scriba_notifications boolean not null default true;
comment on column public.allowed_users.scriba_notifications is
  'Personal opt-in for Scriba operational Telegram notices; defaults to the existing enabled behavior.';

-- Suppressed attempts retain the server-controlled door schedule without claiming delivery.
alter table public.meeting_notices drop constraint meeting_notices_status_check;
alter table public.meeting_notices add constraint meeting_notices_status_check
  check (status in ('sending', 'sent', 'failed', 'suppressed'));
comment on column public.meeting_notices.status is
  'sending: reserved; sent: accepted by Telegram; failed: retryable delivery failure; suppressed: disabled by recipient, attempt still counted.';

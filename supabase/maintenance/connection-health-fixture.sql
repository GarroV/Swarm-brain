-- Run only in a newly-created disposable synthetic DB, never the shared stand database.
create table public.embedding_incidents (
 scope_id text primary key,source text,group_id text,reason text,started_at timestamptz,
 last_checked_at timestamptz,next_check_at timestamptz default now(),lease_until timestamptz,
 token uuid,event_id uuid,event_kind text,notified_event uuid
);
create table public.workspaces(id text primary key,name text,allowed_markets text[]);
create table public.allowed_users(telegram_id bigint,telegram_chat_id bigint,group_id text);
create table public.user_profiles(telegram_id bigint,language text);
create table public.app_settings(key text primary key,value jsonb);
create table public.workspace_text_provider(group_id text primary key,provider text);
create table public.workspace_secrets(group_id text,kind text);
create table public.telegram_outbox(id bigserial primary key,recipient_id bigint,group_id text,kind text,payload jsonb,sent_at timestamptz,archived_at timestamptz,last_error text,created_at timestamptz default now());

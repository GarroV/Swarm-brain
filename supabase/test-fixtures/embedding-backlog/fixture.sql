-- Run only in an empty, disposable synthetic database with the existing vector extension.
set statement_timeout='10s';
set lock_timeout='2s';
create extension vector;
create table public.entries (
  id uuid primary key default gen_random_uuid(), content text, summary text, countries text[],
  group_id text, archived_at timestamptz, metadata jsonb default '{}', embedding vector(1536), created_at timestamptz default now()
);
create table public.allowed_users (telegram_id bigint primary key, group_id text, is_admin boolean);
create table public.user_profiles (telegram_id bigint primary key, language text);
create table public.master_admins (telegram_id bigint primary key);
create table public.telegram_outbox (recipient_id bigint,group_id text,kind text,payload jsonb);

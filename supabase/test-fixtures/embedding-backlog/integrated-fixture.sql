-- Additional empty tables/columns needed by140 on the synthetic139 fixture only.
alter table allowed_users add column telegram_chat_id bigint;
alter table telegram_outbox add column id bigserial primary key,
  add column sent_at timestamptz,add column archived_at timestamptz,
  add column last_error text,add column created_at timestamptz default now();
create table workspaces(id text primary key,name text,allowed_markets text[]);
create table app_settings(key text primary key,value jsonb);
create table workspace_text_provider(group_id text primary key,provider text);
create table workspace_secrets(group_id text,kind text);

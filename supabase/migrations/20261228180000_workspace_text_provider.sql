-- Member move policy: workspace_text_provider remains with its workspace, like workspace_secrets.
-- Moving a user never copies credentials, selection or reserve opt-out into the destination workspace.
-- Additive: preserve all previous OpenAI ciphertext, AAD, grants and selections.
alter table public.workspace_secrets drop constraint if exists workspace_secrets_kind_check;
alter table public.workspace_secrets add constraint workspace_secrets_kind_check check (kind in ('openai', 'anthropic'));
alter table public.workspace_secrets add column if not exists checked_at timestamptz;
alter table public.workspace_secrets add column if not exists check_status text;
create table public.workspace_text_provider (
 group_id text primary key references public.workspaces(id),
 provider text not null check (provider in ('openai','legacy','disabled')),
 model text,
 reserve_enabled boolean not null default false,
 reserve_model text,
 check ((provider in ('legacy','disabled') and model is null) or (provider in ('openai') and model is not null))
);
alter table public.workspace_text_provider enable row level security;
revoke all on public.workspace_text_provider from public, anon, authenticated;
grant select, insert, update, delete on public.workspace_text_provider to service_role;
notify pgrst, 'reload schema';
alter table public.model_usage add column if not exists provider text not null default 'openai';
alter table public.model_usage add column if not exists key_source text;
alter table public.model_usage add column if not exists cached_tokens bigint;
alter table public.model_usage add column if not exists cache_creation_tokens bigint;

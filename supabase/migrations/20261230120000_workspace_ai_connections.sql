-- Explicit per-workspace manifest. A policy row, including an empty list, prevents implicit fallback.
create table public.workspace_ai_policy (
 group_id text primary key references public.workspaces(id)
);
create table public.workspace_ai_connections (
 id uuid primary key default gen_random_uuid(),
 group_id text not null references public.workspace_ai_policy(group_id),
 label text not null check (length(label) between 1 and 80),
 provider text not null check (provider in ('openai','anthropic')),
 model text not null check (length(model) between 1 and 120),
 capabilities text[] not null check (cardinality(capabilities)>0 and capabilities <@ array['text','vision','tools','stt','embeddings']::text[]),
 priority integer not null default 100 check (priority between 0 and 100000),
 enabled boolean not null default false,
 legacy_selection boolean not null default false,
 source text not null default 'workspace' check (source in ('workspace','server')),
 legacy_kind text check (legacy_kind in ('openai','anthropic')),
 ciphertext text, iv text, key_version integer, last4 text,
 revision uuid not null default gen_random_uuid(),
 checked_at timestamptz, check_status text,
 cooldown_until timestamptz,
 check (provider='openai' or not capabilities && array['stt','embeddings']::text[]),
 check (legacy_kind is null or legacy_kind=provider),
 check ((source='server' and legacy_kind is null and ciphertext is null) or
        (source='workspace' and ((legacy_kind is not null and ciphertext is null) or (legacy_kind is null and ciphertext is not null and iv is not null))))
);
create index on public.workspace_ai_connections(group_id,priority,id);
-- No ciphertext copies: imported rows reference the old vault and preserve its AAD/version.
insert into public.workspace_ai_policy select group_id from public.workspace_text_provider
 union select group_id from public.workspace_secrets
 union select id from public.workspaces where openai_key_disabled=true;
insert into public.workspace_ai_connections(group_id,label,provider,model,capabilities,priority,enabled,source,legacy_kind)
select p.group_id,'OpenAI 1','openai',coalesce(t.model,'gpt-4o-mini'),array['text','vision','tools'],100,
 coalesce(t.provider,'legacy')!='disabled' and not coalesce(w.openai_key_disabled,false),
 case when s.group_id is null and coalesce(t.provider,'legacy')!='openai' then 'server' else 'workspace' end,
 case when s.group_id is null and coalesce(t.provider,'legacy')!='openai' then null else 'openai' end
from public.workspace_ai_policy p join public.workspaces w on w.id=p.group_id
left join public.workspace_text_provider t using(group_id)
left join public.workspace_secrets s on s.group_id=p.group_id and s.kind='openai';
insert into public.workspace_ai_connections(group_id,label,provider,model,capabilities,priority,enabled,legacy_kind)
select p.group_id,'Anthropic 1','anthropic',coalesce(t.reserve_model,'claude-haiku-5-5'),array['text','vision','tools'],200,
 coalesce(t.reserve_enabled,false) and coalesce(t.provider,'legacy')!='disabled','anthropic'
from public.workspace_ai_policy p join public.workspace_secrets s on s.group_id=p.group_id and s.kind='anthropic'
left join public.workspace_text_provider t on t.group_id=p.group_id;
-- Embeddings and STT keep their canonical models; changing text model cannot change vector space.
insert into public.workspace_ai_connections(group_id,label,provider,model,capabilities,priority,enabled,source,legacy_kind)
select c.group_id,case when cap='embeddings' then 'Embeddings 1' else 'STT 1' end,'openai',
 case when cap='embeddings' then 'text-embedding-3-small' else 'whisper-1' end,array[cap],100,
 not coalesce(w.openai_key_disabled,false),c.source,c.legacy_kind
from public.workspace_ai_connections c join public.workspaces w on w.id=c.group_id
cross join unnest(array['embeddings','stt']) cap where c.provider='openai';
update public.workspace_ai_connections c set legacy_selection=coalesce(t.provider,'legacy')='legacy'
from public.workspace_ai_policy p left join public.workspace_text_provider t on t.group_id=p.group_id
where c.group_id=p.group_id and c.provider='openai';
-- Copy only display/status metadata. The vault remains the sole owner of imported ciphertext.
update public.workspace_ai_connections c set last4=s.last4,checked_at=s.checked_at,check_status=s.check_status,
 cooldown_until=case when s.check_status in ('auth','quota') then now()+interval '1 hour' else null end
from public.workspace_secrets s where c.group_id=s.group_id and c.legacy_kind=s.kind;
alter table public.workspace_ai_policy enable row level security;
alter table public.workspace_ai_connections enable row level security;
revoke all on public.workspace_ai_policy,public.workspace_ai_connections from public,anon,authenticated;
grant all on public.workspace_ai_policy,public.workspace_ai_connections to service_role;
alter table public.model_usage add column connection_id uuid;
notify pgrst,'reload schema';
-- Imported secrets are shared references (text/STT/embeddings), not secret copies.
-- Remove the old vault row only after its final connection is deleted.
create function public.cleanup_ai_connection_reference() returns trigger
language plpgsql security definer set search_path=public,pg_temp as $$
begin
 if old.legacy_kind is not null and not exists(select 1 from workspace_ai_connections where group_id=old.group_id and legacy_kind=old.legacy_kind) then
  delete from workspace_secrets where group_id=old.group_id and kind=old.legacy_kind;
 end if;
 return old;
end $$;
revoke all on function public.cleanup_ai_connection_reference() from public,anon,authenticated;
create trigger cleanup_ai_connection_reference after delete or update of legacy_kind on public.workspace_ai_connections
 for each row execute function public.cleanup_ai_connection_reference();

-- Durable source references only; never duplicate private transcripts in the queue.
-- Member moves: embedding_jobs follows entries through the version-reset trigger;
-- embedding_incidents belongs to the credential scope and never follows a person.
create table public.embedding_jobs (
  entry_id uuid primary key references public.entries(id) on delete cascade,
  version uuid not null default gen_random_uuid(),
  group_id text,
  model text not null default 'text-embedding-3-small' check (model = 'text-embedding-3-small'),
  available_at timestamptz not null default now(),
  lease_until timestamptz,
  token uuid,
  attempts integer not null default 0,
  created_at timestamptz not null default now()
);
alter table public.embedding_jobs enable row level security;
revoke all on public.embedding_jobs from public, anon, authenticated;
grant all on public.embedding_jobs to service_role;
create index embedding_jobs_due on public.embedding_jobs(available_at);

create table public.embedding_incidents (
  scope_id text primary key, -- internal credential identity; never exposed to clients/logs
  source text not null check(source in ('server','workspace')),
  group_id text,
  reason text,
  started_at timestamptz,
  last_checked_at timestamptz,
  next_check_at timestamptz not null default now(),
  lease_until timestamptz,
  token uuid,
  event_id uuid,
  event_kind text,
  notified_event uuid
);
alter table public.embedding_incidents enable row level security;
revoke all on public.embedding_incidents from public, anon, authenticated;
grant all on public.embedding_incidents to service_role;

create function public.enqueue_entry_embedding() returns trigger language plpgsql
security definer set search_path = public as $$
declare changed_input boolean := false;
begin
  if TG_OP = 'UPDATE' and
    row(new.content,new.summary,new.countries,new.group_id,new.metadata->>'kind')
    is distinct from row(old.content,old.summary,old.countries,old.group_id,old.metadata->>'kind') then
    changed_input := true;
    new.embedding := null;
  end if;
  -- Archive cancels the lease/job, but retains a valid vector for a possible restore.
  -- Search's existing archive filter remains mandatory; completion still requires a live source.
  if new.archived_at is not null or new.embedding is not null or new.group_id = 'demo'
    or coalesce(nullif(btrim(new.summary),''),nullif(btrim(new.content),'')) is null then
    delete from embedding_jobs where entry_id = new.id;
  else
    insert into embedding_jobs(entry_id,group_id) values(new.id,new.group_id)
    on conflict(entry_id) do update set version=gen_random_uuid(), group_id=excluded.group_id,
      available_at=now(), lease_until=null, token=null, attempts=0 where changed_input;
  end if;
  return new;
end $$;
create trigger entries_embedding_outbox before insert or update of content,summary,countries,group_id,archived_at,embedding,metadata
on public.entries for each row execute function public.enqueue_entry_embedding();
-- The BEFORE trigger needs a deferrable FK: the source INSERT completes in the same transaction.
alter table public.embedding_jobs drop constraint embedding_jobs_entry_id_fkey;
alter table public.embedding_jobs add foreign key(entry_id) references public.entries(id)
on delete cascade deferrable initially deferred;

create function public.claim_embedding_job(p_skip_groups text[] default array[]::text[]) returns jsonb language plpgsql
security definer set search_path = public as $$
declare j embedding_jobs; e entries;
begin
  select * into j from embedding_jobs where available_at <= now()
    and not (coalesce(group_id,'') = any(p_skip_groups))
    and (lease_until is null or lease_until < now())
    order by available_at,entry_id for update skip locked limit 1;
  if not found then return null; end if;
  select * into e from entries where id=j.entry_id and archived_at is null;
  if not found then delete from embedding_jobs where entry_id=j.entry_id; return null; end if;
  update embedding_jobs set token=gen_random_uuid(),lease_until=now()+interval '90 seconds',
    attempts=attempts+1 where entry_id=j.entry_id returning * into j;
  return jsonb_build_object('id',e.id,'group_id',e.group_id,'content',e.content,
    'summary',e.summary,'countries',e.countries,'metadata',e.metadata,'version',j.version,'token',j.token);
end $$;

create function public.finish_embedding_job(p_id uuid,p_version uuid,p_token uuid,p_vector text,
  p_retry_at timestamptz default null) returns boolean language plpgsql
security definer set search_path = public as $$
declare e entries; j embedding_jobs;
begin
  -- Same source -> job lock order as the trigger; no transaction spans an HTTP call.
  select * into e from entries where id=p_id for update;
  if not found then return false; end if;
  select * into j from embedding_jobs where entry_id=p_id and version=p_version and token=p_token
    and lease_until > now() for update;
  if not found or e.group_id is distinct from j.group_id or e.archived_at is not null then return false; end if;
  if p_vector is null then
    update embedding_jobs set lease_until=null,token=null,
      available_at=greatest(now()+interval '5 minutes',coalesce(p_retry_at,now()+interval '5 minutes'))
      where entry_id=p_id;
    return false;
  end if;
  if vector_dims(p_vector::vector) <> 1536 then raise exception 'Invalid vector dimensions'; end if;
  update entries set embedding=p_vector::vector where id=p_id;
  delete from embedding_jobs where entry_id=p_id;
  return true;
end $$;

-- Bounded anti-join reconciliation resumes via outstanding jobs and filled source vectors.
create function public.reconcile_embedding_jobs() returns integer language plpgsql
security definer set search_path = public as $$
declare n integer;
begin
  delete from embedding_incidents where reason is null and last_checked_at < now()-interval '90 days';
  insert into embedding_jobs(entry_id,group_id)
  select e.id,e.group_id from entries e where e.embedding is null and e.archived_at is null
    and e.group_id is distinct from 'demo'
    and coalesce(nullif(btrim(e.summary),''),nullif(btrim(e.content),'')) is not null
    and not exists(select 1 from embedding_jobs j where j.entry_id=e.id)
  order by e.created_at,e.id limit 100 on conflict do nothing;
  get diagnostics n = row_count; return n;
end $$;

create function public.claim_embedding_scope(p_scope text,p_source text,p_group text,p_manual boolean default false)
returns boolean language plpgsql security definer set search_path=public as $$
declare r embedding_incidents;
begin
  insert into embedding_incidents(scope_id,source,group_id) values(p_scope,p_source,p_group)
    on conflict do nothing;
  select * into r from embedding_incidents where scope_id=p_scope for update;
  if r.reason is null then return true; end if;
  if r.lease_until > now() then return false; end if;
  if r.next_check_at > now() and not (p_manual and
    (r.last_checked_at is null or r.last_checked_at <= now()-interval '15 minutes')) then return false; end if;
  update embedding_incidents set lease_until=now()+interval '90 seconds' where scope_id=p_scope;
  return true;
end $$;

create function public.note_embedding_scope(p_scope text,p_reason text,p_next timestamptz)
returns void language plpgsql security definer set search_path=public as $$
declare r embedding_incidents;
begin
  select * into r from embedding_incidents where scope_id=p_scope for update;
  if not found then return; end if;
  update embedding_incidents set reason=p_reason,last_checked_at=now(),next_check_at=case when r.reason=p_reason and r.next_check_at<=now()
      then least(p_next,now()+interval '6 hours') else p_next end,lease_until=null,
    started_at=case when p_reason is null then null when r.reason is distinct from p_reason then now() else r.started_at end,
    event_id=case when r.reason is distinct from p_reason then gen_random_uuid() else r.event_id end,
    event_kind=case when r.reason is distinct from p_reason then
      case when p_reason is null then 'recovered' else 'failure' end else r.event_kind end
    where scope_id=p_scope;
end $$;

-- Queue the event and its marker in the same transaction; existing Telegram outbox owns delivery.
create function public.enqueue_embedding_notice(p_scope text,p_texts jsonb) returns void language plpgsql
security definer set search_path=public as $$
declare r embedding_incidents; person record; words jsonb; body text;
begin
  select * into r from embedding_incidents where scope_id=p_scope for update;
  if not found or r.event_id is not distinct from r.notified_event then return; end if;
  for person in
    select distinct au.telegram_id,au.group_id,coalesce(to_jsonb(up)->>'language','en') as lang
    from allowed_users au left join user_profiles up using(telegram_id)
    where au.telegram_id > 0 and (
      (r.source='workspace' and au.group_id=r.group_id and au.is_admin=true) or
      (r.source='server' and (au.telegram_id=744230399 or exists(
        select 1 from master_admins m where m.telegram_id=au.telegram_id))))
  loop
    words := coalesce(p_texts->person.lang,p_texts->'en');
    body := words ->> case when r.reason is null then 'recovered'
      when r.reason='project_spend_limit_exceeded' then 'waiting' else 'failure' end;
    body := replace(replace(replace(body,'{since}',coalesce(r.started_at::text,'')),
      '{next}',r.next_check_at::text),'{reason}',coalesce(r.reason,''));
    insert into telegram_outbox(recipient_id,group_id,kind,payload)
      values(person.telegram_id,person.group_id,'embedding_incident',
        jsonb_build_object('chat_id',person.telegram_id,'text',body,'disable_web_page_preview',true));
  end loop;
  update embedding_incidents set notified_event=event_id where scope_id=p_scope;
end $$;

revoke all on function public.enqueue_entry_embedding() from public,anon,authenticated;
revoke all on function public.claim_embedding_job(text[]) from public,anon,authenticated;
revoke all on function public.finish_embedding_job(uuid,uuid,uuid,text,timestamptz) from public,anon,authenticated;
revoke all on function public.reconcile_embedding_jobs() from public,anon,authenticated;
revoke all on function public.claim_embedding_scope(text,text,text,boolean) from public,anon,authenticated;
revoke all on function public.note_embedding_scope(text,text,timestamptz) from public,anon,authenticated;
revoke all on function public.enqueue_embedding_notice(text,jsonb) from public,anon,authenticated;
grant execute on function public.claim_embedding_job(text[]),public.finish_embedding_job(uuid,uuid,uuid,text,timestamptz),
 public.reconcile_embedding_jobs(),public.claim_embedding_scope(text,text,text,boolean),
 public.note_embedding_scope(text,text,timestamptz),public.enqueue_embedding_notice(text,jsonb) to service_role;

-- Task140: extend the existing incident store; embedding leases/state remain owned by139.
alter table public.embedding_incidents
  add column provider text,
  add column capability text,
  add column evidence text,
  add column relations text[] not null default '{}',
  add column reserve_outcome text not null default 'unknown',
  add column notice_status text,
  add column notice_texts jsonb;
alter table public.workspaces add column openai_key_disabled boolean not null default false;

-- A single owner, identified by the existing product owner identity and a linked private chat.
-- No ADMIN_CHAT_ID, master-admin fanout or tenant recipients.
create function public.note_connection_health(p_scope text,p_source text,p_group text,p_provider text,
  p_capability text,p_reason text,p_evidence text,p_texts jsonb,p_groups text[],p_reserve text default 'unknown',p_ready boolean default true)
returns void language plpgsql security definer set search_path=public as $$
declare r embedding_incidents; person record; body text; labels text; recovered boolean;
begin
  if p_source not in ('server','workspace') or p_provider not in ('openai','anthropic')
    or p_capability not in ('auth','text','stt','embeddings')
    or p_evidence not in ('failure','limited','confirmed','configuration')
    or p_reason is not null and p_reason not in ('missing','disabled','deleted','unreadable','auth','quota','rate_limit','network','provider','unsupported')
    or p_reserve not in ('unknown','disabled','succeeded','failed','unsupported') then raise exception 'Invalid health contract'; end if;
  insert into embedding_incidents(scope_id,source,group_id,provider,capability)
    values(p_scope,p_source,p_group,p_provider,p_capability) on conflict do nothing;
  select * into r from embedding_incidents where scope_id=p_scope for update;
  recovered := p_reason is null and (p_evidence='confirmed' or
    (p_evidence='limited' and p_capability='auth' and r.reason in ('auth','network','provider','rate_limit')));
  if recovered then
    update telegram_outbox set health_ready=true where health_event=r.event_id and sent_at is null;
  end if;
  -- Limited models acceptance must NEVER resolve generation failures.
  update embedding_incidents set provider=p_provider,capability=p_capability,
    evidence=p_evidence,last_checked_at=now(),reserve_outcome=p_reserve,
    relations=array(select distinct unnest(coalesce(p_groups,'{}'))),
    reason=case when recovered then null when p_evidence='limited' then r.reason else p_reason end,
    started_at=case when p_reason is not null then coalesce(r.started_at,now())
      when recovered then null else r.started_at end
    where scope_id=p_scope;
  -- One event per incident, even if the observed failure category changes.
  if (p_reason is not null and r.reason is null and
      (p_evidence='failure' or p_reason in ('missing','unreadable'))) or
    (recovered and r.reason is not null) then
    update embedding_incidents set event_id=gen_random_uuid(),
      event_kind=case when p_reason is null then 'recovered' else 'failure' end, notice_texts=p_texts
      where scope_id=p_scope;
  end if;
  select * into r from embedding_incidents where scope_id=p_scope;
  if r.event_id is null then return; end if;
  if p_reserve<>'unknown' and r.event_kind='failure' then
    r.notice_texts := p_texts;
    update embedding_incidents set notice_texts=p_texts where scope_id=p_scope;
  end if;
  select au.telegram_id,au.telegram_chat_id,au.group_id,
    coalesce(to_jsonb(up)->>'language','en') lang into person
    from allowed_users au left join user_profiles up using(telegram_id)
    where au.telegram_id=744230399 limit 1;
  select string_agg(w.name || case when cardinality(w.allowed_markets)>0
    then ' (' || array_to_string(w.allowed_markets,', ') || ')' else '' end, '; ' order by w.id)
    into labels from workspaces w where w.id=any(r.relations);
  -- Plain text only: names are product metadata, never provider diagnostics or credential IDs.
  labels := regexp_replace(labels,'[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}|sk-[A-Za-z0-9_-]+','[redacted]','g');
  body := replace(coalesce(r.notice_texts->>person.lang,r.notice_texts->>'en'),'{scope}',coalesce(labels,'—'));
  if r.event_id is not distinct from r.notified_event then
    update telegram_outbox set payload=jsonb_set(payload,'{text}',to_jsonb(left(body,4000))),health_ready=p_ready
      where health_event=r.event_id and sent_at is null and archived_at is null and health_delivery_claimed_at is null;
    return;
  end if;
  insert into telegram_outbox(recipient_id,group_id,kind,health_event,health_ready,payload)
    values(744230399,person.group_id,'connection_health_owner',r.event_id,p_ready,
      jsonb_build_object('chat_id',744230399,'text',left(body,4000),'disable_web_page_preview',true));
  -- A private binding is mandatory at CLAIM time. Retain every event even if recovery
  -- happens before the owner links a private destination; never fall back to a group.
  update embedding_incidents set notified_event=event_id,notice_status=case
    when person.telegram_chat_id=744230399 then 'queued' else 'undeliverable' end where scope_id=p_scope;
end $$;

-- Urgent technical notices use the same outbox, outside the user-notification curfew.
alter table public.telegram_outbox add column health_delivery_claimed_at timestamptz,
  add column health_event uuid,add column health_ready boolean not null default true;
create function public.claim_connection_notice() returns jsonb language plpgsql
security definer set search_path=public as $$
declare notice telegram_outbox;
begin
  -- An interrupted/ambiguous delivery is retained for review, never blindly sent twice.
  update telegram_outbox set archived_at=now(),last_error='delivery outcome unknown'
    where kind='connection_health_owner' and sent_at is null and archived_at is null
      and health_delivery_claimed_at<now()-interval '1 minute';
  select o.* into notice from telegram_outbox o
    where o.kind='connection_health_owner' and o.sent_at is null and o.archived_at is null
      and o.health_delivery_claimed_at is null
      and (o.health_ready or o.created_at<now()-interval '3 minutes')
      and o.recipient_id=744230399 and o.payload->>'chat_id'='744230399'
      and exists(select 1 from allowed_users au where au.telegram_id=744230399
        and au.telegram_chat_id=au.telegram_id)
    order by o.id for update skip locked limit 1;
  if not found then return null; end if;
  update telegram_outbox set health_delivery_claimed_at=now() where id=notice.id;
  return jsonb_build_object('id',notice.id,'payload',notice.payload);
end $$;
revoke all on function public.claim_connection_notice() from public,anon,authenticated;
grant execute on function public.claim_connection_notice() to service_role;

create function public.connection_health_relations(p_provider text,p_own_keys boolean,p_reserve_groups text[])
returns text[] language sql stable security definer set search_path=public as $$
  select coalesce(array_agg(w.id order by w.id),'{}') from workspaces w
  left join workspace_text_provider t on t.group_id=w.id
  where w.id<>'demo' and (
    (p_provider='openai' and coalesce(t.provider,'legacy')='legacy' and not w.openai_key_disabled
      and (not p_own_keys or not exists(select 1 from workspace_secrets s where s.group_id=w.id and s.kind='openai')))
    or (p_provider='anthropic' and t.group_id is null and w.id=any(p_reserve_groups) and not w.openai_key_disabled));
$$;
revoke all on function public.connection_health_relations(text,boolean,text[]) from public,anon,authenticated;
grant execute on function public.connection_health_relations(text,boolean,text[]) to service_role;

-- Durable per-credential probe lease, shared across isolates/restarts. No new scheduler.
create function public.claim_connection_probe(p_scope text,p_source text,p_group text)
returns boolean language plpgsql security definer set search_path=public as $$
begin
  insert into embedding_incidents(scope_id,source,group_id,next_check_at)
    values(p_scope,p_source,p_group,now()) on conflict do nothing;
  update embedding_incidents set lease_until=now()+interval '30 seconds',
    next_check_at=now()+interval '1 hour'+make_interval(secs => floor(random()*300)::int)
    where scope_id=p_scope and next_check_at<=now() and (lease_until is null or lease_until<now());
  return found;
end $$;

-- Bounded round-robin inventory, serialized cursor; no secret values are returned.
create function public.connection_health_page() returns setof workspaces language plpgsql
security definer set search_path=public as $$
declare cursor_id text; last_id text;
begin
  insert into app_settings(key,value) values('connection_health_cursor','{}') on conflict do nothing;
  select value->>'id' into cursor_id from app_settings where key='connection_health_cursor' for update;
  if not exists(select 1 from workspaces where id>coalesce(cursor_id,'')) then cursor_id := ''; end if;
  return query select * from workspaces where id>coalesce(cursor_id,'') and id<>'demo' order by id limit 20;
  select max(id) into last_id from (select id from workspaces where id>coalesce(cursor_id,'') and id<>'demo' order by id limit 20) s;
  update app_settings set value=jsonb_build_object('id',coalesce(last_id,'')) where key='connection_health_cursor';
end $$;
revoke all on function public.note_connection_health(text,text,text,text,text,text,text,jsonb,text[],text,boolean),
 public.claim_connection_probe(text,text,text),public.connection_health_page() from public,anon,authenticated;
grant execute on function public.note_connection_health(text,text,text,text,text,text,text,jsonb,text[],text,boolean),
 public.claim_connection_probe(text,text,text),public.connection_health_page() to service_role;

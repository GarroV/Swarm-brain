-- Capability status remains independent. Only proven same-connection budget identity deduplicates notices.
create table public.connection_budget_incidents (
 budget_scope text primary key, provider text not null, source text not null, group_id text,
 affected_scopes text[] not null default '{}', started_at timestamptz, next_check_at timestamptz,
 active boolean not null default false, known boolean not null default false,
 generation uuid not null default gen_random_uuid(), event_id uuid,notice_scope text
);
alter table public.connection_budget_incidents enable row level security;
revoke all on public.connection_budget_incidents from public,anon,authenticated;
grant select,insert,update,delete on public.connection_budget_incidents to service_role;
-- Member move: budget identity belongs to provider/source/credential, never follows a person.
alter table public.embedding_incidents add column budget_scope text;
alter table public.telegram_outbox add column health_budget_scope text,
 add column health_budget_generation uuid,add column health_resolution text;
alter table public.allowed_users add column telegram_private_confirmed_at timestamptz;
-- Real accepted current owner notices prove this route; never infer it from numeric equality alone.
update public.allowed_users u set telegram_private_confirmed_at=(
 select max(o.sent_at) from public.telegram_outbox o where o.kind='connection_health_owner'
 and o.recipient_id=u.telegram_id and o.payload->>'chat_id'=u.telegram_id::text and o.sent_at is not null)
 where u.telegram_id=744230399 and u.telegram_chat_id=u.telegram_id;
-- Keep the original held/sent evidence, acknowledge pre-fix unsent quota observations individually.
update public.telegram_outbox o set archived_at=coalesce(o.archived_at,now()),
 health_resolution='known_incident_retained'
 where o.kind='connection_health_owner' and o.sent_at is null and o.health_delivery_claimed_at is null
 and exists(select 1 from public.embedding_incidents i where i.event_id=o.health_event and
 i.reason in ('quota','project_spend_limit_exceeded','insufficient_quota','billing_hard_limit_reached','billing_not_active'));

alter function public.note_connection_health(text,text,text,text,text,text,text,jsonb,text[],text,boolean)
 rename to note_connection_capability_health;
revoke all on function public.note_connection_capability_health(text,text,text,text,text,text,text,jsonb,text[],text,boolean)
 from public,anon,authenticated,service_role;

create function public.note_connection_health(p_scope text,p_source text,p_group text,p_provider text,
 p_capability text,p_reason text,p_evidence text,p_texts jsonb,p_groups text[],p_reserve text default 'unknown',p_ready boolean default true,
 p_budget_scope text default null,p_related_scopes text[] default '{}',p_review_at timestamptz default null,p_budget_texts jsonb default '{}')
returns void language plpgsql security definer set search_path=public as $$
declare b connection_budget_incidents; old_scopes text[]; old_since timestamptz; old_review timestamptz;
 person record; words jsonb; labels text; body text; kind text; capability_event uuid;
begin
 -- Serialize both capability and budget changes in budget -> capability order.
 if p_budget_scope is not null then
   insert into connection_budget_incidents(budget_scope,provider,source,group_id)
   values(p_budget_scope,p_provider,p_source,p_group) on conflict do nothing;
   select * into b from connection_budget_incidents where budget_scope=p_budget_scope for update;
 end if;
 select array_agg(scope_id),min(started_at),max(next_check_at) filter(where reason='project_spend_limit_exceeded')
 into old_scopes,old_since,old_review from embedding_incidents where scope_id=any(p_related_scopes||array[p_scope])
 and capability is distinct from 'auth' and reason in
 ('quota','project_spend_limit_exceeded','insufficient_quota','billing_hard_limit_reached','billing_not_active');
 -- An elapsed legacy window must not replace the current observation's next review.
 if old_review<=now() then old_review:=null; end if;
 perform note_connection_capability_health(p_scope,p_source,p_group,p_provider,p_capability,p_reason,p_evidence,
   p_texts,p_groups,p_reserve,p_ready);
 if p_budget_scope is null then return; end if;
 select event_id into capability_event from embedding_incidents where scope_id=p_scope;
 -- No per-capability quota alarm, or partial budget recovery. Monitoring/state still records every outcome.
 if p_reason='quota' or (p_reason is null and b.active) then
   update telegram_outbox o set archived_at=coalesce(o.archived_at,now()),health_resolution='budget_capability_update'
   where o.health_event=capability_event and o.kind='connection_health_owner' and o.sent_at is null
     and o.health_delivery_claimed_at is null;
 end if;
 update embedding_incidents set budget_scope=p_budget_scope where scope_id=any(p_related_scopes||array[p_scope]);
 if not b.active and old_since is not null then
   update connection_budget_incidents set active=true,known=true,started_at=old_since,
     next_check_at=coalesce(old_review,p_review_at),affected_scopes=old_scopes
     where budget_scope=p_budget_scope returning * into b;
 end if;
 if p_reason='quota' and p_capability<>'auth' then
   if not b.active then
     update connection_budget_incidents set active=true,known=false,generation=gen_random_uuid(),
       started_at=now(),next_check_at=p_review_at,affected_scopes=array[p_scope],event_id=gen_random_uuid(),notice_scope=p_scope
       where budget_scope=p_budget_scope returning * into b;
     kind := 'failure';
   else
     update connection_budget_incidents set affected_scopes=array(select distinct unnest(
       affected_scopes||coalesce(old_scopes,'{}')||array[p_scope])),
       next_check_at=coalesce(old_review,p_review_at,next_check_at)
       where budget_scope=p_budget_scope returning * into b;
   end if;
 end if;
 if b.active and p_capability<>'auth' and p_evidence='confirmed' and p_reason is null and
   not exists(select 1 from embedding_incidents where scope_id=any(b.affected_scopes) and reason is not null) then
   update connection_budget_incidents set active=false,event_id=gen_random_uuid(),notice_scope=p_scope
     where budget_scope=p_budget_scope returning * into b;
   kind := 'recovered';
 end if;
 -- Only the originating generation outcome may release its deferred notice; auth probes cannot.
 if b.event_id is not null and b.notice_scope=p_scope then
   update telegram_outbox o set health_ready=p_ready where o.health_budget_scope=p_budget_scope
   and o.health_event=b.event_id and o.sent_at is null and o.archived_at is null and o.health_delivery_claimed_at is null;
 end if;
 if kind is null then return; end if;
 select u.group_id,coalesce(to_jsonb(p)->>'language',to_jsonb(u)->>'language','ru') lang into person
   from allowed_users u left join user_profiles p using(telegram_id) where u.telegram_id=744230399;
 -- The current non-demo product language defaults to Russian; unknown explicit locale -> English dictionary.
 words := coalesce(p_budget_texts->person.lang,p_budget_texts->'en');
 select string_agg(name,', ' order by id) into labels from
   (select id,regexp_replace(name,'[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}|sk-[A-Za-z0-9_-]+','[redacted]','g') name
     from workspaces where id=any(p_groups) order by id limit 2) w;
 if cardinality(p_groups)>2 then labels:=labels||', …'; end if;
 body := replace(replace(words->>case when kind='failure' then 'waiting' else 'recovered' end,
   '{provider}',p_provider),'{scope}',coalesce(labels,'—'));
 insert into telegram_outbox(recipient_id,group_id,kind,health_event,health_ready,health_budget_scope,health_budget_generation,payload)
 values(744230399,person.group_id,'connection_health_owner',b.event_id,p_ready,p_budget_scope,b.generation,
 jsonb_build_object('chat_id',744230399,'text',left(body,1500),'disable_web_page_preview',true,
 'health_dates',jsonb_build_object('language',person.lang,'since',b.started_at,'next',b.next_check_at)));
end $$;
revoke all on function public.note_connection_health(text,text,text,text,text,text,text,jsonb,text[],text,boolean,text,text[],timestamptz,jsonb)
 from public,anon,authenticated;
grant execute on function public.note_connection_health(text,text,text,text,text,text,text,jsonb,text[],text,boolean,text,text[],timestamptz,jsonb) to service_role;

create or replace function public.claim_connection_notice() returns jsonb language plpgsql
security definer set search_path=public as $$
declare notice telegram_outbox;
begin
 update telegram_outbox set archived_at=now(),last_error='delivery outcome unknown'
 where kind='connection_health_owner' and sent_at is null and archived_at is null
 and health_delivery_claimed_at<now()-interval '1 minute';
 -- Delivery revalidates late binding, generation, current state and known incident status.
 update telegram_outbox o set archived_at=now(),health_resolution='stale_or_known_incident'
 where o.kind='connection_health_owner' and o.sent_at is null and o.archived_at is null
 and o.health_delivery_claimed_at is null and (
   o.created_at < now()-interval '15 minutes' or
   exists(select 1 from allowed_users u where u.telegram_id=744230399 and o.created_at<u.telegram_private_confirmed_at) or
   (o.health_budget_scope is not null and not exists(select 1 from connection_budget_incidents b
     where b.budget_scope=o.health_budget_scope and b.generation=o.health_budget_generation and b.event_id=o.health_event
       and not (b.known and b.active))) or
   (o.health_budget_scope is null and not exists(select 1 from embedding_incidents i where i.event_id=o.health_event)));
 select o.* into notice from telegram_outbox o where o.kind='connection_health_owner'
 and o.sent_at is null and o.archived_at is null and o.health_delivery_claimed_at is null
 and public.connection_notice_due(o.health_ready,o.created_at,now())
 and o.recipient_id=744230399 and o.payload->>'chat_id'='744230399'
 and exists(select 1 from allowed_users u where u.telegram_id=744230399 and u.telegram_chat_id=u.telegram_id
   and u.telegram_private_confirmed_at is not null)
 order by o.id for update skip locked limit 1;
 if not found then return null; end if;
 update telegram_outbox set health_delivery_claimed_at=now() where id=notice.id;
 return jsonb_build_object('id',notice.id,'payload',notice.payload);
end $$;

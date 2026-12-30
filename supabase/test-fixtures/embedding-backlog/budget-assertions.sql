set statement_timeout='10s'; set lock_timeout='2s';
create function pg_temp.check_it(ok boolean,label text) returns void language plpgsql as $$
begin if ok is distinct from true then raise exception 'FAILED: %',label; end if; raise notice 'PASS: %',label; end $$;
create function pg_temp.note(s text,b text,c text,r text,e text,related text[] default '{}') returns void
language sql as $$ select note_connection_health(s,'server',null,'openai',c,r,e,
 '{"en":"capability","ru":"capability"}',array['a','b'],'unsupported',true,b,related,'2027-01-01T00:00:00Z',
 '{"en":{"waiting":"Known budget {scope}: {since}; review {next}","recovered":"Recovered {scope}"},"ru":{"waiting":"Известный лимит {scope}: {since}; проверка {next}","recovered":"Восстановлено {scope}"}}'); $$;
begin;
select pg_temp.check_it(not has_table_privilege('anon','connection_budget_incidents','select')
 and not has_table_privilege('authenticated','connection_budget_incidents','update')
 and not has_function_privilege('anon','note_connection_health(text,text,text,text,text,text,text,jsonb,text[],text,boolean,text,text[],timestamptz,jsonb)','execute')
 and (select relrowsecurity from pg_class where oid='connection_budget_incidents'::regclass),'budget state and RPC remain service-only with RLS');
select pg_temp.check_it((select count(*)=1 from telegram_outbox where sent_at is not null),'real historical receipt preserved');
select pg_temp.check_it((select count(*)=1 from telegram_outbox where health_resolution='known_incident_retained'),'held incident retained with audit resolution');
select pg_temp.note('auth-key1','budget-key1','auth',null,'limited',array['legacy-e','legacy-s','legacy-gate']);
select pg_temp.check_it((select active and known and started_at='2026-12-29T09:00:05Z' and next_check_at='2027-01-01T00:00:00Z'
 from connection_budget_incidents where budget_scope='budget-key1'),'same-credential initial state adopts known quota and original review');
select pg_temp.note('legacy-s','budget-key1','stt','quota','failure',array['legacy-e','legacy-s','legacy-gate']);
select pg_temp.check_it(not exists(select 1 from telegram_outbox where health_budget_scope='budget-key1'),'STT after known embedding quota creates no new alarm');
update embedding_incidents set next_check_at=now()-interval '1 hour' where scope_id='legacy-gate';
select pg_temp.note('legacy-s','budget-key1','stt','quota','failure',array['legacy-e','legacy-s','legacy-gate']);
select pg_temp.check_it((select next_check_at='2027-01-01T00:00:00Z' from connection_budget_incidents
 where budget_scope='budget-key1'),'elapsed legacy review cannot replace a newly scheduled review');
select pg_temp.check_it(claim_connection_notice() is null,'new binding does not release stale first events');
select pg_temp.note('fresh-e','fresh-budget','embeddings','quota','failure');
select pg_temp.note('fresh-s','fresh-budget','stt','quota','failure',array['fresh-e']);
select pg_temp.check_it((select count(*)=1 from telegram_outbox where health_budget_scope='fresh-budget'),'one fresh budget event across two capabilities');
select pg_temp.check_it((select count(*)=2 from embedding_incidents where scope_id in ('fresh-e','fresh-s') and reason='quota'),'capability states remain separate');
select pg_temp.check_it((select payload->>'text' like 'Известный лимит CEE, World:%' and payload->>'text' not like '%Country%'
 from telegram_outbox where health_budget_scope='fresh-budget'),'owner language and compact scope without market list');
select pg_temp.note('fresh-auth','fresh-budget','auth',null,'limited',array['fresh-e','fresh-s']);
select pg_temp.check_it((select active from connection_budget_incidents where budget_scope='fresh-budget'),'models accepted does not recover generation');
select pg_temp.note('fresh-e','fresh-budget','embeddings',null,'confirmed',array['fresh-s']);
select pg_temp.check_it((select active from connection_budget_incidents where budget_scope='fresh-budget'),'one capability success leaves unresolved budget incident open');
select pg_temp.note('fresh-s','fresh-budget','stt',null,'confirmed',array['fresh-e']);
select pg_temp.check_it((select not active from connection_budget_incidents where budget_scope='fresh-budget'),'all affected capabilities confirm recovery');
select pg_temp.check_it((claim_connection_notice()->'payload'->>'text') like 'Восстановлено%','claim discards stale failure and delivers current recovery');
select pg_temp.check_it(claim_connection_notice() is null,'recovery claim is not duplicated');
update allowed_users set telegram_chat_id=null,telegram_private_confirmed_at=null;
select pg_temp.note('late-e','late-budget','embeddings','quota','failure');
update allowed_users set telegram_chat_id=telegram_id,telegram_private_confirmed_at=now()+interval '1 second';
select pg_temp.check_it(claim_connection_notice() is null,'late binding rechecks first-event freshness');
update allowed_users set telegram_private_confirmed_at=now()-interval '1 hour';
select pg_temp.note('different-key-e','different-key-budget','embeddings','quota','failure');
select pg_temp.check_it((select count(*)=1 from telegram_outbox where health_budget_scope='different-key-budget'),'different proven connection has its own incident');
select pg_temp.check_it(claim_connection_notice() is not null,'different connection is not hidden by existing quota');
select note_connection_health('ready-e','server',null,'openai','text','quota','failure','{"en":"capability"}',array['a'],
 'unknown',false,'ready-budget','{}','2027-01-01T00:00:00Z','{"en":{"waiting":"Known"},"ru":{"waiting":"Известный"}}');
select pg_temp.check_it(claim_connection_notice() is null,'deferred router outcome stays unready');
select pg_temp.note('ready-auth','ready-budget','auth',null,'limited');
select pg_temp.check_it(claim_connection_notice() is null,'models probe cannot override router readiness');
select pg_temp.note('ready-e','ready-budget','text','quota','failure');
select pg_temp.check_it(claim_connection_notice() is not null,'same final router port releases one guarded attempt');
select note_connection_health('old-caller','server',null,'openai','text','quota','failure','{"en":"legacy"}',array['a']);
select pg_temp.check_it(exists(select 1 from telegram_outbox o join embedding_incidents i on i.event_id=o.health_event
 where i.scope_id='old-caller' and o.archived_at is null),'optional RPC fields preserve prior caller behavior');
rollback;

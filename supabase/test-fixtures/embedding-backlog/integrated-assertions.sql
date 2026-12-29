set statement_timeout='10s';
set lock_timeout='2s';
create function pg_temp.check_it(ok boolean,label text) returns void language plpgsql as $$
begin if ok is distinct from true then raise exception 'FAILED: %',label; end if; raise notice 'PASS: %',label; end $$;
begin;
insert into entries(id,content,group_id,embedding) values('20000000-0000-0000-0000-000000000001',
  'archive fixture','a',('['||repeat('0,',1535)||'1]')::vector);
update entries set archived_at=now() where id='20000000-0000-0000-0000-000000000001';
select pg_temp.check_it((select embedding is not null from entries where id='20000000-0000-0000-0000-000000000001'),
  'archive retains vector; SQL archive filters remain load-bearing');
select pg_temp.check_it(not exists(select 1 from embedding_jobs where entry_id='20000000-0000-0000-0000-000000000001'),
  'archive cancels durable job while retaining stored vector');
select pg_temp.check_it(claim_embedding_scope('manual-synthetic','server',null),'integrated initial claim');
select note_embedding_scope('manual-synthetic','project_spend_limit_exceeded',now()+interval '3 days');
select pg_temp.check_it(not claim_embedding_scope('manual-synthetic','server',null,true),'manual cannot repeat recent probe');
update embedding_incidents set last_checked_at=now()-interval '16 minutes' where scope_id='manual-synthetic';
select pg_temp.check_it(claim_embedding_scope('manual-synthetic','server',null,true),'manual uses same cooldown lease');
select pg_temp.check_it(not claim_embedding_scope('manual-synthetic','server',null,true),'parallel manual is coalesced');
insert into allowed_users values (744230399,'a',true,744230399);
insert into user_profiles values (744230399,'en');
insert into workspaces(id,name,allowed_markets) values('a','Synthetic A',array['XX']);
select note_connection_health('connection:synthetic','server',null,'openai','embeddings','quota','failure',
  '{"en":"Content saved. Known since 2026; review 2027. {scope}"}',array['a'],'unsupported');
select note_connection_health('connection:synthetic','server',null,'openai','embeddings','quota','failure',
  '{"en":"Content saved. Known since 2026; review 2027. {scope}"}',array['a'],'unsupported');
select pg_temp.check_it((select count(*)=1 from telegram_outbox),'139+140 repeated quota has one owner event');
select note_connection_health('connection:synthetic','server',null,'openai','embeddings',null,'limited',
  '{"en":"must not recover"}',array['a'],'unsupported');
select pg_temp.check_it((select reason='quota' from embedding_incidents where scope_id='connection:synthetic'),
  'limited evidence does not close embedding incident');
select note_connection_health('connection:synthetic','server',null,'openai','embeddings',null,'confirmed',
  '{"en":"Recovered {scope}"}',array['a'],'unsupported');
select pg_temp.check_it((select count(*)=2 from telegram_outbox),'actual success adds one recovery');
select pg_temp.check_it(claim_connection_notice() is not null,'minute lane shares owner event claim');
select pg_temp.check_it(claim_connection_notice() is not null,'minute lane can claim recovery');
select pg_temp.check_it(claim_connection_notice() is null,'no second delivery claim');
rollback;

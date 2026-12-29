set statement_timeout='10s';
set lock_timeout='2s';
create function pg_temp.check_it(ok boolean,label text) returns void language plpgsql as $$
begin if ok is distinct from true then raise exception 'FAILED: %',label; end if; raise notice 'PASS: %',label; end $$;
begin;
insert into entries(id,content,group_id) values ('10000000-0000-0000-0000-000000000001','synthetic source','a');
set constraints all immediate;
select pg_temp.check_it((select count(*)=1 from embedding_jobs),'source and outbox commit together');
select pg_temp.check_it(not has_table_privilege('authenticated','embedding_jobs','SELECT'),'queue ACL');
select pg_temp.check_it(not has_function_privilege('authenticated','claim_embedding_job(text[])','EXECUTE'),'RPC ACL');
select pg_temp.check_it((select relrowsecurity from pg_class where oid='embedding_jobs'::regclass),'queue RLS');
create temp table first_claim as select claim_embedding_job() as j;
update entries set content=content;
select pg_temp.check_it((select token=(select (j->>'token')::uuid from first_claim) from embedding_jobs),
  'idempotent source update preserves existing lease');
select pg_temp.check_it(claim_embedding_job() is null,'active lease coalesces concurrent claims');
update embedding_jobs set lease_until=now()-interval '1 second';
create temp table second_claim as select claim_embedding_job() as j;
select pg_temp.check_it(not finish_embedding_job((j->>'id')::uuid,(j->>'version')::uuid,(j->>'token')::uuid,
  ('['||repeat('0,',1535)||'1]')),'crashed old worker cannot apply') from first_claim;
update entries set content='edited source' where group_id='a';
select pg_temp.check_it(not finish_embedding_job((j->>'id')::uuid,(j->>'version')::uuid,(j->>'token')::uuid,
  ('['||repeat('0,',1535)||'1]')),'edited source rejects stale embedding') from second_claim;
create temp table third_claim as select claim_embedding_job() as j;
update entries set group_id='b';
select pg_temp.check_it(not finish_embedding_job((j->>'id')::uuid,(j->>'version')::uuid,(j->>'token')::uuid,
  ('['||repeat('0,',1535)||'1]')),'tenant move rejects stale embedding') from third_claim;
create temp table fourth_claim as select claim_embedding_job() as j;
select pg_temp.check_it(finish_embedding_job((j->>'id')::uuid,(j->>'version')::uuid,(j->>'token')::uuid,
  ('['||repeat('0,',1535)||'1]')),'current source applies result') from fourth_claim;
select pg_temp.check_it(not finish_embedding_job((j->>'id')::uuid,(j->>'version')::uuid,(j->>'token')::uuid,
  ('['||repeat('0,',1535)||'1]')),'repeated completion is idempotent') from fourth_claim;
select pg_temp.check_it((select count(*)=0 from embedding_jobs),'completed job removed');
update entries set content='new version';
create temp table archived_claim as select claim_embedding_job() as j;
update entries set archived_at=now();
select pg_temp.check_it(not finish_embedding_job((j->>'id')::uuid,(j->>'version')::uuid,(j->>'token')::uuid,
  ('['||repeat('0,',1535)||'1]')),'archived source cannot resurrect') from archived_claim;
select pg_temp.check_it((select count(*)=0 from embedding_jobs),'archive cancels queued source');
rollback;

begin;
insert into entries(content,group_id) select 'historical synthetic '||n,'a' from generate_series(1,105) n;
delete from embedding_jobs;
select pg_temp.check_it(reconcile_embedding_jobs()=100,'historical reconciliation bounded to 100');
select pg_temp.check_it(reconcile_embedding_jobs()=5,'reconciliation checkpoint advances');
select pg_temp.check_it(reconcile_embedding_jobs()=0,'reconciliation has no duplicates');
create temp table retry_claim as select claim_embedding_job() as j;
select finish_embedding_job((j->>'id')::uuid,(j->>'version')::uuid,(j->>'token')::uuid,null) from retry_claim;
select pg_temp.check_it((select count(*)=105 from embedding_jobs),'failed request preserves durable tail');
select pg_temp.check_it((select available_at>now() and token is null from embedding_jobs where entry_id=
  (select (j->>'id')::uuid from retry_claim)),'retry releases lease and applies backoff');
delete from entries where id=(select (j->>'id')::uuid from retry_claim);
select pg_temp.check_it((select count(*)=104 from embedding_jobs),'physical deletion cascades without resurrection');
rollback;

begin;
insert into allowed_users values (123,'a',true);
insert into user_profiles values (123,'en');
select pg_temp.check_it(claim_embedding_scope('synthetic-credential','workspace','a'),'first credential allowed');
select note_embedding_scope('synthetic-credential','project_spend_limit_exceeded',now()+interval '3 days');
select enqueue_embedding_notice('synthetic-credential','{"en":{"waiting":"known {since}; next {next}","failure":"different {reason}","recovered":"recovered"}}');
select note_embedding_scope('synthetic-credential','project_spend_limit_exceeded',now()+interval '3 days');
select enqueue_embedding_notice('synthetic-credential','{"en":{"waiting":"duplicate"}}');
select pg_temp.check_it((select count(*)=1 from telegram_outbox),'continuing quota has one notification');
select pg_temp.check_it(not claim_embedding_scope('synthetic-credential','workspace','a'),'month cooldown prevents requests');
update embedding_incidents set next_check_at=now()-interval '1 second';
select pg_temp.check_it(claim_embedding_scope('synthetic-credential','workspace','a'),'due month review admitted');
select pg_temp.check_it(not claim_embedding_scope('synthetic-credential','workspace','a'),'due review coalesces');
select note_embedding_scope('synthetic-credential','project_spend_limit_exceeded',now()+interval '1 month');
select pg_temp.check_it((select next_check_at<=now()+interval '6 hours' from embedding_incidents),'continued quota bounded backoff');
select pg_temp.check_it(claim_embedding_scope('new-synthetic-credential','workspace','a'),'key rotation bypasses old cooldown');
select note_embedding_scope('synthetic-credential','http_401',now()+interval '15 minutes');
select enqueue_embedding_notice('synthetic-credential','{"en":{"failure":"different {reason}"}}');
select pg_temp.check_it((select count(*)=2 from telegram_outbox),'different failure is a new event');
select note_embedding_scope('synthetic-credential',null,now());
select enqueue_embedding_notice('synthetic-credential','{"en":{"recovered":"recovered"}}');
select note_embedding_scope('synthetic-credential',null,now());
select enqueue_embedding_notice('synthetic-credential','{"en":{"recovered":"duplicate"}}');
select pg_temp.check_it((select count(*)=3 from telegram_outbox),'one recovery event');
select note_embedding_scope('synthetic-credential','project_spend_limit_exceeded',now()+interval '3 days');
select enqueue_embedding_notice('synthetic-credential','{"en":{"waiting":"new incident"}}');
select pg_temp.check_it((select count(*)=4 from telegram_outbox),'new incident can alert again');
rollback;

begin;
select note_connection_health('synthetic-parallel','server',null,'openai','text','auth','failure','{"en":"Parallel {scope}"}',array['synthetic-rs','synthetic-hr']);
select pg_sleep(0.2);
commit;

create table workspaces(id text primary key,openai_key_disabled boolean default false);
create table workspace_text_provider(group_id text primary key,provider text,model text,reserve_enabled boolean,reserve_model text);
create table workspace_secrets(group_id text,kind text,ciphertext text,iv text,key_version integer,last4 text,checked_at timestamptz,check_status text);
create table model_usage(id integer);
insert into workspaces(id,openai_key_disabled) values ('active',false),('disabled',true),('deleted',false),('missing',false),('untouched',false);
insert into workspace_text_provider values ('active','openai','gpt-4o-mini',true,'claude-haiku-5-5'),('deleted','disabled',null,false,null),('missing','openai','gpt-4o-mini',false,null);
insert into workspace_secrets(group_id,kind,ciphertext,iv,key_version) values ('active','openai','synthetic-ciphertext','synthetic-iv',1),('active','anthropic','synthetic-ciphertext-2','synthetic-iv',1);

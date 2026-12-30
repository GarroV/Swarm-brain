do $$ begin
 assert (select count(*)=4 from workspace_ai_policy),'only configured scopes migrate';
 assert (select count(*)=0 from workspace_ai_connections where ciphertext is not null),'no ciphertext copies';
 assert (select count(*)=4 from workspace_ai_connections where group_id='active' and enabled),'active primary/reserve/audio/embedding retained';
 assert (select count(*)=0 from workspace_ai_connections where group_id='disabled' and enabled),'explicit disable retained';
 assert (select not enabled from workspace_ai_connections where group_id='deleted' and capabilities @> array['text']),'deleted text stays disabled';
 assert (select source='workspace' and legacy_kind='openai' from workspace_ai_connections where group_id='missing' and capabilities @> array['text']),'missing explicit key cannot inherit server';
 assert not has_table_privilege('authenticated','workspace_ai_connections','select'),'client cannot read vault';
 assert not has_table_privilege('anon','workspace_ai_policy','insert'),'anon cannot configure';
end $$;
begin;
set local role authenticated;
-- Permission denial is asserted by has_table_privilege above; no secret rows are queried.
rollback;
delete from workspace_ai_connections where group_id='active';
do $$ begin
 assert exists(select 1 from workspace_ai_policy where group_id='active'),'last deletion retains opt-out';
 assert (select count(*)=0 from workspace_secrets),'final reference deletion removes vault key';
end $$;

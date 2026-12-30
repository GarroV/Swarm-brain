set statement_timeout='10s';
insert into workspaces values('a','CEE',array['Country1','Country2','Country3']),('b','World',array['Country4']);
insert into allowed_users(telegram_id,group_id,is_admin,telegram_chat_id) values(744230399,'a',true,null);
insert into user_profiles values(744230399,'ru');
select note_connection_health('legacy-e','server',null,'openai','embeddings','quota','failure',
 '{"en":"legacy","ru":"legacy"}',array['a','b'],'unsupported');
select note_connection_health('legacy-s','server',null,'openai','stt','quota','failure',
 '{"en":"legacy","ru":"legacy"}',array['a','b'],'unknown');
update embedding_incidents set started_at='2026-12-29T09:00:05Z';
insert into embedding_incidents(scope_id,source,reason,started_at,next_check_at)
 values('legacy-gate','server','project_spend_limit_exceeded','2026-12-29T09:00:05Z','2027-01-01T00:00:00Z');
update telegram_outbox set created_at=now()-interval '5 hours';
update telegram_outbox set archived_at=now(),last_error='release acceptance hold; not sent'
 where health_event=(select event_id from embedding_incidents where scope_id='legacy-e');
update allowed_users set telegram_chat_id=telegram_id;
update telegram_outbox set sent_at=now()-interval '1 hour',health_delivery_claimed_at=now()-interval '1 hour'
 where health_event=(select event_id from embedding_incidents where scope_id='legacy-s');

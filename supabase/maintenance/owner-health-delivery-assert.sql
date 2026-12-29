create function pg_temp.check_delivery(ok boolean,label text) returns void language plpgsql as $$
begin if ok is distinct from true then raise exception 'Delivery assertion: %',label; end if; end $$;
select pg_temp.check_delivery(connection_notice_due(true,'2030-01-01 00:00:01Z','2030-01-01 00:00:01Z'),'ready event immediately eligible');
select pg_temp.check_delivery(not connection_notice_due(false,'2030-01-01 00:00:01Z','2030-01-01 00:03:00.999Z'),'reserve not due before180s');
select pg_temp.check_delivery(connection_notice_due(false,'2030-01-01 00:00:01Z','2030-01-01 00:03:01Z'),'reserve due exactly at180s');
select pg_temp.check_delivery(connection_notice_due(false,'2030-01-01 00:00:01Z','2030-01-01 00:04:00Z'),'nearest minute opportunity after eligibility');
insert into allowed_users values(744230399,744230399,'synthetic');
insert into telegram_outbox(recipient_id,kind,payload,created_at,health_ready)
values(744230399,'connection_health_owner','{"chat_id":744230399,"text":"Synthetic"}',now()-interval '181 seconds',false);
select pg_temp.check_delivery(claim_connection_notice() is not null,'crashed pending reserve claimed independently of hourly provider scan');
select pg_temp.check_delivery(claim_connection_notice() is null,'restart/concurrent sender cannot reclaim attempt');
update telegram_outbox set health_delivery_claimed_at=now()-interval '61 seconds';
select pg_temp.check_delivery(claim_connection_notice() is null,'ambiguous stale attempt cannot resend');
select pg_temp.check_delivery((select archived_at is not null and last_error='delivery outcome unknown' from telegram_outbox),'ambiguous attempt durably archived');
select pg_temp.check_delivery(position('/scriba-dispatch?action=owner-health' in pg_get_functiondef('public.scriba_push_tick()'::regprocedure))>0,'minute product tick invokes separate owner transport lane');
select pg_temp.check_delivery(position('runConnectionHealthTick' in pg_get_functiondef('public.scriba_push_tick()'::regprocedure))=0,'minute lane never runs hourly probes');
select 'owner delivery: 10 SQL assertions passed';

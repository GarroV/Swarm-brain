-- Reuse the existing scriba-push-delivery minute schedule and authenticated transport.
-- This migration does not register/enable a cron job or probe any provider.
create function public.connection_notice_due(p_ready boolean,p_created timestamptz,p_now timestamptz default now())
returns boolean language sql immutable set search_path='' as $$
  select p_ready or p_created<=p_now-interval '3 minutes';
$$;
revoke all on function public.connection_notice_due(boolean,timestamptz,timestamptz) from public,anon,authenticated;
grant execute on function public.connection_notice_due(boolean,timestamptz,timestamptz) to service_role;

create or replace function public.claim_connection_notice() returns jsonb language plpgsql
security definer set search_path=public as $$
declare notice telegram_outbox;
begin
  update telegram_outbox set archived_at=now(),last_error='delivery outcome unknown'
    where kind='connection_health_owner' and sent_at is null and archived_at is null
      and health_delivery_claimed_at<now()-interval '1 minute';
  select o.* into notice from telegram_outbox o
    where o.kind='connection_health_owner' and o.sent_at is null and o.archived_at is null
      and o.health_delivery_claimed_at is null
      and public.connection_notice_due(o.health_ready,o.created_at,now())
      and o.recipient_id=744230399 and o.payload->>'chat_id'='744230399'
      and exists(select 1 from allowed_users au where au.telegram_id=744230399
        and au.telegram_chat_id=au.telegram_id)
    order by o.id for update skip locked limit 1;
  if not found then return null; end if;
  update telegram_outbox set health_delivery_claimed_at=now() where id=notice.id;
  return jsonb_build_object('id',notice.id,'payload',notice.payload);
end $$;

-- Original integration/calendar branches are retained. The owner lane is independently due,
-- so it also runs when no meetings/calendar signals exist and never runs provider health probes.
create or replace function public.scriba_push_tick() returns void
language plpgsql security definer set search_path='' as $$
declare api_url text; signal_secret text;
begin
  if to_regclass('vault.decrypted_secrets') is null then return; end if;
  select decrypted_secret into api_url from vault.decrypted_secrets where name='scriba_functions_url' limit 1;
  select decrypted_secret into signal_secret from vault.decrypted_secrets where name='scriba_signal_secret' limit 1;
  if api_url is null or signal_secret is null then return; end if;
  if exists(select 1 from public.telegram_outbox o where o.kind='connection_health_owner'
    and o.sent_at is null and o.archived_at is null and o.health_delivery_claimed_at is null
    and public.connection_notice_due(o.health_ready,o.created_at,now())
    and o.recipient_id=744230399 and o.payload->>'chat_id'='744230399'
    and exists(select 1 from public.allowed_users au where au.telegram_id=744230399
      and au.telegram_chat_id=au.telegram_id))
    or exists(select 1 from public.telegram_outbox o where o.kind='connection_health_owner'
      and o.sent_at is null and o.archived_at is null and o.health_delivery_claimed_at<now()-interval '1 minute') then
    perform net.http_post(url:=api_url||'/scriba-dispatch?action=owner-health',
      headers:=jsonb_build_object('Content-Type','application/json','X-Scriba-Signal-Secret',signal_secret),
      body:='{}'::jsonb,timeout_milliseconds:=45000);
  end if;
  if exists(select 1 from public.scriba_signal_outbox where notified_at is null and finished_at is null
    and available_at<=now() and (lease_until is null or lease_until<=now())) then
    perform net.http_post(url:=api_url||'/scriba-dispatch',
      headers:=jsonb_build_object('Content-Type','application/json','X-Scriba-Signal-Secret',signal_secret),
      body:='{}'::jsonb,timeout_milliseconds:=45000);
  end if;
  if to_regclass('public.calendar_push_controls') is not null then
    if exists(select 1 from public.calendar_push_controls
      where (generation>processed_generation or refresh_after<=now()) and next_attempt_at<=now()
        and (lease_until is null or lease_until<now()))
      or exists(select 1 from public.calendar_watch_channels where state='stopping' or expires_at<=now())
      or exists(select 1 from public.calendar_push_skips where reported_at is null and due_at<=now() and expires_at>now())
      or exists(select 1 from public.meeting_calendar_jobs where arrival_checked_at is null
        and taken_at<=now()-interval '6 minutes' and ends_at>now()) then
      perform net.http_post(url:=api_url||'/calendar-push?action=maintain',
        headers:=jsonb_build_object('Content-Type','application/json','X-Scriba-Signal-Secret',signal_secret),
        body:='{}'::jsonb,timeout_milliseconds:=120000);
    end if;
  end if;
end $$;
revoke all on function public.scriba_push_tick() from public,anon,authenticated;

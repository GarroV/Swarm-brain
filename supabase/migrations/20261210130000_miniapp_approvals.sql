-- Browser approval of one Telegram session. No browser/session credentials in links.
create table public.miniapp_approvals (
  id uuid primary key default gen_random_uuid(),
  telegram_id bigint not null references public.allowed_users(telegram_id) on delete cascade,
  session_hash text not null check (session_hash ~ '^[a-f0-9]{64}$'),
  created_at timestamptz not null default now(),
  expires_at timestamptz not null default (now() + interval '5 minutes'),
  approved_at timestamptz,
  consumed_at timestamptz
);
alter table public.miniapp_approvals enable row level security;
revoke all on public.miniapp_approvals from anon, authenticated;
grant all on public.miniapp_approvals to service_role;
create index miniapp_approvals_person_created on public.miniapp_approvals(telegram_id, created_at);
comment on table public.miniapp_approvals is
  'Five-minute, one-use browser second-step approvals bound to a specific Telegram session hash. Service-role only.';

create function public.start_miniapp_approval(p_telegram_id bigint, p_session_hash text)
returns uuid language plpgsql security invoker set search_path = public as $$
declare request_id uuid;
begin
  perform pg_advisory_xact_lock(p_telegram_id);
  delete from public.miniapp_approvals where expires_at < now() - interval '1 day';
  select id into request_id from public.miniapp_approvals
    where telegram_id = p_telegram_id and session_hash = p_session_hash
      and consumed_at is null and expires_at > now()
    order by created_at desc limit 1;
  if request_id is not null then return request_id; end if;
  if (select count(*) from public.miniapp_approvals
      where telegram_id = p_telegram_id and created_at > now() - interval '10 minutes') >= 5 then
    return null;
  end if;
  insert into public.miniapp_approvals(telegram_id, session_hash)
    values (p_telegram_id, p_session_hash) returning id into request_id;
  return request_id;
end;
$$;
revoke all on function public.start_miniapp_approval(bigint, text) from public, anon, authenticated;
grant execute on function public.start_miniapp_approval(bigint, text) to service_role;

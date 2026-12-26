-- Account approval: a new account can use nothing until it is approved.
-- Paste this into the Supabase SQL editor after every earlier file. Running it twice is harmless.
-- Run it again if 20261230090000_family_view.sql is ever run again, because that one brings back its own version of two
-- functions here.
--
-- To approve someone: Table Editor > account_approvals, and set approved to true. Set it to false to block them again.
-- Their data is kept.
--
-- Accounts that exist when this first runs are approved.

do $$
declare
  v_missing text;
begin
  select string_agg(f.file, ', ' order by f.file) into v_missing
  from (values
    ('20261218150000_people.sql', to_regclass('public.people') is null),
    ('20261218190000_month_opening_balances.sql', to_regclass('public.month_opening_balances') is null),
    ('20261226120000_statement_uploads.sql', to_regclass('public.statement_uploads') is null),
    ('20261227090000_investments.sql', to_regclass('public.investments') is null),
    ('20261228090000_recurring_entries.sql', to_regprocedure('public.add_recurring_entries(date)') is null),
    ('20261228150000_net_worth.sql', to_regclass('public.investment_values') is null),
    ('20261229090000_savings_pots.sql', to_regclass('public.savings_pots') is null),
    ('20261230090000_family_view.sql', to_regclass('public.family_links') is null),
    ('20261230120000_recurring_frequencies.sql', to_regprocedure('public.recurring_cadences()') is null)
  ) as f (file, missing)
  where f.missing;
  if v_missing is not null then
    raise exception using message = 'Run these files before this one, in this order: ' || v_missing;
  end if;
end $$;

-- ---------------------------------------------------------------- The list of accounts

do $$
begin
  if to_regclass('public.account_approvals') is null then
    create table public.account_approvals (
      user_id uuid primary key references public.profiles (id) on delete cascade,
      username text not null,
      requested_at timestamptz not null default now(),
      approved boolean not null default false
    );
    -- Only when the table is new, so that running this file again approves nobody.
    insert into public.account_approvals (user_id, username, requested_at, approved)
    select id, username, created_at, true from public.profiles;
  end if;
end $$;

-- Nobody can read or change this through the app, not even their own row.
alter table public.account_approvals enable row level security;
alter table public.account_approvals force row level security;
revoke all on public.account_approvals from public, anon, authenticated;

-- Lists each new account as waiting, and keeps the username up to date.
create or replace function public.list_account_for_approval()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $fn$
begin
  insert into public.account_approvals (user_id, username) values (new.id, new.username)
  on conflict (user_id) do update set username = excluded.username;
  return null;
end;
$fn$;
revoke all on function public.list_account_for_approval() from public, anon, authenticated;

drop trigger if exists profiles_list_for_approval on public.profiles;
create trigger profiles_list_for_approval
after insert or update of username on public.profiles
for each row execute function public.list_account_for_approval();

-- True when the caller's own account is approved. The app asks this at sign-in, and every table's rule below uses it.
create or replace function public.account_approved()
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $fn$
  select exists (select 1 from public.account_approvals where user_id = auth.uid() and approved);
$fn$;
revoke all on function public.account_approved() from public, anon;
grant execute on function public.account_approved() to authenticated;

-- ---------------------------------------------------------------- Every table

-- A restrictive policy must pass as well as the own-row policies, so it only ever takes access away.
-- Views and the other functions run as the caller, so this covers them too. A table added later needs the same policy.
do $$
declare
  t text;
begin
  for t in
    select c.relname from pg_class c
    where c.relnamespace = 'public'::regnamespace and c.relkind in ('r', 'p') and c.relrowsecurity and c.relname <> 'account_approvals'
  loop
    execute format('drop policy if exists approved_accounts_only on public.%I', t);
    execute format(
      'create policy approved_accounts_only on public.%I as restrictive for all to authenticated using ((select public.account_approved())) with check ((select public.account_approved()))',
      t
    );
  end loop;
end $$;

-- ---------------------------------------------------------------- Family, whose functions do not run as the caller

-- As before, except that an account that is not approved has no partner. That closes family_view, add_family_entry,
-- remove_family_entry and stop_family to it.
create or replace function public.family_partner(p_user uuid)
returns uuid
language sql
stable
security definer
set search_path = public, pg_temp
as $fn$
  select case when l.inviter_id = p_user then l.invitee_id else l.inviter_id end
  from public.family_links l
  where l.accepted_at is not null and l.ended_at is null and p_user in (l.inviter_id, l.invitee_id)
    and exists (select 1 from public.account_approvals a where a.user_id = p_user and a.approved)
  limit 1;
$fn$;
revoke all on function public.family_partner(uuid) from public, anon, authenticated;

-- As before, except that it tells an account that is not approved nothing, including who has invited it.
create or replace function public.family_status()
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $fn$
declare
  v_me uuid := auth.uid();
  v_partner uuid;
begin
  if v_me is null then
    raise exception 'Not authenticated';
  end if;
  if not public.account_approved() then
    raise exception 'Account not approved';
  end if;
  v_partner := public.family_partner(v_me);
  return jsonb_build_object(
    'partner', (select jsonb_build_object('name', coalesce(nullif(trim(p.display_name), ''), p.username), 'username', p.username) from public.profiles p where p.id = v_partner),
    -- Looks the same whether the username exists, the invite is unanswered, or it was declined.
    'sent', (select jsonb_build_object('id', l.id, 'username', l.username) from public.family_links l
      where l.inviter_id = v_me and l.accepted_at is null and l.ended_at is null and l.created_at > now() - interval '30 days' limit 1),
    'received', coalesce((select jsonb_agg(jsonb_build_object('id', l.id, 'name', coalesce(nullif(trim(p.display_name), ''), p.username), 'username', p.username) order by l.created_at)
      from public.family_links l join public.profiles p on p.id = l.inviter_id
      where l.invitee_id = v_me and l.accepted_at is null and l.declined_at is null and l.ended_at is null and l.created_at > now() - interval '30 days'), '[]'::jsonb)
  );
end;
$fn$;
revoke all on function public.family_status() from public, anon;
grant execute on function public.family_status() to authenticated;

-- Covers inviting, answering and cancelling. An invite to someone who is waiting is kept, and shows once they are approved.
create or replace function public.check_family_approval()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $fn$
begin
  if auth.uid() is not null and not public.account_approved() then
    raise exception 'Account not approved';
  end if;
  if tg_op = 'UPDATE' and new.accepted_at is not null and old.accepted_at is null
    and not exists (select 1 from public.account_approvals where user_id = new.inviter_id and approved) then
    raise exception 'This invite is no longer open';
  end if;
  return new;
end;
$fn$;
revoke all on function public.check_family_approval() from public, anon, authenticated;

drop trigger if exists family_links_approved on public.family_links;
create trigger family_links_approved
before insert or update on public.family_links
for each row execute function public.check_family_approval();

notify pgrst, 'reload schema';

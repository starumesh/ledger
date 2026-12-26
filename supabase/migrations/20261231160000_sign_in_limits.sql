-- Limits on signing in and creating accounts, and three smaller gaps closed.
-- Paste this into the Supabase SQL editor after every earlier file, and before deploying the sign-in functions that use it.
-- Running it twice is harmless.
--
-- To let someone try again at once after too many wrong passwords, run this in the SQL editor with their username:
--   delete from account_tries where username = 'their_username';

do $$
begin
  if to_regclass('public.temporary_passwords') is null then
    raise exception using message = 'Run this file before this one: 20261231120000_account_help.sql';
  end if;
end $$;

-- ---------------------------------------------------------------- Tries

-- One row for each wrong password and each account someone tries to create. Rows are erased after a day.
create table if not exists public.account_tries (
  id bigint generated always as identity primary key,
  kind text not null check (kind in ('sign_in', 'sign_up')),
  -- As typed, so it may not belong to any account. Empty for sign_up.
  username text not null default '',
  -- The network address it came from, or empty when that is not known.
  address text not null default '',
  tried_at timestamptz not null default now()
);
create index if not exists account_tries_username_idx on public.account_tries (kind, username, tried_at);
create index if not exists account_tries_address_idx on public.account_tries (kind, address, tried_at);
create index if not exists account_tries_age_idx on public.account_tries (tried_at);

-- Nobody can read or change these through the app.
alter table public.account_tries enable row level security;
alter table public.account_tries force row level security;
revoke all on public.account_tries from public, anon, authenticated;
drop policy if exists approved_accounts_only on public.account_tries;
create policy approved_accounts_only on public.account_tries as restrictive for all to authenticated
  using ((select public.account_approved())) with check ((select public.account_approved()));

-- Says whether a password may be checked now, and counts the try before it is checked, so that many sent at once are all
-- counted. A refused try is not counted, so waiting always works. Limits on wrong passwords:
--   10 in 15 minutes for one username from one address
--   40 an hour for one username from everywhere
--   100 an hour from one address, for all usernames. Many people can share an address, so this one is high.
create or replace function public.start_sign_in(p_username text, p_address text)
returns boolean
language plpgsql
security definer
set search_path = public, pg_temp
as $fn$
declare
  v_username text := left(lower(trim(coalesce(p_username, ''))), 30);
  v_address text := left(trim(coalesce(p_address, '')), 64);
begin
  perform pg_advisory_xact_lock(hashtextextended('sign_in:' || v_username, 0));
  delete from public.account_tries where tried_at < now() - interval '1 day';
  if (select count(*) from public.account_tries where kind = 'sign_in' and username = v_username and address = v_address and tried_at > now() - interval '15 minutes') >= 10
    or (select count(*) from public.account_tries where kind = 'sign_in' and username = v_username and tried_at > now() - interval '1 hour') >= 40
    or (v_address <> '' and (select count(*) from public.account_tries where kind = 'sign_in' and address = v_address and tried_at > now() - interval '1 hour') >= 100) then
    return false;
  end if;
  insert into public.account_tries (kind, username, address) values ('sign_in', v_username, v_address);
  return true;
end;
$fn$;

-- The password was right, so the tries for this username from this address no longer count. Those from elsewhere still do.
create or replace function public.sign_in_worked(p_username text, p_address text)
returns void
language sql
security definer
set search_path = public, pg_temp
as $fn$
  delete from public.account_tries
  where kind = 'sign_in' and username = left(lower(trim(coalesce(p_username, ''))), 30) and address = left(trim(coalesce(p_address, '')), 64);
$fn$;

-- Says whether another account may be created now, and counts it: 20 an hour from one address, and 300 an hour in all.
create or replace function public.start_sign_up(p_address text)
returns boolean
language plpgsql
security definer
set search_path = public, pg_temp
as $fn$
declare
  v_address text := left(trim(coalesce(p_address, '')), 64);
begin
  perform pg_advisory_xact_lock(hashtextextended('sign_up', 0));
  delete from public.account_tries where tried_at < now() - interval '1 day';
  if (v_address <> '' and (select count(*) from public.account_tries where kind = 'sign_up' and address = v_address and tried_at > now() - interval '1 hour') >= 20)
    or (select count(*) from public.account_tries where kind = 'sign_up' and tried_at > now() - interval '1 hour') >= 300 then
    return false;
  end if;
  insert into public.account_tries (kind, address) values ('sign_up', v_address);
  return true;
end;
$fn$;

-- Only the sign-in functions on the server can call these.
do $$
declare
  f text;
begin
  foreach f in array array['start_sign_in(text, text)', 'sign_in_worked(text, text)', 'start_sign_up(text)'] loop
    execute format('revoke all on function public.%s from public, anon, authenticated', f);
    if exists (select 1 from pg_roles where rolname = 'service_role') then
      execute format('grant execute on function public.%s to service_role', f);
    end if;
  end loop;
end $$;

-- ---------------------------------------------------------------- Smaller gaps

-- A person could overwrite the internal sign-in address on their own profile. They can change only what Settings offers.
revoke insert, update, delete on public.profiles from authenticated;
grant update (username, display_name, preferred_currency, timezone) on public.profiles to authenticated;

-- People who are not signed in need no table or view. Some made later were given to them by the project's defaults.
revoke all on all tables in schema public from anon;
alter default privileges in schema public revoke all on tables from anon;

notify pgrst, 'reload schema';

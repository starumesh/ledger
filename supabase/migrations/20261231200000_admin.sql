-- The People screen, for whoever runs this ledger: approving accounts, helping people who cannot sign in, and a count for the
-- bell. Also lets people delete their own account.
-- The publish workflow runs this. By hand, paste it into the Supabase SQL editor after every earlier file. Running it twice
-- is harmless.
--
-- To give someone the People screen, run this in the SQL editor with their username:
--   select make_admin('their_username');
-- To take it away:  delete from account_admins where user_id = (select id from profiles where username = 'their_username');
-- Neither can be done from the app.

do $$
begin
  if to_regclass('public.account_tries') is null then
    raise exception using message = 'Run this file before this one: 20261231160000_sign_in_limits.sql';
  end if;
end $$;

create table if not exists public.account_admins (
  user_id uuid primary key references public.profiles (id) on delete cascade,
  added_at timestamptz not null default now()
);
alter table public.account_admins enable row level security;
alter table public.account_admins force row level security;
revoke all on public.account_admins from public, anon, authenticated;
drop policy if exists approved_accounts_only on public.account_admins;
create policy approved_accounts_only on public.account_admins as restrictive for all to authenticated
  using ((select public.account_approved())) with check ((select public.account_approved()));

-- Kept from the first approval on, so that an account that was only blocked is never taken for one that never got in.
alter table public.account_approvals add column if not exists first_approved_at timestamptz;
update public.account_approvals set first_approved_at = now() where approved and first_approved_at is null;

create or replace function public.keep_first_approval()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $fn$
begin
  if new.approved and new.first_approved_at is null then
    new.first_approved_at := now();
  end if;
  return new;
end;
$fn$;
drop trigger if exists account_approvals_first on public.account_approvals;
create trigger account_approvals_first
before insert or update on public.account_approvals
for each row execute function public.keep_first_approval();

-- ---------------------------------------------------------------- What the project owner can call, in the SQL editor

create or replace function public.make_admin(p_username text)
returns text
language plpgsql
security definer
set search_path = public, pg_temp
as $fn$
declare
  v_user uuid;
  v_username text;
begin
  select id, username into v_user, v_username from public.profiles where lower(username) = lower(trim(p_username));
  if v_user is null then
    raise exception using message = 'No account has the username ' || coalesce(p_username, '');
  end if;
  update public.account_approvals set approved = true where user_id = v_user and not approved;
  insert into public.account_admins (user_id) values (v_user) on conflict do nothing;
  return v_username || ' can now open the People screen.';
end;
$fn$;

-- ---------------------------------------------------------------- What the app can call

-- True when the caller runs this ledger. Someone whose approval was taken away does not.
create or replace function public.is_admin()
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $fn$
  select exists (
    select 1 from public.account_admins a join public.account_approvals p on p.user_id = a.user_id
    where a.user_id = auth.uid() and p.approved
  );
$fn$;

-- How many accounts and requests need the caller, or null for everyone who does not run this ledger.
create or replace function public.people_waiting()
returns jsonb
language sql
stable
security definer
set search_path = public, pg_temp
as $fn$
  select case when public.is_admin() then jsonb_build_object(
    'accounts', (select count(*) from public.account_approvals where first_approved_at is null and not approved),
    'help', (select count(*) from public.help_requests where status = 'new')
  ) end;
$fn$;

-- What the People screen shows. The accounts are those whose username contains p_search, at most 100 of them.
create or replace function public.people_screen(p_search text)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $fn$
begin
  if not public.is_admin() then
    raise exception 'Only for the person who runs this ledger';
  end if;
  return jsonb_build_object(
    'waiting', coalesce((select jsonb_agg(jsonb_build_object('id', w.user_id, 'username', w.username, 'since', w.requested_at) order by w.requested_at)
      from (select * from public.account_approvals where first_approved_at is null and not approved order by requested_at limit 100) w), '[]'::jsonb),
    'help', coalesce((select jsonb_agg(jsonb_build_object('id', h.id, 'username', h.username, 'concern', h.concern, 'email', h.email, 'status', h.status, 'since', h.requested_at,
        'admin', exists (select 1 from public.account_admins where user_id = h.user_id)) order by h.requested_at)
      from (select * from public.help_requests where status <> 'done' order by requested_at limit 100) h), '[]'::jsonb),
    'accounts', coalesce((select jsonb_agg(jsonb_build_object('id', a.user_id, 'username', a.username, 'since', a.requested_at, 'approved', a.approved,
        'admin', exists (select 1 from public.account_admins where user_id = a.user_id)) order by a.username)
      from (select * from public.account_approvals where first_approved_at is not null and position(lower(trim(coalesce(p_search, ''))) in lower(username)) > 0 order by username limit 100) a), '[]'::jsonb),
    'total', (select count(*) from public.account_approvals where first_approved_at is not null)
  );
end;
$fn$;

-- Lets an account in, or blocks it. A blocked account keeps its data.
create or replace function public.set_account_approved(p_user uuid, p_approved boolean)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $fn$
begin
  if not public.is_admin() then
    raise exception 'Only for the person who runs this ledger';
  end if;
  if exists (select 1 from public.account_admins where user_id = p_user) then
    raise exception 'That account runs this ledger';
  end if;
  update public.account_approvals set approved = p_approved where user_id = p_user;
  if not found then
    raise exception 'Account not found';
  end if;
end;
$fn$;

-- Deletes an account that was never approved, so it never held anything. Its username can then be used again.
create or replace function public.decline_account(p_user uuid)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $fn$
begin
  if not public.is_admin() then
    raise exception 'Only for the person who runs this ledger';
  end if;
  -- Locks it, so that an account being approved at the same moment is not deleted.
  perform 1 from public.account_approvals where user_id = p_user and not approved and first_approved_at is null for update;
  if not found then
    raise exception 'Account not found';
  end if;
  -- An account blocked before first_approved_at was kept may hold data.
  if exists (select 1 from public.financial_accounts where user_id = p_user) or exists (select 1 from public.expenses where user_id = p_user)
    or exists (select 1 from public.income_entries where user_id = p_user) or exists (select 1 from public.credit_cards where user_id = p_user)
    or exists (select 1 from public.loans where user_id = p_user) or exists (select 1 from public.investments where user_id = p_user)
    or exists (select 1 from public.receivables where user_id = p_user) then
    raise exception 'That account has entries';
  end if;
  delete from auth.users where id = p_user;
end;
$fn$;

create or replace function public.close_help_request(p_request uuid)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $fn$
begin
  if not public.is_admin() then
    raise exception 'Only for the person who runs this ledger';
  end if;
  update public.help_requests set status = 'done' where id = p_request;
end;
$fn$;

-- ---------------------------------------------------------------- What only the sign-in function on the server can call

-- A temporary password for someone who asked for help. username-login calls it only after checking the password of p_admin, so
-- an unlocked phone is not enough to get into someone's account.
create or replace function public.help_with_password(p_admin uuid, p_request uuid)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $fn$
declare
  v_username text;
  v_user uuid;
  v_made record;
begin
  if not exists (select 1 from public.account_admins a join public.account_approvals p on p.user_id = a.user_id where a.user_id = p_admin and p.approved) then
    raise exception 'Only for the person who runs this ledger';
  end if;
  select r.user_id, p.username into v_user, v_username from public.help_requests r join public.profiles p on p.id = r.user_id where r.id = p_request and r.status <> 'done';
  if v_user is null then
    raise exception 'Request not found';
  end if;
  if exists (select 1 from public.account_admins where user_id = v_user) then
    raise exception 'That account runs this ledger';
  end if;
  select * into v_made from public.temporary_password(v_username);
  return jsonb_build_object('username', v_username, 'password', v_made.password, 'until', v_made.works_until,
    'email', (select email from public.account_emails where user_id = v_user));
end;
$fn$;

-- True for an account that runs this ledger, which cannot be deleted from the app.
create or replace function public.runs_ledger(p_user uuid)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $fn$
  select exists (select 1 from public.account_admins where user_id = p_user);
$fn$;

-- ---------------------------------------------------------------- Who can call what

do $$
declare
  f text;
begin
  foreach f in array array[
    'keep_first_approval()', 'make_admin(text)', 'is_admin()', 'people_waiting()', 'people_screen(text)', 'set_account_approved(uuid, boolean)',
    'decline_account(uuid)', 'close_help_request(uuid)', 'help_with_password(uuid, uuid)', 'runs_ledger(uuid)'
  ] loop
    execute format('revoke all on function public.%s from public, anon, authenticated', f);
    if exists (select 1 from pg_roles where rolname = 'service_role') then
      execute format('revoke all on function public.%s from service_role', f);
    end if;
  end loop;
  grant execute on function public.people_waiting(), public.people_screen(text), public.set_account_approved(uuid, boolean),
    public.decline_account(uuid), public.close_help_request(uuid) to authenticated;
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    grant execute on function public.help_with_password(uuid, uuid), public.runs_ledger(uuid) to service_role;
  end if;
end $$;

notify pgrst, 'reload schema';

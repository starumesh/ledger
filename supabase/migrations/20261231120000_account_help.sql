-- Account help: a contact email for each account, requests from people who cannot sign in, and temporary passwords.
-- Paste this into the Supabase SQL editor after every earlier file. Running it twice is harmless.
--
-- To help someone:
--   1. Table Editor > help_requests shows who asked, what they wrote, and the email saved on their account.
--   2. In the SQL editor, run this with their username:  select * from temporary_password('their_username');
--   3. Email the password to the address in send_to, never to one written in the request.
-- The password is shown only that once. It works for 24 hours, and only to choose a new password. Running the line again
-- replaces it. Their old password keeps working until they have chosen the new one.

do $$
begin
  if to_regclass('public.account_approvals') is null then
    raise exception using message = 'Run this file before this one: 20261231090000_account_approval.sql';
  end if;
end $$;

-- ---------------------------------------------------------------- Tables

-- Apart from profiles.email, which holds the internal sign-in address and is not a mailbox.
create table if not exists public.account_emails (
  user_id uuid primary key references public.profiles (id) on delete cascade,
  email text not null check (email ~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$' and length(email) <= 254),
  updated_at timestamptz not null default now()
);

create table if not exists public.help_requests (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade,
  username text not null,
  concern text not null check (length(concern) between 1 and 1000),
  -- The email saved on the account, kept up to date by a trigger. Empty when there is none.
  email text,
  status text not null default 'new' check (status in ('new', 'password created', 'done')),
  requested_at timestamptz not null default now()
);
create index if not exists help_requests_user_idx on public.help_requests (user_id, requested_at);

-- Only a hash is kept, so a password cannot be looked up again.
create table if not exists public.temporary_passwords (
  user_id uuid primary key references public.profiles (id) on delete cascade,
  password_hash bytea not null,
  expires_at timestamptz not null,
  used_at timestamptz
);

-- Nobody can read or change these through the app, not even their own rows.
do $$
declare
  t text;
begin
  foreach t in array array['account_emails', 'help_requests', 'temporary_passwords'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('alter table public.%I force row level security', t);
    execute format('revoke all on public.%I from public, anon, authenticated', t);
    execute format('drop policy if exists approved_accounts_only on public.%I', t);
    execute format(
      'create policy approved_accounts_only on public.%I as restrictive for all to authenticated using ((select public.account_approved())) with check ((select public.account_approved()))',
      t
    );
  end loop;
end $$;

create or replace function public.copy_email_to_help_requests()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $fn$
begin
  if tg_op = 'DELETE' then
    update public.help_requests set email = null where user_id = old.user_id;
  else
    update public.help_requests set email = new.email where user_id = new.user_id;
  end if;
  return null;
end;
$fn$;

drop trigger if exists account_emails_to_help_requests on public.account_emails;
create trigger account_emails_to_help_requests
after insert or update or delete on public.account_emails
for each row execute function public.copy_email_to_help_requests();

-- ---------------------------------------------------------------- What the app can call

-- Open to people who are not signed in. It gives nothing back, whether or not the account exists and whether or not the
-- request was kept, so it cannot be used to find accounts. Each account keeps at most 3 requests in 24 hours.
create or replace function public.ask_for_help(p_username text, p_concern text)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $fn$
declare
  v_user uuid;
  v_username text;
  v_concern text := left(trim(coalesce(p_concern, '')), 1000);
begin
  if v_concern = '' then
    raise exception 'Enter what went wrong';
  end if;
  -- Locks the account, so that requests sent at once are counted properly.
  select id, username into v_user, v_username from public.profiles where lower(username) = lower(trim(p_username)) for update;
  if v_user is null
    or (select count(*) from public.help_requests where user_id = v_user and requested_at > now() - interval '24 hours') >= 3 then
    return;
  end if;
  insert into public.help_requests (user_id, username, concern, email)
  values (v_user, v_username, v_concern, (select email from public.account_emails where user_id = v_user));
end;
$fn$;

-- The caller's own email, with most of it hidden, or null when none is saved.
create or replace function public.my_account_email()
returns text
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $fn$
begin
  if auth.uid() is null then
    raise exception 'Not authenticated';
  end if;
  if not public.account_approved() then
    raise exception 'Account not approved';
  end if;
  return (select left(email, 1) || '•••' || substring(email from '@.*$') from public.account_emails where user_id = auth.uid());
end;
$fn$;

-- ---------------------------------------------------------------- What only the sign-in functions on the server can call

create or replace function public.save_account_email(p_user uuid, p_email text)
returns void
language sql
security definer
set search_path = public, pg_temp
as $fn$
  insert into public.account_emails (user_id, email) values (p_user, lower(trim(p_email)))
  on conflict (user_id) do update set email = excluded.email, updated_at = now();
$fn$;

-- Ignores case, spaces and dashes, which are easily lost when a password is typed from an email.
create or replace function public.temporary_password_hash(p_password text)
returns bytea
language sql
immutable
set search_path = public, pg_temp
as $fn$
  select sha256(convert_to(regexp_replace(lower(p_password), '[^a-z0-9]', '', 'g'), 'UTF8'));
$fn$;

create or replace function public.temporary_password_works(p_user uuid, p_password text)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $fn$
  select exists (
    select 1 from public.temporary_passwords
    where user_id = p_user and used_at is null and expires_at > now() and password_hash = public.temporary_password_hash(p_password)
  );
$fn$;

-- Marks it used before the new password is saved, so that it can never be used twice.
create or replace function public.use_temporary_password(p_user uuid, p_password text)
returns boolean
language plpgsql
security definer
set search_path = public, pg_temp
as $fn$
begin
  update public.temporary_passwords set used_at = now()
  where user_id = p_user and used_at is null and expires_at > now() and password_hash = public.temporary_password_hash(p_password);
  return found;
end;
$fn$;

-- p_changed says whether the new password was saved. If it was not, the temporary one can be tried again.
create or replace function public.finish_temporary_password(p_user uuid, p_changed boolean)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $fn$
begin
  if p_changed then
    delete from public.temporary_passwords where user_id = p_user and used_at is not null;
    update public.help_requests set status = 'done' where user_id = p_user and status = 'password created';
  else
    update public.temporary_passwords set used_at = null where user_id = p_user;
  end if;
end;
$fn$;

-- ---------------------------------------------------------------- What only the project owner can call, in the SQL editor

create or replace function public.temporary_password(p_username text)
returns table (username text, send_to text, password text, works_until timestamptz)
language plpgsql
security definer
set search_path = public, pg_temp
as $fn$
#variable_conflict use_column
declare
  v_user uuid;
  v_username text;
  v_email text;
  v_password text;
  v_until timestamptz := now() + interval '24 hours';
  -- 32 characters, without the ones that look alike.
  c_letters constant text := 'abcdefghijkmnpqrstuvwxyz23456789';
begin
  select p.id, p.username into v_user, v_username from public.profiles p where lower(p.username) = lower(trim(p_username));
  if v_user is null then
    raise exception using message = 'No account has the username ' || coalesce(p_username, '');
  end if;
  select e.email into v_email from public.account_emails e where e.user_id = v_user;
  -- gen_random_uuid is a secure source. 16 characters are far too many to guess in a day.
  select string_agg(substr(c_letters, get_byte(b.bytes, i) % 32 + 1, 1) || case when i in (3, 7, 11) then '-' else '' end, '' order by i)
    into v_password
  from (select sha256(convert_to(gen_random_uuid()::text || gen_random_uuid()::text, 'UTF8')) as bytes) b, generate_series(0, 15) i;

  insert into public.temporary_passwords as t (user_id, password_hash, expires_at)
  values (v_user, public.temporary_password_hash(v_password), v_until)
  on conflict (user_id) do update set password_hash = excluded.password_hash, expires_at = excluded.expires_at, used_at = null;
  update public.help_requests h set status = 'password created' where h.user_id = v_user and h.status = 'new';

  return query select v_username, coalesce(v_email, 'No email saved. Make sure it is really them, for example by phone.'), v_password, v_until;
end;
$fn$;

-- ---------------------------------------------------------------- Who can call what

do $$
declare
  f text;
begin
  foreach f in array array[
    'copy_email_to_help_requests()', 'ask_for_help(text, text)', 'my_account_email()', 'save_account_email(uuid, text)', 'temporary_password_hash(text)',
    'temporary_password_works(uuid, text)', 'use_temporary_password(uuid, text)', 'finish_temporary_password(uuid, boolean)', 'temporary_password(text)'
  ] loop
    execute format('revoke all on function public.%s from public, anon, authenticated', f);
    if exists (select 1 from pg_roles where rolname = 'service_role') then
      execute format('revoke all on function public.%s from service_role', f);
    end if;
  end loop;
  grant execute on function public.ask_for_help(text, text) to anon;
  grant execute on function public.my_account_email() to authenticated;
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    grant execute on function public.save_account_email(uuid, text), public.temporary_password_works(uuid, text),
      public.use_temporary_password(uuid, text), public.finish_temporary_password(uuid, boolean) to service_role;
  end if;
end $$;

notify pgrst, 'reload schema';

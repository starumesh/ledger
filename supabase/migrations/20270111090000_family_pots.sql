-- Family: "Share everything" includes savings pots, with what each holds. Someone can also accept an invite and share nothing
-- back, so bills are now something each person chooses to share.
-- The publish workflow runs this. By hand, paste it into the Supabase SQL editor after every earlier file. Running it twice
-- is harmless.

do $$
begin
  if to_regprocedure('public.fill_family_shares(uuid)') is null then
    raise exception using message = 'Run this file before this one: 20270110090000_family_everything.sql';
  end if;
end $$;

-- Whether sharing everything includes pots. It starts off, because those who chose everything earlier were told that it does
-- not. They can still switch on each pot, or turn "Share everything" off and on.
alter table public.family_links
  add column if not exists inviter_shares_pots boolean not null default false,
  add column if not exists invitee_shares_pots boolean not null default false;

-- Whether each shares their bills while they do not share everything. Everyone linked before does.
alter table public.family_links
  add column if not exists inviter_shares_bills boolean not null default true,
  add column if not exists invitee_shares_bills boolean not null default true;

-- Same as the earlier definition, without a month for someone who does not share their bills. No bill is then on or after it.
create or replace function public.family_members(p_me uuid)
returns table (member uuid, bills_from date)
language sql
stable
security definer
set search_path = public, pg_temp
as $fn$
  select m.member, m.bills_from
  from public.family_links l
  cross join lateral (values (l.inviter_id, case when l.inviter_shares_bills then l.inviter_agreed_on end), (l.invitee_id, case when l.invitee_shares_bills then l.invitee_agreed_on end)) as m (member, bills_from)
  where p_me in (l.inviter_id, l.invitee_id) and public.family_partner(p_me) in (l.inviter_id, l.invitee_id)
    and l.accepted_at is not null and l.ended_at is null and l.inviter_agreed_on is not null and l.invitee_agreed_on is not null;
$fn$;

-- Whether the caller shares their bills on their own. Null when they are not linked to anyone.
create or replace function public.my_family_bills()
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $fn$
  select case when l.inviter_id = auth.uid() then l.inviter_shares_bills else l.invitee_shares_bills end
  from public.family_links l where public.account_approved() and auth.uid() in (l.inviter_id, l.invitee_id) and l.accepted_at is not null and l.ended_at is null limit 1;
$fn$;

create or replace function public.set_family_bills(p_on boolean)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $fn$
declare
  v_me uuid := auth.uid();
begin
  if v_me is null then
    raise exception 'Not authenticated';
  end if;
  update public.family_links set
    inviter_shares_bills = case when inviter_id = v_me then coalesce(p_on, false) else inviter_shares_bills end,
    invitee_shares_bills = case when invitee_id = v_me then coalesce(p_on, false) else invitee_shares_bills end
  where v_me in (inviter_id, invitee_id) and accepted_at is not null and ended_at is null;
  if not found then
    raise exception 'You can no longer change this';
  end if;
end;
$fn$;

-- Whether a person shares everything with their pots, once both agreed.
create or replace function public.family_everything_pots(p_user uuid)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $fn$
  select public.family_everything(p_user) and exists (
    select 1 from public.family_links l
    where l.accepted_at is not null and l.ended_at is null
      and ((l.inviter_id = p_user and l.inviter_shares_pots) or (l.invitee_id = p_user and l.invitee_shares_pots)));
$fn$;

-- Shares the pots of a person who shares everything. The other person can note what they put towards one, as for one chosen by itself. It runs only when that is chosen, so that a pot switched off
-- later stays off.
create or replace function public.fill_family_pots(p_user uuid)
returns void
language sql
security definer
set search_path = public, pg_temp
as $fn$
  insert into public.family_shares (user_id, pot_id, access, show_balance, by_switch)
  select p_user, p.id, 'add', true, true from public.savings_pots p
  where p.user_id = p_user and p.status <> 'closed' and public.family_everything_pots(p_user)
  on conflict do nothing;
$fn$;

-- Only the new pot, for the same reason.
create or replace function public.share_new_pot()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $fn$
begin
  if public.family_everything_pots(new.user_id) then
    insert into public.family_shares (user_id, pot_id, access, show_balance, by_switch)
    values (new.user_id, new.id, 'add', true, true)
    on conflict do nothing;
  end if;
  return null;
end;
$fn$;
drop trigger if exists pots_share_new on public.savings_pots;
create trigger pots_share_new after insert on public.savings_pots for each row execute function public.share_new_pot();

-- Same as the earlier definitions, with pots.
create or replace function public.set_family_everything(p_on boolean)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $fn$
declare
  v_me uuid := auth.uid();
begin
  if v_me is null then
    raise exception 'Not authenticated';
  end if;
  update public.family_links set
    inviter_shares_all = case when inviter_id = v_me then coalesce(p_on, false) else inviter_shares_all end,
    invitee_shares_all = case when invitee_id = v_me then coalesce(p_on, false) else invitee_shares_all end,
    inviter_shares_pots = case when inviter_id = v_me then coalesce(p_on, false) else inviter_shares_pots end,
    invitee_shares_pots = case when invitee_id = v_me then coalesce(p_on, false) else invitee_shares_pots end
  where v_me in (inviter_id, invitee_id) and accepted_at is not null and ended_at is null;
  if not found then
    raise exception 'You can no longer change this';
  end if;
  if coalesce(p_on, false) then
    perform public.fill_family_shares(v_me);
    perform public.fill_family_pots(v_me);
  else
    delete from public.family_shares where user_id = v_me and by_switch;
  end if;
end;
$fn$;

-- p_bills is false for someone who accepts an invite and shares nothing back yet.
drop function if exists public.agree_family_ledger(boolean);
create or replace function public.agree_family_ledger(p_everything boolean default false, p_bills boolean default true)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $fn$
declare
  v_me uuid := auth.uid();
  v_month date := date_trunc('month', public.family_today())::date;
  v_before boolean;
begin
  if v_me is null then
    raise exception 'Not authenticated';
  end if;
  -- Locked, so that when both agree at once the second still sees the first.
  perform 1 from public.family_links where v_me in (inviter_id, invitee_id) and ended_at is null order by id for update;
  v_before := exists (select 1 from public.family_members(v_me));
  update public.family_links set inviter_agreed_on = v_month, inviter_shares_all = coalesce(p_everything, false), inviter_shares_pots = coalesce(p_everything, false), inviter_shares_bills = coalesce(p_bills, true)
  where inviter_id = v_me and ended_at is null and inviter_agreed_on is null;
  update public.family_links set invitee_agreed_on = v_month, invitee_shares_all = coalesce(p_everything, false), invitee_shares_pots = coalesce(p_everything, false), invitee_shares_bills = coalesce(p_bills, true)
  where invitee_id = v_me and accepted_at is not null and ended_at is null and invitee_agreed_on is null;
  -- What either chose under the older rules is widened once, when the second of them agrees.
  if v_before then
    return;
  end if;
  update public.family_shares set access = 'add', from_month = null, to_month = null
  where user_id in (select m.member from public.family_members(v_me) m) and pot_id is null and (access <> 'add' or from_month is not null);
  perform public.fill_family_shares(m.member), public.fill_family_pots(m.member) from public.family_members(v_me) m;
end;
$fn$;

revoke all on function public.family_everything_pots(uuid), public.fill_family_pots(uuid), public.share_new_pot() from public, anon, authenticated;
revoke all on function public.agree_family_ledger(boolean, boolean), public.my_family_bills(), public.set_family_bills(boolean) from public, anon;
grant execute on function public.agree_family_ledger(boolean, boolean), public.my_family_bills(), public.set_family_bills(boolean) to authenticated;

notify pgrst, 'reload schema';

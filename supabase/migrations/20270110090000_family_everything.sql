-- Family: share everything at once, keep any entry private, and let either person pay or confirm anything from their own
-- account.
-- The publish workflow runs this. By hand, paste it into the Supabase SQL editor after every earlier file. Running it twice
-- is harmless.

do $$
begin
  if to_regprocedure('public.remove_family_payment(uuid)') is null then
    raise exception using message = 'Run this file before this one: 20270109090000_family_ledger.sql';
  end if;
end $$;

-- ---------------------------------------------------------------- Any entry can be private

alter table public.income_entries add column if not exists family_private boolean not null default false;
alter table public.receivables add column if not exists family_private boolean not null default false;
alter table public.account_transfers add column if not exists family_private boolean not null default false;
alter table public.planned_expenses add column if not exists family_private boolean not null default false;
alter table public.card_statement_payments add column if not exists family_private boolean not null default false;
-- A private loan is not shared, and neither are its EMIs.
alter table public.loans add column if not exists family_private boolean not null default false;

-- Repeating income follows its rule, and its rule follows it, as for bills.
drop trigger if exists income_start_private on public.income_entries;
create trigger income_start_private before insert on public.income_entries
for each row when (new.recurring_rule_id is not null) execute function public.start_bill_private();
drop trigger if exists income_join_private on public.income_entries;
create trigger income_join_private before update of recurring_rule_id on public.income_entries
for each row when (new.recurring_rule_id is not null and new.recurring_rule_id is distinct from old.recurring_rule_id) execute function public.start_bill_private();

create or replace function public.keep_bill_private()
returns trigger
language plpgsql
set search_path = public
as $fn$
begin
  if tg_table_name = 'recurring_rules' then
    update public.expenses set family_private = new.family_private where recurring_rule_id = new.id and family_private <> new.family_private;
    update public.income_entries set family_private = new.family_private where recurring_rule_id = new.id and family_private <> new.family_private;
  else
    update public.recurring_rules set family_private = new.family_private where id = new.recurring_rule_id and family_private <> new.family_private;
  end if;
  return null;
end;
$fn$;
drop trigger if exists income_keep_private on public.income_entries;
create trigger income_keep_private after update of family_private, recurring_rule_id on public.income_entries
for each row when (new.recurring_rule_id is not null and (new.family_private is distinct from old.family_private or new.recurring_rule_id is distinct from old.recurring_rule_id))
execute function public.keep_bill_private();

-- ---------------------------------------------------------------- Sharing everything

-- Kept with the link, so that it ends with it and a new link starts without it.
alter table public.family_links
  add column if not exists inviter_shares_all boolean not null default false,
  add column if not exists invitee_shares_all boolean not null default false,
  -- Whether each shares Coming up while they do not share everything.
  add column if not exists inviter_shares_plans boolean not null default false,
  add column if not exists invitee_shares_plans boolean not null default false;
-- True on a share that the switch added, which goes when it is turned off. Those chosen one by one stay.
alter table public.family_shares add column if not exists by_switch boolean not null default false;

-- Whether a person shares everything with someone, once both agreed.
create or replace function public.family_everything(p_user uuid)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $fn$
  select coalesce(bool_or(case when l.inviter_id = p_user then l.inviter_shares_all else l.invitee_shares_all end), false)
  from public.family_links l
  where p_user in (l.inviter_id, l.invitee_id) and l.accepted_at is not null and l.ended_at is null and l.inviter_agreed_on is not null and l.invitee_agreed_on is not null;
$fn$;

-- Gives each account, card and loan of a person who shares everything a share of its own. None shows its balance yet.
create or replace function public.fill_family_shares(p_user uuid)
returns void
language sql
security definer
set search_path = public, pg_temp
as $fn$
  insert into public.family_shares (user_id, account_id, card_id, loan_id, access, by_switch)
  select p_user, i.account_id, i.card_id, i.loan_id, 'add', true
  from (
    select a.id as account_id, null::uuid as card_id, null::uuid as loan_id from public.financial_accounts a where a.user_id = p_user
    union all select null, c.id, null from public.credit_cards c where c.user_id = p_user
    union all select null, null, l.id from public.loans l where l.user_id = p_user
  ) i
  where public.family_everything(p_user)
  on conflict do nothing;
$fn$;

create or replace function public.share_new_item()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $fn$
begin
  perform public.fill_family_shares(new.user_id);
  return null;
end;
$fn$;
drop trigger if exists accounts_share_new on public.financial_accounts;
create trigger accounts_share_new after insert on public.financial_accounts for each row execute function public.share_new_item();
drop trigger if exists cards_share_new on public.credit_cards;
create trigger cards_share_new after insert on public.credit_cards for each row execute function public.share_new_item();
drop trigger if exists loans_share_new on public.loans;
create trigger loans_share_new after insert on public.loans for each row execute function public.share_new_item();

-- Null when the caller is not linked to anyone.
create or replace function public.my_family_everything()
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $fn$
  select case when l.inviter_id = auth.uid() then l.inviter_shares_all else l.invitee_shares_all end
  from public.family_links l where public.account_approved() and auth.uid() in (l.inviter_id, l.invitee_id) and l.accepted_at is not null and l.ended_at is null limit 1;
$fn$;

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
    invitee_shares_all = case when invitee_id = v_me then coalesce(p_on, false) else invitee_shares_all end
  where v_me in (inviter_id, invitee_id) and accepted_at is not null and ended_at is null;
  if not found then
    raise exception 'You can no longer change this';
  end if;
  if coalesce(p_on, false) then
    perform public.fill_family_shares(v_me);
  else
    delete from public.family_shares where user_id = v_me and by_switch;
  end if;
end;
$fn$;

-- Whether the caller shares Coming up on its own. Null when they are not linked to anyone.
create or replace function public.my_family_plans()
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $fn$
  select case when l.inviter_id = auth.uid() then l.inviter_shares_plans else l.invitee_shares_plans end
  from public.family_links l where public.account_approved() and auth.uid() in (l.inviter_id, l.invitee_id) and l.accepted_at is not null and l.ended_at is null limit 1;
$fn$;

create or replace function public.set_family_plans(p_on boolean)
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
    inviter_shares_plans = case when inviter_id = v_me then coalesce(p_on, false) else inviter_shares_plans end,
    invitee_shares_plans = case when invitee_id = v_me then coalesce(p_on, false) else invitee_shares_plans end
  where v_me in (inviter_id, invitee_id) and accepted_at is not null and ended_at is null;
  if not found then
    raise exception 'You can no longer change this';
  end if;
end;
$fn$;

-- What the other person expects later and shares: their own list without what is private.
create or replace function public.family_plan_rows(p_me uuid)
returns setof public.planned_expenses
language sql
stable
security definer
set search_path = public, pg_temp
as $fn$
  select e.* from public.family_members(p_me) m join public.planned_expenses e on e.user_id = m.member
  where m.member <> p_me and not e.family_private and (public.family_everything(m.member) or exists (
    select 1 from public.family_links l where l.accepted_at is not null and l.ended_at is null
      and ((l.inviter_id = m.member and l.inviter_shares_plans) or (l.invitee_id = m.member and l.invitee_shares_plans))));
$fn$;

create or replace function public.family_plans()
returns jsonb
language sql
stable
security definer
set search_path = public, pg_temp
as $fn$
  select coalesce(jsonb_agg(jsonb_build_object('id', e.id, 'note', e.note, 'month', e.month, 'day', e.day, 'category', e.category, 'amount', public.money_text(e.amount), 'put_off', e.put_off) order by e.month, e.id), '[]'::jsonb)
  from public.family_plan_rows(auth.uid()) e;
$fn$;

-- Same as the earlier definition, with whether the person shares everything. Someone who agreed before keeps what they chose.
drop function if exists public.agree_family_ledger();
create or replace function public.agree_family_ledger(p_everything boolean default false)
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
  update public.family_links set inviter_agreed_on = v_month, inviter_shares_all = coalesce(p_everything, false)
  where inviter_id = v_me and ended_at is null and inviter_agreed_on is null;
  update public.family_links set invitee_agreed_on = v_month, invitee_shares_all = coalesce(p_everything, false)
  where invitee_id = v_me and accepted_at is not null and ended_at is null and invitee_agreed_on is null;
  -- What either chose under the older rules is widened once, when the second of them agrees.
  if v_before then
    return;
  end if;
  update public.family_shares set access = 'add', from_month = null, to_month = null
  where user_id in (select m.member from public.family_members(v_me) m) and pot_id is null and (access <> 'add' or from_month is not null);
  perform public.fill_family_shares(m.member) from public.family_members(v_me) m;
end;
$fn$;

-- ---------------------------------------------------------------- What someone paid from their own account

-- Something of the other person that was paid or confirmed from an account or card of one's own, or a repeating entry of one's
-- own that was confirmed from another one than it was set up with. `id` is the entry it became, which is in the ledger of
-- whoever paid, and `original` is what it was, for putting it back. A 'part' is what was left on a part paid bill, and `original`
-- then has that amount as `left`. For an 'emi' it is the installment, and for a 'plan' the row of Coming up.
create table if not exists public.family_confirms (
  id uuid primary key,
  kind text not null check (kind in ('expense', 'part', 'income', 'emi', 'plan')),
  owner_id uuid not null references public.profiles (id) on delete cascade,
  payer_id uuid not null references public.profiles (id) on delete cascade,
  -- Who the payer shared the entry with at that time, other than by sharing everything. Only that person goes on seeing it
  -- because of this row, until the two stop sharing.
  shared_with uuid references public.profiles (id) on delete set null,
  original jsonb not null,
  created_at timestamptz not null default now()
);
create index if not exists family_confirms_owner_idx on public.family_confirms (owner_id);
create index if not exists family_confirms_payer_idx on public.family_confirms (payer_id);
alter table public.family_confirms enable row level security;
alter table public.family_confirms force row level security;
drop policy if exists approved_accounts_only on public.family_confirms;
create policy approved_accounts_only on public.family_confirms as restrictive for all to authenticated
using ((select public.account_approved())) with check ((select public.account_approved()));
revoke all on public.family_confirms from public, anon, authenticated;

create or replace function public.forget_shared_with()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $fn$
begin
  update public.family_confirms set shared_with = null
  where (payer_id = new.inviter_id and shared_with = new.invitee_id) or (payer_id = new.invitee_id and shared_with = new.inviter_id);
  return null;
end;
$fn$;
drop trigger if exists family_links_forget on public.family_links;
create trigger family_links_forget after update of ended_at on public.family_links
for each row when (new.ended_at is not null and old.ended_at is null and new.accepted_at is not null) execute function public.forget_shared_with();

-- Someone who paid a bill of the other person cannot hide it from them. What was theirs would be gone without a word.
create or replace function public.keep_taken_visible()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $fn$
begin
  if exists (select 1 from public.family_confirms c where c.id = new.id and c.owner_id <> c.payer_id and public.family_partner(c.payer_id) = c.owner_id) then
    raise exception 'This came from the other person';
  end if;
  return new;
end;
$fn$;
drop trigger if exists expenses_taken_visible on public.expenses;
create trigger expenses_taken_visible before update on public.expenses
for each row when (new.family_private and not old.family_private) execute function public.keep_taken_visible();
drop trigger if exists income_taken_visible on public.income_entries;
create trigger income_taken_visible before update on public.income_entries
for each row when (new.family_private and not old.family_private) execute function public.keep_taken_visible();

-- Nor does it become one of the repeats of whoever paid, because it would then be private with them, or open them up. The name
-- makes it run before expenses_join_private.
create or replace function public.keep_taken_single()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $fn$
begin
  if exists (select 1 from public.family_confirms c where c.id = new.id and c.owner_id <> c.payer_id) then
    new.recurring_rule_id := old.recurring_rule_id;
    new.recurring_on := old.recurring_on;
  end if;
  return new;
end;
$fn$;
drop trigger if exists expenses_a_taken_single on public.expenses;
create trigger expenses_a_taken_single before update on public.expenses
for each row when (new.recurring_rule_id is not null and new.recurring_rule_id is distinct from old.recurring_rule_id) execute function public.keep_taken_single();
drop trigger if exists income_a_taken_single on public.income_entries;
create trigger income_a_taken_single before update on public.income_entries
for each row when (new.recurring_rule_id is not null and new.recurring_rule_id is distinct from old.recurring_rule_id) execute function public.keep_taken_single();

-- ---------------------------------------------------------------- What is shared, which nobody can call directly

-- Whether an entry stays shared because it was shared when it was confirmed.
create or replace function public.family_confirmed_with(p_id uuid, p_user uuid)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $fn$ select exists (select 1 from public.family_confirms c where c.id = p_id and c.shared_with = public.family_partner(p_user)); $fn$;

-- Same as the earlier definition, for people who share everything, and without private entries. Those are not shared at all,
-- so `masked` is always false.
create or replace function public.family_expenses_seen(p_me uuid, p_everything boolean)
returns table (expense_id uuid, owner_id uuid, masked boolean)
language sql
stable
security definer
set search_path = public, pg_temp
as $fn$
  select e.id, e.user_id, false
  from public.family_members(p_me) m
  cross join lateral (select p_everything and public.family_everything(m.member) as everything) a
  join public.expenses e on e.user_id = m.member
  where not e.family_private and (a.everything or public.family_confirmed_with(e.id, e.user_id) or case
    when e.payment_method = 'credit_card' then exists (select 1 from public.family_shares s where s.user_id = e.user_id and (p_everything or not s.by_switch) and s.card_id = e.card_id)
    else exists (select 1 from public.family_shares s where s.user_id = e.user_id and (p_everything or not s.by_switch) and (s.account_id = e.account_id
        or s.account_id in (select p.account_id from public.expense_payments p where p.expense_id = e.id)))
      or (e.investment_id is null and lower(trim(e.name)) <> all (public.family_investment_names())
        and coalesce(e.due_date, e.billing_date) >= m.bills_from and (e.recurring_rule_id is not null or not e.paid_when_added)) end);
$fn$;

create or replace function public.family_expenses(p_me uuid)
returns table (expense_id uuid, owner_id uuid, masked boolean)
language sql
stable
security definer
set search_path = public, pg_temp
as $fn$ select x.expense_id, x.owner_id, x.masked from public.family_expenses_seen(p_me, true) x; $fn$;

create or replace function public.family_sees_income(p_me uuid, p_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $fn$
  select exists (select 1 from public.family_members(p_me) m join public.income_entries i on i.user_id = m.member
    where i.id = p_id and not i.family_private
      and (public.family_everything(m.member) or public.family_confirmed_with(i.id, i.user_id) or exists (select 1 from public.family_shares s where s.user_id = i.user_id and s.account_id = i.account_id)));
$fn$;

-- ---------------------------------------------------------------- The earlier definitions, with the above

create or replace function public.family_ledger(p_month date)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $fn$
declare
  v_me uuid := auth.uid();
  v_partner uuid;
  v_start date := date_trunc('month', p_month)::date;
  v_end date := (date_trunc('month', p_month) + interval '1 month - 1 day')::date;
  v_as_of date := least(public.family_today(), (date_trunc('month', p_month) + interval '1 month - 1 day')::date);
  v_link public.family_links%rowtype;
  v_head jsonb;
  -- Whether each of the two shares everything.
  v_mine_all boolean;
  v_theirs_all boolean;
  -- The current month also lists what still waits from earlier ones.
  v_current boolean := date_trunc('month', p_month) = date_trunc('month', public.family_today());
begin
  if v_me is null then
    raise exception 'Not authenticated';
  end if;
  v_partner := public.family_partner(v_me);
  if v_partner is null then
    return null;
  end if;
  select * into v_link from public.family_links l
  where l.accepted_at is not null and l.ended_at is null and v_me in (l.inviter_id, l.invitee_id) limit 1;
  v_head := jsonb_build_object(
    -- Each keeps one color on both phones, so the two must agree on who comes first.
    'first', v_link.inviter_id = v_me,
    'agreed', case when v_link.inviter_id = v_me then v_link.inviter_agreed_on else v_link.invitee_agreed_on end is not null,
    'partnerAgreed', case when v_link.inviter_id = v_me then v_link.invitee_agreed_on else v_link.inviter_agreed_on end is not null);
  if not exists (select 1 from public.family_members(v_me)) then
    return v_head;
  end if;
  v_mine_all := public.family_everything(v_me);
  v_theirs_all := public.family_everything(v_partner);

  return v_head || (
    with shares as (
      select s.id as share, s.user_id, s.account_id, s.card_id, s.loan_id, s.show_balance from public.family_shares s where s.user_id in (v_me, v_partner)
        and not exists (select 1 from public.loans l where l.id = s.loan_id and l.family_private)
    ), seen as materialized (
      select x.masked, e.id, e.user_id, e.name, e.notes, case when x.masked and e.payment_method <> 'credit_card' then t.shared else e.amount end as amount, e.card_id, e.payment_method = 'credit_card' as on_card, e.to_confirm, e.recurring_rule_id is not null as repeats,
        e.investment_id is not null as invests, e.added_by, e.billing_date, coalesce(e.due_date, e.billing_date) as due_on, e.due_date, coalesce(e.purchase_date, e.billing_date) as bought_on,
        -- Of a private one, only what shared accounts paid.
        case when x.masked then t.shared else t.paid end as paid,
        (select s.share from shares s where s.user_id = e.user_id and (s.card_id = e.card_id or (s.account_id = e.account_id and not x.masked)
          or s.account_id in (select p.account_id from public.expense_payments p where p.expense_id = e.id)) order by s.account_id = e.account_id desc nulls last limit 1) as share
      from public.family_expenses(v_me) x join public.expenses e on e.id = x.expense_id
      cross join lateral (select coalesce(sum(p.amount), 0) as paid, coalesce(sum(p.amount) filter (where p.account_id in (select s.account_id from shares s)), 0) as shared
        from public.expense_payments p where p.expense_id = e.id) t
    ), helped as (
      select f.id, f.user_id, f.owner_id, f.expense_id, f.loan_id, f.amount, f.paid_on, f.notes,
        coalesce((select e.name from public.expenses e where e.id = f.expense_id), (select l.name || ' EMI' from public.loans l where l.id = f.loan_id)) as type
      from public.family_payments f
      where f.owner_id in (v_me, v_partner) and f.user_id in (v_me, v_partner)
        and (exists (select 1 from seen where seen.id = f.expense_id and not seen.masked) or exists (select 1 from shares s where s.loan_id = f.loan_id))
    ), moves as (
      -- `known` is false when the money went to a card, loan, person or account that is not shared. Only its owner is told more
      -- than that it was a payment.
      select p.id, p.user_id, 'card-pay' as kind, 'Card bill payment' as type, c.name as note, p.amount, p.payment_date as day, false as income, coalesce(s.share, b.share) as share,
        b.share is null as counts, b.share is not null as known
      from public.card_statement_payments p
      join public.card_statements t on t.id = p.statement_id join public.credit_cards c on c.id = t.card_id
      left join shares s on s.account_id = p.account_id left join shares b on b.card_id = t.card_id
      where p.user_id in (v_me, v_partner) and not p.family_private and (s.share is not null or b.share is not null)
      union all
      select p.id, p.user_id, 'emi-pay', l.name || ' EMI', '', p.amount, p.payment_date, false, coalesce(s.share, b.share), true, b.share is not null
      from public.loan_installment_payments p join public.loans l on l.id = p.loan_id
      left join shares s on s.account_id = p.account_id left join shares b on b.loan_id = p.loan_id
      where p.user_id in (v_me, v_partner) and not l.family_private and (s.share is not null or b.share is not null)
      union all
      select r.id, r.user_id, 'receivable', 'Lent', r.person_name, r.amount_lent, r.date_lent, false, s.share, false, case when r.user_id = v_me then v_mine_all else v_theirs_all end
      from public.receivables r join shares s on s.account_id = r.account_id where not r.family_private
      union all
      select r.id, r.user_id, 'repayment', 'Repayment received', v.person_name, r.amount, r.payment_date, true, s.share, false, case when r.user_id = v_me then v_mine_all else v_theirs_all end
      from public.receivable_repayments r join shares s on s.account_id = r.account_id join public.receivables v on v.id = r.receivable_id where not v.family_private
      union all
      -- Says only which shared account the money left or reached.
      select t.id, t.user_id, 'transfer', 'Transfer', case when g.share is null then 'Out of ' || a.name when f.share is null then 'Into ' || b.name else a.name || ' to ' || b.name end,
        t.amount, t.moved_on, false, coalesce(f.share, g.share), false, true
      from public.account_transfers t join public.financial_accounts a on a.id = t.from_account_id join public.financial_accounts b on b.id = t.to_account_id
      left join shares f on f.account_id = t.from_account_id left join shares g on g.account_id = t.to_account_id
      where t.user_id in (v_me, v_partner) and not t.family_private and coalesce(f.share, g.share) is not null
    ), spent as (
      select e.user_id, case when seen.masked then 'Private' else e.name end as type, p.amount
      from seen join public.expenses e on e.id = seen.id join public.expense_payments p on p.expense_id = e.id
      where not seen.on_card and p.payment_date between v_start and v_end and (not seen.masked or p.account_id in (select s.account_id from shares s))
      union all
      select seen.user_id, case when seen.masked then 'Private' else seen.name end, seen.amount from seen where seen.on_card and not seen.to_confirm and seen.bought_on between v_start and v_end
      union all
      select m.user_id, case when m.known then m.type else 'Other payment' end, m.amount from moves m where m.counts and m.day between v_start and v_end
      union all
      select h.user_id, h.type, h.amount from helped h where h.paid_on between v_start and v_end
    )
    select jsonb_build_object(
      'balanceOn', v_as_of,
      -- What the other person paid of the caller's, which the caller can take back.
      'taken', coalesce((select jsonb_agg(c.id order by c.id) from public.family_confirms c where c.owner_id = v_me and c.payer_id = v_partner), '[]'::jsonb),
      'entries', coalesce((
        select jsonb_agg(to_jsonb(r) order by r."on" desc, r.id) from (
          select seen.id, 'expense' as kind, seen.user_id = v_me as mine, case when seen.added_by in (v_me, v_partner) then seen.added_by else seen.user_id end = v_me as "byMe",
            case when seen.masked then 'Private' else seen.name end as type, case when seen.masked then '' else coalesce(seen.notes, '') end as note, public.money_text(seen.amount) as amount, public.money_text(seen.paid) as paid,
            case when seen.on_card then seen.bought_on else seen.billing_date end as "on", seen.billing_date as bill, seen.due_date as due, false as income, seen.on_card as "onCard", seen.share as item,
            seen.to_confirm as waiting, seen.repeats, seen.masked as private,
            seen.added_by is not distinct from v_me and seen.user_id = v_partner and not seen.repeats and not seen.invests as changeable
          from seen where (v_current and seen.to_confirm and seen.repeats and seen.paid = 0 and case when seen.on_card then seen.bought_on else seen.due_on end < v_start)
            or case when seen.on_card then seen.bought_on between v_start and v_end else seen.billing_date between v_start and v_end or seen.due_on between v_start and v_end end
          union all
          select i.id, 'income', i.user_id = v_me, case when i.added_by in (v_me, v_partner) then i.added_by else i.user_id end = v_me, i.source, coalesce(i.notes, ''), public.money_text(coalesce(i.actual_amount, i.expected_amount)),
            public.money_text(case when i.status = 'received' then coalesce(i.actual_amount, 0) else 0 end), coalesce(i.actual_date, i.expected_date), null, i.expected_date, true, false, s.share, i.to_confirm, i.recurring_rule_id is not null, false,
            i.added_by is not distinct from v_me and i.user_id = v_partner and i.recurring_rule_id is null and i.investment_id is null
          from public.income_entries i left join shares s on s.account_id = i.account_id
          where i.user_id in (v_me, v_partner) and not i.family_private and (s.share is not null or public.family_confirmed_with(i.id, i.user_id) or case when i.user_id = v_me then v_mine_all else v_theirs_all end)
            and (i.expected_date between v_start and v_end or i.actual_date between v_start and v_end
              or (v_current and i.to_confirm and i.recurring_rule_id is not null and i.status <> 'received' and i.expected_date < v_start))
          union all
          select m.id, case when m.told then m.kind else 'other' end, m.user_id = v_me, m.user_id = v_me, case when m.told then m.type when m.income then 'Other money in' else 'Other payment' end,
            case when m.told then m.note else '' end, public.money_text(m.amount), public.money_text(m.amount), m.day, null, null, m.income, false, m.share, false, false, false, false
          from (select moves.*, moves.known or moves.user_id = v_me as told from moves) m
          -- The payment of a shared loan's EMI is part of that EMI.
          where m.day between v_start and v_end and not (m.kind = 'emi-pay' and m.known)
          union all
          -- An EMI shows by its month, as in the ledger, when its loan is shared.
          select n.id, 'emi', n.user_id = v_me, n.user_id = v_me, l.name || ' EMI', '', public.money_text(n.emi_amount),
            public.money_text(coalesce((select sum(p.amount) from public.loan_installment_payments p where p.installment_id = n.id), 0)
              + coalesce((select sum(e.amount) from public.family_confirms c join public.expenses e on e.id = c.id where c.kind = 'emi' and c.owner_id = n.user_id and c.original ->> 'id' = n.id::text), 0)), n.due_date, null, n.due_date, false, false, s.share, false, true, false, false
          from public.loan_installments n join public.loans l on l.id = n.loan_id join shares s on s.loan_id = l.id
          where n.status <> 'foreclosed' and l.status = 'active' and n.due_date between v_start and v_end
        ) r), '[]'::jsonb),
      'helped', coalesce((select jsonb_agg(jsonb_build_object('id', h.id, 'byMe', h.user_id = v_me, 'expense', h.expense_id, 'loan', (select s.share from shares s where s.loan_id = h.loan_id),
          'type', h.type, 'note', coalesce(h.notes, ''), 'amount', public.money_text(h.amount), 'on', h.paid_on) order by h.paid_on desc, h.id)
        from helped h where h.paid_on between v_start and v_end or h.expense_id in (select seen.id from seen where seen.due_on between v_start and v_end)), '[]'::jsonb),
      'spent', coalesce((select jsonb_agg(jsonb_build_object('mine', t.user_id = v_me, 'type', t.type, 'amount', public.money_text(t.amount)) order by t.type, t.user_id)
        from (select user_id, type, sum(amount) as amount from spent group by user_id, type) t), '[]'::jsonb),
      'accounts', coalesce((select jsonb_agg(jsonb_build_object('share', s.share, 'mine', s.user_id = v_me, 'name', a.name, 'kind', a.kind, 'lastFour', a.last_four, 'open', a.enabled,
          'balance', case when s.show_balance then public.money_text(public.family_account_balance(a.id, v_as_of)) end,
          'spent', public.money_text(coalesce((select sum(p.amount) from public.expense_payments p join public.expenses e on e.id = p.expense_id where p.account_id = a.id and not e.family_private and e.payment_method <> 'credit_card' and p.payment_date between v_start and v_end), 0)
            + coalesce((select sum(m.amount) from moves m where m.share = s.share and m.kind in ('card-pay', 'emi-pay') and m.day between v_start and v_end), 0)),
          'received', public.money_text(coalesce((select sum(i.actual_amount) from public.income_entries i where i.account_id = a.id and not i.family_private and i.status = 'received' and i.actual_date between v_start and v_end), 0)
            + coalesce((select sum(m.amount) from moves m where m.share = s.share and m.kind = 'repayment' and m.day between v_start and v_end), 0))) order by a.name, s.share)
        from shares s join public.financial_accounts a on a.id = s.account_id), '[]'::jsonb),
      'cards', coalesce((select jsonb_agg(jsonb_build_object('share', s.share, 'mine', s.user_id = v_me, 'name', c.name, 'bank', c.bank, 'lastFour', c.last_four, 'open', c.enabled, 'billingDay', c.billing_day, 'dueDay', c.due_day,
          'owed', case when s.show_balance then public.money_text(public.family_card_owed(c.id, v_as_of)) end,
          'purchases', coalesce((select jsonb_agg(jsonb_build_object('id', e.id, 'amount', public.money_text(e.amount), 'purchaseDate', coalesce(e.purchase_date, e.billing_date), 'billingDate', e.billing_date, 'dueDate', coalesce(e.due_date, e.billing_date)) order by e.id)
            from (
              select e.id, e.amount, e.purchase_date, e.billing_date, e.due_date from public.expenses e where e.card_id = c.id and e.payment_method = 'credit_card' and not e.family_private
              union all
              -- The bill counts private ones too, so they are given as one sum for each bill.
              select md5(s.share::text || e.billing_date::text || coalesce(e.due_date, e.billing_date)::text)::uuid, sum(e.amount), e.billing_date, e.billing_date, coalesce(e.due_date, e.billing_date)
              from public.expenses e where e.card_id = c.id and e.payment_method = 'credit_card' and e.family_private group by e.billing_date, coalesce(e.due_date, e.billing_date)
            ) e), '[]'::jsonb),
          'payments', coalesce((select jsonb_agg(jsonb_build_object('amount', public.money_text(p.amount), 'on', p.day) order by p.day, p.id) from (
              select p.id::text as id, p.amount, p.payment_date as day from public.card_statement_payments p join public.card_statements t on t.id = p.statement_id where t.card_id = c.id and not p.family_private
              union all
              -- Private ones still settle their bill, so they are given as one sum for each month, without the day.
              select 'private', sum(p.amount), least((date_trunc('month', p.payment_date) + interval '1 month - 1 day')::date, public.family_today()) from public.card_statement_payments p join public.card_statements t on t.id = p.statement_id where t.card_id = c.id and p.family_private group by date_trunc('month', p.payment_date)
            ) p), '[]'::jsonb),
          'statements', coalesce((select jsonb_agg(jsonb_build_object('id', u.id, 'month', u.month, 'statementDate', u.statement_date, 'dueDate', u.due_date, 'amountDue', public.money_text(u.amount_due)) order by u.month) from public.statement_uploads u where u.card_id = c.id), '[]'::jsonb)
          ) order by c.name, s.share)
        from shares s join public.credit_cards c on c.id = s.card_id), '[]'::jsonb),
      'loans', coalesce((select jsonb_agg(jsonb_build_object('share', s.share, 'mine', s.user_id = v_me, 'name', l.name, 'lastFour', l.last_four) order by l.name, s.share)
        from shares s join public.loans l on l.id = s.loan_id where l.status = 'active'), '[]'::jsonb)
    ));
end;
$fn$;

-- Same as the earlier definition, except that nobody adds to the account or card of the other person any more. Each enters what
-- they pay or receive in their own ledger. It still notes what was put towards a savings pot.
create or replace function public.add_family_entry(p_share uuid, p_income boolean, p_type text, p_note text, p_amount numeric, p_on date)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $fn$
declare
  v_me uuid := auth.uid();
  v_share public.family_shares%rowtype;
  v_note text := nullif(left(trim(coalesce(p_note, '')), 200), '');
  v_amount numeric(14,2);
begin
  if v_me is null then
    raise exception 'Not authenticated';
  end if;
  -- Locked, so that access taken away at the same moment is taken away.
  select * into v_share from public.family_shares where id = p_share and user_id = public.family_partner(v_me) and access = 'add' for update;
  if not found then
    raise exception 'You can no longer add to this';
  end if;
  if p_amount is null or p_amount < 0.01 or p_amount >= 1000000000000 then
    raise exception 'Payment must be positive';
  end if;
  v_amount := round(p_amount, 2);
  if p_on is null or p_on > public.family_today() then
    raise exception 'Choose a date up to today';
  end if;
  if not public.family_covers(v_share.from_month, v_share.to_month, p_on) then
    raise exception 'That date is outside the months shared with you';
  end if;

  if v_share.account_id is null and v_share.card_id is null then
    insert into public.family_payments (user_id, owner_id, loan_id, pot_id, rule_id, amount, paid_on, notes)
    values (v_me, v_share.user_id, v_share.loan_id, v_share.pot_id, v_share.rule_id, v_amount, p_on, v_note);
    return;
  end if;

  raise exception 'Use your own account for this';
end;
$fn$;

-- ---------------------------------------------------------------- Confirming from one's own account

-- Each person uses only their own accounts and cards, so these are replaced by confirm_from_own.
drop function if exists public.confirm_family_entry(uuid), public.undo_family_confirm(uuid), public.change_family_entry(uuid, text, text, numeric, date), public.pay_family_bill(uuid, numeric, date, text);

-- Pays or confirms an entry from an account or card of the caller. It is a repeating entry of either person, or anything the
-- other person has still to pay. One of the other person moves to the ledger of the caller, for this time only. An EMI stays
-- with its loan, and what the caller paid is an entry of their own.
create or replace function public.confirm_from_own(p_id uuid, p_item uuid)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $fn$
declare
  v_me uuid := auth.uid();
  v_partner uuid := public.family_partner(auth.uid());
  v_row public.expenses%rowtype;
  v_income public.income_entries%rowtype;
  v_account uuid;
  v_card public.credit_cards%rowtype;
  v_on date;
  v_bill date;
  v_due date;
  v_id uuid := gen_random_uuid();
  v_paid numeric(14,2);
  v_emi record;
begin
  if v_me is null then
    raise exception 'Not authenticated';
  end if;
  -- This also changes the caller's own ledger, past the rules of its tables.
  if not public.account_approved() then
    raise exception 'Account not approved';
  end if;
  select a.id into v_account from public.financial_accounts a where a.id = p_item and a.user_id = v_me and a.enabled;
  select c.* into v_card from public.credit_cards c where c.id = p_item and c.user_id = v_me and c.enabled;
  if v_account is null and v_card.id is null then
    raise exception 'Choose an account or card of your own';
  end if;

  select e.* into v_row from public.expenses e
  where e.id = p_id and (
    (e.user_id = v_me and e.to_confirm and e.recurring_rule_id is not null)
    or (e.user_id = v_partner and (e.payment_method <> 'credit_card' or (e.to_confirm and e.recurring_rule_id is not null))
      and exists (select 1 from public.family_expenses(v_me) x where x.expense_id = e.id)))
  for update;
  if found then
    v_paid := coalesce((select sum(p.amount) from public.expense_payments p where p.expense_id = p_id), 0);
    if v_paid >= v_row.amount or (v_paid > 0 and v_row.user_id = v_me) then
      raise exception 'This is already confirmed';
    end if;
    if exists (select 1 from public.recurring_rules r where r.id = v_row.recurring_rule_id and r.emi_left is not null) then
      raise exception 'A card EMI is paid through its card';
    end if;
    if v_row.user_id <> v_me and v_row.investment_id is not null then
      raise exception 'An investment is confirmed by its owner';
    end if;
    if v_row.user_id <> v_me and exists (select 1 from public.family_payments f where f.expense_id = p_id) then
      raise exception 'A payment is already noted for this';
    end if;
    v_on := least(coalesce(v_row.recurring_on, v_row.due_date, v_row.billing_date), public.family_today());
    if v_card.id is not null then
      select d.bill_date, d.due_date into v_bill, v_due from public.card_bill_dates(v_on, v_card.billing_day, v_card.due_day) d;
    else
      v_bill := case when v_row.payment_method = 'credit_card' then coalesce(v_row.purchase_date, v_row.billing_date) else v_row.billing_date end;
      v_due := case when v_row.payment_method = 'credit_card' then v_bill else v_row.due_date end;
    end if;
    if v_row.user_id = v_me then
      -- What it was for the other person must not be lost.
      if exists (select 1 from public.family_confirms c where c.id = p_id and c.owner_id <> v_me) then
        raise exception 'This is already confirmed';
      end if;
      v_id := p_id;
      insert into public.family_confirms (id, kind, owner_id, payer_id, shared_with, original)
      values (p_id, 'expense', v_me, v_me, case when exists (select 1 from public.family_expenses_seen(v_me, false) x where x.expense_id = p_id) then v_partner end, to_jsonb(v_row))
      on conflict (id) do update set shared_with = excluded.shared_with, original = excluded.original
      where family_confirms.owner_id = excluded.owner_id and family_confirms.payer_id = excluded.payer_id;
      update public.expenses set account_id = v_account, card_id = v_card.id, billing_date = v_bill, due_date = v_due,
        payment_method = case when v_card.id is not null then 'credit_card' when payment_method = 'credit_card' then 'bank' else payment_method end,
        purchase_date = case when v_card.id is not null then v_on end, to_confirm = v_card.id is null
      where id = p_id;
    else
      insert into public.family_confirms (id, kind, owner_id, payer_id, shared_with, original) values (v_id, case when v_paid > 0 then 'part' else 'expense' end, v_partner, v_me, v_partner, to_jsonb(v_row) || jsonb_build_object('left', v_row.amount - v_paid));
      if v_paid > 0 then
        -- What its owner paid stays with them.
        update public.expenses set amount = v_paid where id = p_id;
        v_row.amount := v_row.amount - v_paid;
      else
        delete from public.expenses where id = p_id;
      end if;
      insert into public.expenses (id, user_id, category_id, account_id, card_id, name, amount, payment_method, purchase_date, billing_date, due_date, notes)
      values (v_id, v_me, (select c.id from public.categories c where c.user_id = v_me and c.kind = 'expense' and lower(trim(c.name)) = lower(trim(v_row.name)) limit 1),
        v_account, v_card.id, v_row.name, v_row.amount, case when v_card.id is not null then 'credit_card' else 'bank' end,
        case when v_card.id is not null then v_on end, v_bill, v_due, v_row.notes);
    end if;
    if v_account is not null then
      insert into public.expense_payments (user_id, expense_id, account_id, amount, payment_date) values (v_me, v_id, v_account, v_row.amount, v_on);
    end if;
    return;
  end if;

  select n.id, n.due_date, n.emi_amount, n.status, l.name, l.id as loan_id into v_emi from public.loan_installments n join public.loans l on l.id = n.loan_id
  where n.id = p_id and n.user_id = v_partner and l.status = 'active' and not l.family_private and n.status <> 'foreclosed' and exists (select 1 from public.family_members(v_me))
    and exists (select 1 from public.family_shares s where s.user_id = v_partner and s.loan_id = l.id)
  for update of n;
  if found then
    v_paid := v_emi.emi_amount - coalesce((select sum(p.amount) from public.loan_installment_payments p where p.installment_id = p_id), 0)
      - coalesce((select sum(e.amount) from public.family_confirms c join public.expenses e on e.id = c.id where c.kind = 'emi' and c.owner_id = v_partner and c.original ->> 'id' = p_id::text), 0);
    if v_paid <= 0 then
      raise exception 'This is already confirmed';
    end if;
    if exists (select 1 from public.family_payments f where f.loan_id = v_emi.loan_id and date_trunc('month', f.paid_on) = date_trunc('month', v_emi.due_date)) then
      raise exception 'A payment is already noted for this';
    end if;
    v_on := least(v_emi.due_date, public.family_today());
    v_bill := v_on;
    v_due := v_emi.due_date;
    if v_card.id is not null then
      select d.bill_date, d.due_date into v_bill, v_due from public.card_bill_dates(v_on, v_card.billing_day, v_card.due_day) d;
    end if;
    insert into public.family_confirms (id, kind, owner_id, payer_id, shared_with, original) values (v_id, 'emi', v_partner, v_me, v_partner, jsonb_build_object('id', p_id));
    insert into public.expenses (id, user_id, account_id, card_id, name, amount, payment_method, purchase_date, billing_date, due_date)
    values (v_id, v_me, v_account, v_card.id, left(v_emi.name || ' EMI', 120), v_paid, case when v_card.id is not null then 'credit_card' else 'bank' end, case when v_card.id is not null then v_on end, v_bill, v_due);
    if v_account is not null then
      insert into public.expense_payments (user_id, expense_id, account_id, amount, payment_date) values (v_me, v_id, v_account, v_paid, v_on);
    end if;
    return;
  end if;

  -- Income of the other person that reached the caller. Their own is confirmed in the usual way.
  select i.* into v_income from public.income_entries i
  where i.id = p_id and i.user_id = v_partner and i.to_confirm and i.recurring_rule_id is not null and public.family_sees_income(v_me, i.id)
  for update;
  if not found or v_account is null then
    raise exception 'You can no longer change this';
  end if;
  if v_income.status = 'received' then
    raise exception 'This is already confirmed';
  end if;
  if v_income.investment_id is not null then
    raise exception 'An investment is confirmed by its owner';
  end if;
  insert into public.family_confirms (id, kind, owner_id, payer_id, shared_with, original) values (v_id, 'income', v_partner, v_me, v_partner, to_jsonb(v_income));
  delete from public.income_entries where id = p_id;
  insert into public.income_entries (id, user_id, category_id, account_id, source, description, expected_amount, actual_amount, expected_date, actual_date, status, notes)
  values (v_id, v_me, (select c.id from public.categories c where c.user_id = v_me and c.kind = 'income' and lower(trim(c.name)) = lower(trim(v_income.source)) limit 1),
    v_account, v_income.source, v_income.description, v_income.expected_amount, v_income.expected_amount, v_income.expected_date, least(v_income.expected_date, public.family_today()), 'received', v_income.notes);
end;
$fn$;

-- Adds something from Coming up of the other person to the ledger of the caller, and takes it off that list, or does neither.
-- Like add_planned_expense, trying again after a lost connection adds nothing.
create or replace function public.add_family_plan(p_plan uuid, p_id uuid, p_entry jsonb, p_paid_on date, p_account_id uuid)
returns uuid
language plpgsql
security definer
set search_path = public, pg_temp
as $fn$
declare
  v_me uuid := auth.uid();
  v_plan public.planned_expenses%rowtype;
begin
  if v_me is null then
    raise exception 'Not authenticated';
  end if;
  if not public.account_approved() then
    raise exception 'Account not approved';
  end if;
  if exists (select 1 from public.family_confirms c join public.expenses e on e.id = c.id where c.id = p_id and c.payer_id = v_me and c.original ->> 'id' = p_plan::text) then
    return p_id;
  end if;
  select e.* into v_plan from public.planned_expenses e where e.id = p_plan and e.user_id = public.family_partner(v_me)
    and exists (select 1 from public.family_plan_rows(v_me) x where x.id = e.id)
  for update;
  if not found or exists (select 1 from public.expenses e where e.id = p_id) then
    raise exception 'Planned expense not found';
  end if;
  -- An account or card that is not the caller's is refused by the keys of both tables.
  -- It cannot be kept from the person it came from.
  perform public.save_expense(p_id, true, p_entry || jsonb_build_object('family_private', false), p_paid_on, p_account_id);
  insert into public.family_confirms (id, kind, owner_id, payer_id, shared_with, original) values (p_id, 'plan', v_plan.user_id, v_me, v_plan.user_id, to_jsonb(v_plan));
  delete from public.planned_expenses where id = p_plan;
  return p_id;
end;
$fn$;

-- Puts an entry back to how it was before the caller confirmed it. p_id is the entry that was confirmed.
create or replace function public.undo_confirm_from_own(p_id uuid)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $fn$
declare
  v_me uuid := auth.uid();
  v_done public.family_confirms%rowtype;
  v_before public.expenses%rowtype;
begin
  if v_me is null then
    raise exception 'Not authenticated';
  end if;
  if not public.account_approved() then
    raise exception 'Account not approved';
  end if;
  select c.* into v_done from public.family_confirms c where c.original ->> 'id' = p_id::text and c.payer_id = v_me order by c.created_at desc limit 1 for update;
  -- Once they stopped sharing, there is nobody to give it back to.
  if not found or (v_done.owner_id <> v_me and public.family_partner(v_me) is distinct from v_done.owner_id) then
    raise exception 'You can no longer change this';
  end if;
  if v_done.owner_id <> v_me then
    -- Deleting it gives it back to its owner.
    delete from public.expenses where id = v_done.id and user_id = v_me;
    delete from public.income_entries where id = v_done.id and user_id = v_me;
    return;
  end if;
  v_before := jsonb_populate_record(null::public.expenses, v_done.original);
  delete from public.family_confirms where id = v_done.id;
  delete from public.expense_payments where expense_id = v_done.id and user_id = v_me;
  update public.expenses set account_id = v_before.account_id, card_id = v_before.card_id, payment_method = v_before.payment_method, purchase_date = v_before.purchase_date,
    billing_date = v_before.billing_date, due_date = v_before.due_date, to_confirm = true
  where id = v_done.id and user_id = v_me;
end;
$fn$;

-- Puts back what something was before the other person paid it.
create or replace function public.restore_family_confirm(p_done public.family_confirms)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $fn$
declare
  v_original jsonb := p_done.original;
  v_expense public.expenses%rowtype;
  v_income public.income_entries%rowtype;
  v_plan public.planned_expenses%rowtype;
begin
  if p_done.kind <> 'emi' and v_original ->> 'user_id' is distinct from p_done.owner_id::text then
    raise exception 'You can no longer change this';
  end if;
  if p_done.kind = 'emi' or (v_original ->> 'recurring_rule_id' is not null
    and not exists (select 1 from public.recurring_rules r where r.id::text = v_original ->> 'recurring_rule_id')) then
    return;
  end if;
  if p_done.kind = 'plan' then
    v_plan := jsonb_populate_record(null::public.planned_expenses, v_original);
    insert into public.planned_expenses select v_plan.* on conflict do nothing;
    return;
  end if;
  if p_done.kind = 'part' then
    update public.expenses set amount = amount + (v_original ->> 'left')::numeric where id::text = v_original ->> 'id' and user_id = p_done.owner_id;
    return;
  end if;
  -- What it belonged to may be gone by now.
  v_original := v_original || jsonb_build_object(
    'category_id', (select c.id from public.categories c where c.id::text = v_original ->> 'category_id'),
    'account_id', (select a.id from public.financial_accounts a where a.id::text = v_original ->> 'account_id'));
  begin
    if p_done.kind = 'expense' then
      v_expense := jsonb_populate_record(null::public.expenses, v_original);
      insert into public.expenses select v_expense.*;
    else
      v_income := jsonb_populate_record(null::public.income_entries, v_original);
      insert into public.income_entries select v_income.*;
    end if;
  exception when integrity_constraint_violation then
    -- It is there already, or its card is gone. Deleting must still work.
    null;
  end;
end;
$fn$;

-- When whoever paid deletes the entry, it goes back to its owner, still to be paid or confirmed. Not once they stopped sharing.
create or replace function public.give_entry_back()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $fn$
declare
  v_done public.family_confirms%rowtype;
begin
  delete from public.family_confirms where id = old.id returning * into v_done;
  if found and v_done.owner_id <> v_done.payer_id and public.family_partner(v_done.owner_id) is not distinct from v_done.payer_id then
    perform public.restore_family_confirm(v_done);
  end if;
  return null;
end;
$fn$;

-- The owner takes back what the other person paid, such as something that was not paid after all. It works after they stopped
-- sharing too. What the other person entered stays in their own ledger. p_id is that entry.
create or replace function public.take_back_entry(p_id uuid)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $fn$
declare
  v_me uuid := auth.uid();
  v_done public.family_confirms%rowtype;
begin
  if v_me is null then
    raise exception 'Not authenticated';
  end if;
  if not public.account_approved() then
    raise exception 'Account not approved';
  end if;
  delete from public.family_confirms where id = p_id and owner_id = v_me and payer_id <> v_me returning * into v_done;
  if not found then
    raise exception 'You can no longer change this';
  end if;
  perform public.restore_family_confirm(v_done);
end;
$fn$;
drop trigger if exists expenses_give_back on public.expenses;
create trigger expenses_give_back after delete on public.expenses for each row execute function public.give_entry_back();
drop trigger if exists income_give_back on public.income_entries;
create trigger income_give_back after delete on public.income_entries for each row execute function public.give_entry_back();

revoke all on function public.family_everything(uuid), public.fill_family_shares(uuid), public.share_new_item(), public.family_expenses(uuid), public.family_confirmed_with(uuid, uuid), public.family_sees_income(uuid, uuid), public.give_entry_back(), public.family_plan_rows(uuid), public.family_expenses_seen(uuid, boolean), public.forget_shared_with(), public.keep_taken_visible(), public.keep_taken_single(), public.restore_family_confirm(public.family_confirms) from public, anon, authenticated;
revoke all on function public.my_family_everything(), public.set_family_everything(boolean), public.my_family_plans(), public.set_family_plans(boolean), public.family_plans(), public.add_family_plan(uuid, uuid, jsonb, date, uuid), public.agree_family_ledger(boolean), public.confirm_from_own(uuid, uuid), public.undo_confirm_from_own(uuid), public.take_back_entry(uuid) from public, anon;
grant execute on function public.my_family_everything(), public.set_family_everything(boolean), public.my_family_plans(), public.set_family_plans(boolean), public.family_plans(), public.add_family_plan(uuid, uuid, jsonb, date, uuid), public.agree_family_ledger(boolean), public.confirm_from_own(uuid, uuid), public.undo_confirm_from_own(uuid), public.take_back_entry(uuid) to authenticated;

notify pgrst, 'reload schema';

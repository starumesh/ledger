-- Family: share everything at once, keep any entry private, and record a repeating bill where it was really paid.
-- The publish workflow runs this. By hand, paste it into the Supabase SQL editor after every earlier file. Running it twice
-- is harmless.

do $$
begin
  if to_regprocedure('public.confirm_family_entry(uuid)') is null then
    raise exception using message = 'Run this file before this one: 20270109090000_family_ledger.sql';
  end if;
end $$;

-- ---------------------------------------------------------------- Any entry can be private

alter table public.income_entries add column if not exists family_private boolean not null default false;
alter table public.receivables add column if not exists family_private boolean not null default false;
alter table public.account_transfers add column if not exists family_private boolean not null default false;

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
  add column if not exists invitee_shares_all boolean not null default false;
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

-- ---------------------------------------------------------------- Bills confirmed as paid in another way

-- A repeating bill that was confirmed from another account or card than it was set up with, or by the other person. `id` is the
-- expense it became, which is in the ledger of whoever paid, and `original` is the entry as it was, for putting it back.
create table if not exists public.family_confirms (
  id uuid primary key,
  owner_id uuid not null references public.profiles (id) on delete cascade,
  payer_id uuid not null references public.profiles (id) on delete cascade,
  by_id uuid references public.profiles (id) on delete set null,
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

-- ---------------------------------------------------------------- What is shared, which nobody can call directly

-- Same as the earlier definition, for people who share everything, and without private entries. Those are not shared at all,
-- so `masked` is always false.
create or replace function public.family_expenses(p_me uuid)
returns table (expense_id uuid, owner_id uuid, masked boolean)
language sql
stable
security definer
set search_path = public, pg_temp
as $fn$
  select e.id, e.user_id, false
  from public.family_members(p_me) m
  cross join lateral (select public.family_everything(m.member) as everything) a
  join public.expenses e on e.user_id = m.member
  where not e.family_private and (a.everything or exists (select 1 from public.family_confirms c where c.id = e.id) or case
    when e.payment_method = 'credit_card' then exists (select 1 from public.family_shares s where s.user_id = e.user_id and s.card_id = e.card_id)
    else exists (select 1 from public.family_shares s where s.user_id = e.user_id and (s.account_id = e.account_id
        or s.account_id in (select p.account_id from public.expense_payments p where p.expense_id = e.id)))
      or (e.investment_id is null and lower(trim(e.name)) <> all (public.family_investment_names())
        and coalesce(e.due_date, e.billing_date) >= m.bills_from and (e.recurring_rule_id is not null or not e.paid_when_added)) end);
$fn$;

create or replace function public.family_sees_income(p_me uuid, p_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $fn$
  select exists (select 1 from public.family_members(p_me) m join public.income_entries i on i.user_id = m.member
    where i.id = p_id and not i.family_private
      and (public.family_everything(m.member) or exists (select 1 from public.family_shares s where s.user_id = i.user_id and s.account_id = i.account_id)));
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
      where p.user_id in (v_me, v_partner) and (s.share is not null or b.share is not null)
      union all
      select p.id, p.user_id, 'emi-pay', l.name || ' EMI', '', p.amount, p.payment_date, false, coalesce(s.share, b.share), true, b.share is not null
      from public.loan_installment_payments p join public.loans l on l.id = p.loan_id
      left join shares s on s.account_id = p.account_id left join shares b on b.loan_id = p.loan_id
      where p.user_id in (v_me, v_partner) and (s.share is not null or b.share is not null)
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
          where i.user_id in (v_me, v_partner) and not i.family_private and (s.share is not null or case when i.user_id = v_me then v_mine_all else v_theirs_all end)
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
            public.money_text(coalesce((select sum(p.amount) from public.loan_installment_payments p where p.installment_id = n.id), 0)), n.due_date, null, n.due_date, false, false, s.share, false, true, false, false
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
          'payments', coalesce((select jsonb_agg(jsonb_build_object('amount', public.money_text(p.amount), 'on', p.payment_date) order by p.payment_date, p.id) from public.card_statement_payments p join public.card_statements t on t.id = p.statement_id where t.card_id = c.id), '[]'::jsonb),
          'statements', coalesce((select jsonb_agg(jsonb_build_object('id', u.id, 'month', u.month, 'statementDate', u.statement_date, 'dueDate', u.due_date, 'amountDue', public.money_text(u.amount_due)) order by u.month) from public.statement_uploads u where u.card_id = c.id), '[]'::jsonb)
          ) order by c.name, s.share)
        from shares s join public.credit_cards c on c.id = s.card_id), '[]'::jsonb),
      'loans', coalesce((select jsonb_agg(jsonb_build_object('share', s.share, 'mine', s.user_id = v_me, 'name', l.name, 'lastFour', l.last_four) order by l.name, s.share)
        from shares s join public.loans l on l.id = s.loan_id where l.status = 'active'), '[]'::jsonb)
    ));
end;
$fn$;

create or replace function public.confirm_family_entry(p_id uuid)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $fn$
declare
  v_me uuid := auth.uid();
  v_partner uuid := public.family_partner(auth.uid());
  v_expense public.expenses%rowtype;
  v_income public.income_entries%rowtype;
  v_account uuid;
begin
  if v_me is null then
    raise exception 'Not authenticated';
  end if;
  select e.* into v_expense from public.expenses e
  where e.id = p_id and e.user_id = v_partner and e.to_confirm and e.recurring_rule_id is not null
    and exists (select 1 from public.family_expenses(v_me) x where x.expense_id = e.id and not x.masked)
  for update;
  if found then
    if v_expense.payment_method = 'credit_card' then
      update public.expenses set to_confirm = false, confirmed_by = v_me where id = p_id;
      return;
    end if;
    if exists (select 1 from public.expense_payments p where p.expense_id = p_id) then
      raise exception 'This is already confirmed';
    end if;
    -- One without an account can only come from the one account there is.
    select case when count(*) = 1 then min(a.id::text)::uuid end into v_account from public.financial_accounts a
    where a.user_id = v_partner and a.enabled and (v_expense.account_id is null or a.id = v_expense.account_id);
    if v_account is null then
      raise exception 'This has no account to record it in';
    end if;
    insert into public.expense_payments (user_id, expense_id, account_id, amount, payment_date)
    values (v_partner, p_id, v_account, v_expense.amount, least(coalesce(v_expense.due_date, v_expense.billing_date), public.family_today()));
    update public.expenses set confirmed_by = v_me where id = p_id;
    return;
  end if;
  select i.* into v_income from public.income_entries i
  where i.id = p_id and i.user_id = v_partner and i.to_confirm and i.recurring_rule_id is not null and public.family_sees_income(v_me, i.id)
  for update;
  if not found then
    raise exception 'You can no longer change this';
  end if;
  if v_income.status = 'received' then
    raise exception 'This is already confirmed';
  end if;
  select case when count(*) = 1 then min(a.id::text)::uuid end into v_account from public.financial_accounts a
  where a.user_id = v_partner and a.enabled and (v_income.account_id is null or a.id = v_income.account_id);
  if v_account is null then
    raise exception 'This has no account to record it in';
  end if;
  update public.income_entries set status = 'received', account_id = v_account, actual_amount = v_income.expected_amount, actual_date = least(v_income.expected_date, public.family_today()), confirmed_by = v_me
  where id = p_id;
end;
$fn$;

create or replace function public.undo_family_confirm(p_id uuid)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $fn$
declare
  v_me uuid := auth.uid();
  v_partner uuid := public.family_partner(auth.uid());
  v_expense public.expenses%rowtype;
begin
  if v_me is null then
    raise exception 'Not authenticated';
  end if;
  select e.* into v_expense from public.expenses e
  where e.id = p_id and e.user_id = v_partner and e.confirmed_by = v_me
    and exists (select 1 from public.family_expenses(v_me) x where x.expense_id = e.id and not x.masked)
  for update;
  if found and v_expense.payment_method = 'credit_card' then
    update public.expenses set to_confirm = true, confirmed_by = null where id = p_id;
    return;
  end if;
  if found and (select count(*) from public.expense_payments p where p.expense_id = p_id) = 1 then
    delete from public.expense_payments where expense_id = p_id;
    return;
  end if;
  update public.income_entries i set status = 'expected', actual_amount = null, actual_date = null, confirmed_by = null
  where i.id = p_id and i.user_id = v_partner and i.confirmed_by = v_me and i.status = 'received' and public.family_sees_income(v_me, i.id);
  if not found then
    raise exception 'You can no longer change this';
  end if;
end;
$fn$;

-- Same as the earlier definition, for the newer kinds of account as well.
create or replace function public.add_family_entry(p_share uuid, p_income boolean, p_type text, p_note text, p_amount numeric, p_on date)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $fn$
declare
  v_me uuid := auth.uid();
  v_share public.family_shares%rowtype;
  v_account public.financial_accounts%rowtype;
  v_card public.credit_cards%rowtype;
  v_type text := trim(coalesce(p_type, ''));
  v_note text := nullif(left(trim(coalesce(p_note, '')), 200), '');
  v_amount numeric(14,2);
  v_name text;
  v_category uuid;
  v_id uuid;
  v_bill date;
  v_due date;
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

  if char_length(v_type) not between 1 and 60 then
    raise exception 'Enter what this is for';
  end if;
  select coalesce(nullif(trim(display_name), ''), username) into v_name from public.profiles where id = v_me;

  if v_share.card_id is not null then
    select * into v_card from public.credit_cards where id = v_share.card_id and enabled;
    if not found then
      raise exception 'You can no longer add to this';
    end if;
    select d.bill_date, d.due_date into v_bill, v_due from public.card_bill_dates(p_on, v_card.billing_day, v_card.due_day) d;
    insert into public.expenses (user_id, card_id, name, amount, payment_method, purchase_date, billing_date, due_date, notes, added_by, added_by_name)
    values (v_share.user_id, v_card.id, v_type, v_amount, 'credit_card', p_on, v_bill, v_due, v_note, v_me, v_name);
    return;
  end if;

  select * into v_account from public.financial_accounts where id = v_share.account_id and enabled;
  if not found then
    raise exception 'You can no longer add to this';
  end if;
  select c.id into v_category from public.categories c
  where c.user_id = v_share.user_id and c.kind = case when p_income then 'income' else 'expense' end and lower(trim(c.name)) = lower(v_type) limit 1;
  if p_income then
    insert into public.income_entries (user_id, category_id, account_id, source, description, expected_amount, actual_amount, expected_date, actual_date, status, notes, added_by, added_by_name)
    values (v_share.user_id, v_category, v_account.id, v_type, v_note, v_amount, v_amount, p_on, p_on, 'received', v_note, v_me, v_name);
  else
    insert into public.expenses (user_id, category_id, account_id, name, amount, payment_method, billing_date, due_date, notes, added_by, added_by_name)
    values (v_share.user_id, v_category, v_account.id, v_type, v_amount, case when v_account.kind in ('cash', 'upi') then v_account.kind else 'bank' end, p_on, p_on, v_note, v_me, v_name)
    returning id into v_id;
    insert into public.expense_payments (user_id, expense_id, account_id, amount, payment_date)
    values (v_share.user_id, v_id, v_account.id, v_amount, p_on);
  end if;
end;
$fn$;

-- ---------------------------------------------------------------- Confirming what was paid in another way

-- Confirms a repeating entry of either person as paid by one of the two, from one of their accounts or cards. It is recorded in
-- the ledger of whoever paid. p_item is an account or a card of the caller, or a share of the other person. Income stays with
-- its owner, and p_item is the account it reached.
create or replace function public.confirm_paid_by(p_id uuid, p_by_me boolean, p_item uuid)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $fn$
declare
  v_me uuid := auth.uid();
  v_partner uuid := public.family_partner(auth.uid());
  v_payer uuid := case when p_by_me then auth.uid() else public.family_partner(auth.uid()) end;
  v_row public.expenses%rowtype;
  v_income public.income_entries%rowtype;
  v_account uuid;
  v_card public.credit_cards%rowtype;
  v_on date;
  v_bill date;
  v_due date;
  v_id uuid := p_id;
  v_shared boolean;
begin
  if v_me is null then
    raise exception 'Not authenticated';
  end if;
  -- This also changes the caller's own ledger, past the rules of its tables.
  if not public.account_approved() then
    raise exception 'Account not approved';
  end if;
  if v_payer is null or (v_payer <> v_me and not exists (select 1 from public.family_members(v_me))) then
    raise exception 'You can no longer change this';
  end if;
  if v_payer = v_me then
    select a.id into v_account from public.financial_accounts a where a.id = p_item and a.user_id = v_me and a.enabled;
    select c.* into v_card from public.credit_cards c where c.id = p_item and c.user_id = v_me and c.enabled;
  else
    select a.id into v_account from public.family_shares s join public.financial_accounts a on a.id = s.account_id where s.id = p_item and s.user_id = v_partner and s.access = 'add' and a.enabled;
    select c.* into v_card from public.family_shares s join public.credit_cards c on c.id = s.card_id where s.id = p_item and s.user_id = v_partner and s.access = 'add' and c.enabled;
  end if;
  if v_account is null and v_card.id is null then
    raise exception 'Choose what it was paid from';
  end if;

  select e.* into v_row from public.expenses e where e.id = p_id and e.user_id in (v_me, v_partner) and e.to_confirm and e.recurring_rule_id is not null for update;
  if not found then
    select i.* into v_income from public.income_entries i
    where i.id = p_id and i.user_id = v_payer and i.to_confirm and i.recurring_rule_id is not null and (i.user_id = v_me or public.family_sees_income(v_me, i.id)) for update;
    if not found or v_account is null then
      raise exception 'You can no longer change this';
    end if;
    if v_income.status = 'received' then
      raise exception 'This is already confirmed';
    end if;
    update public.income_entries set status = 'received', account_id = v_account, actual_amount = expected_amount, actual_date = least(expected_date, public.family_today()),
      confirmed_by = case when user_id <> v_me then v_me end
    where id = p_id;
    return;
  end if;

  v_shared := exists (select 1 from public.family_expenses(v_me) x where x.expense_id = p_id);
  -- An entry only its owner knows of can only be paid by its owner.
  if not v_shared and (v_row.user_id <> v_me or v_payer <> v_me) then
    raise exception 'You can no longer change this';
  end if;
  if exists (select 1 from public.expense_payments p where p.expense_id = p_id) then
    raise exception 'This is already confirmed';
  end if;
  if exists (select 1 from public.recurring_rules r where r.id = v_row.recurring_rule_id and r.emi_left is not null) then
    raise exception 'A card EMI is paid through its card';
  end if;
  if v_payer <> v_row.user_id and v_row.investment_id is not null then
    raise exception 'An investment is paid by its owner';
  end if;
  if v_payer <> v_row.user_id and exists (select 1 from public.family_payments f where f.expense_id = p_id) then
    raise exception 'A payment is already noted for this';
  end if;

  v_on := least(coalesce(v_row.recurring_on, v_row.due_date, v_row.billing_date), public.family_today());
  if v_card.id is not null then
    select d.bill_date, d.due_date into v_bill, v_due from public.card_bill_dates(v_on, v_card.billing_day, v_card.due_day) d;
  else
    v_bill := case when v_row.payment_method = 'credit_card' then coalesce(v_row.purchase_date, v_row.billing_date) else v_row.billing_date end;
    v_due := case when v_row.payment_method = 'credit_card' then v_bill else v_row.due_date end;
  end if;

  if v_payer = v_row.user_id then
    insert into public.family_confirms (id, owner_id, payer_id, by_id, original) values (p_id, v_row.user_id, v_payer, v_me, to_jsonb(v_row))
    on conflict (id) do update set by_id = excluded.by_id, original = excluded.original;
    update public.expenses set account_id = v_account, card_id = v_card.id, billing_date = v_bill, due_date = v_due,
      payment_method = case when v_card.id is not null then 'credit_card' when payment_method = 'credit_card' then 'bank' else payment_method end,
      purchase_date = case when v_card.id is not null then v_on end, to_confirm = v_card.id is null
    where id = p_id;
  else
    v_id := gen_random_uuid();
    insert into public.family_confirms (id, owner_id, payer_id, by_id, original) values (v_id, v_row.user_id, v_payer, v_me, to_jsonb(v_row));
    delete from public.expenses where id = p_id;
    insert into public.expenses (id, user_id, category_id, account_id, card_id, name, amount, payment_method, purchase_date, billing_date, due_date, notes)
    values (v_id, v_payer, (select c.id from public.categories c where c.user_id = v_payer and c.kind = 'expense' and lower(trim(c.name)) = lower(trim(v_row.name)) limit 1),
      v_account, v_card.id, v_row.name, v_row.amount, case when v_card.id is not null then 'credit_card' else 'bank' end,
      case when v_card.id is not null then v_on end, v_bill, v_due, v_row.notes);
  end if;
  if v_account is not null then
    insert into public.expense_payments (user_id, expense_id, account_id, amount, payment_date) values (v_payer, v_id, v_account, v_row.amount, v_on);
  end if;
  -- Last, because a payment ends the undo of whoever confirmed it before.
  if v_payer <> v_me then
    update public.expenses set confirmed_by = v_me where id = v_id;
  end if;
end;
$fn$;

-- Puts a bill back to how it was before confirm_paid_by. p_id is the entry that was confirmed. In the ledger of the other
-- person this ends once they change it.
create or replace function public.undo_confirm_paid(p_id uuid)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $fn$
declare
  v_me uuid := auth.uid();
  v_partner uuid := public.family_partner(auth.uid());
  v_done public.family_confirms%rowtype;
  v_before public.expenses%rowtype;
begin
  if v_me is null then
    raise exception 'Not authenticated';
  end if;
  -- This also changes the caller's own ledger, past the rules of its tables.
  if not public.account_approved() then
    raise exception 'Account not approved';
  end if;
  select c.* into v_done from public.family_confirms c join public.expenses e on e.id = c.id and e.user_id = c.payer_id
  where c.original ->> 'id' = p_id::text and c.by_id = v_me and c.owner_id in (v_me, v_partner) and c.payer_id in (v_me, v_partner)
    and (c.payer_id = v_me or e.confirmed_by = v_me)
  for update;
  if not found then
    raise exception 'You can no longer change this';
  end if;
  if v_done.owner_id <> v_done.payer_id then
    -- Deleting it gives the bill back to its owner.
    delete from public.expenses where id = v_done.id;
    return;
  end if;
  v_before := jsonb_populate_record(null::public.expenses, v_done.original);
  delete from public.family_confirms where id = v_done.id;
  delete from public.expense_payments where expense_id = v_done.id;
  update public.expenses set account_id = v_before.account_id, card_id = v_before.card_id, payment_method = v_before.payment_method, purchase_date = v_before.purchase_date,
    billing_date = v_before.billing_date, due_date = v_before.due_date, to_confirm = true, confirmed_by = null
  where id = v_done.id;
end;
$fn$;

-- When whoever paid deletes the entry, the bill goes back to its owner, still to be confirmed. Not once they stopped sharing.
create or replace function public.give_bill_back()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $fn$
declare
  v_done public.family_confirms%rowtype;
  v_before public.expenses%rowtype;
begin
  delete from public.family_confirms where id = old.id returning * into v_done;
  if not found or v_done.owner_id = v_done.payer_id or public.family_partner(v_done.owner_id) is distinct from v_done.payer_id then
    return null;
  end if;
  v_before := jsonb_populate_record(null::public.expenses, v_done.original);
  -- What it belonged to may be gone by now.
  if not exists (select 1 from public.recurring_rules r where r.id = v_before.recurring_rule_id) then
    return null;
  end if;
  v_before.category_id := (select c.id from public.categories c where c.id = v_before.category_id);
  v_before.account_id := (select a.id from public.financial_accounts a where a.id = v_before.account_id);
  v_before.confirmed_by := null;
  begin
    insert into public.expenses select v_before.*;
  exception when integrity_constraint_violation then
    -- It is there already, or its card is gone. Deleting must still work.
    null;
  end;
  return null;
end;
$fn$;
drop trigger if exists expenses_give_back on public.expenses;
create trigger expenses_give_back after delete on public.expenses for each row execute function public.give_bill_back();

revoke all on function public.family_everything(uuid), public.fill_family_shares(uuid), public.share_new_item(), public.family_expenses(uuid), public.family_sees_income(uuid, uuid), public.give_bill_back() from public, anon, authenticated;
revoke all on function public.my_family_everything(), public.set_family_everything(boolean), public.agree_family_ledger(boolean), public.confirm_paid_by(uuid, boolean, uuid), public.undo_confirm_paid(uuid) from public, anon;
grant execute on function public.my_family_everything(), public.set_family_everything(boolean), public.agree_family_ledger(boolean), public.confirm_paid_by(uuid, boolean, uuid), public.undo_confirm_paid(uuid) to authenticated;

notify pgrst, 'reload schema';

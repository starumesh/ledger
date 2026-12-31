-- Family as one ledger: what two linked people see together, in one list.
-- The publish workflow runs this. By hand, paste it into the Supabase SQL editor after every earlier file. Running it twice
-- is harmless.
--
-- Nothing here opens a table to anyone else. family_ledger gives out what is shared, after both people agreed to it, and
-- gives the two the same rows. docs/SECURITY.md has the rules.

do $$
begin
  if to_regclass('public.account_transfers') is null then
    raise exception using message = 'Run this file before this one: 20270108090000_account_types_and_transfers.sql';
  end if;
end $$;

-- ---------------------------------------------------------------- What a person keeps to themselves

alter table public.expenses add column if not exists family_private boolean not null default false;
alter table public.recurring_rules add column if not exists family_private boolean not null default false;

-- A repeating bill and all its entries are private together. A new entry follows its rule, and marking one marks the rule and
-- the others.
create or replace function public.start_bill_private()
returns trigger
language plpgsql
set search_path = public
as $fn$
begin
  new.family_private := new.family_private or coalesce((select r.family_private from public.recurring_rules r where r.id = new.recurring_rule_id), false);
  return new;
end;
$fn$;
drop trigger if exists expenses_start_private on public.expenses;
create trigger expenses_start_private before insert on public.expenses
for each row when (new.recurring_rule_id is not null) execute function public.start_bill_private();
-- An entry that is taken as one of a rule's repeats can make that rule private, but never open it up.
drop trigger if exists expenses_join_private on public.expenses;
create trigger expenses_join_private before update of recurring_rule_id on public.expenses
for each row when (new.recurring_rule_id is not null and new.recurring_rule_id is distinct from old.recurring_rule_id) execute function public.start_bill_private();

create or replace function public.keep_bill_private()
returns trigger
language plpgsql
set search_path = public
as $fn$
begin
  if tg_table_name = 'expenses' then
    update public.recurring_rules set family_private = new.family_private where id = new.recurring_rule_id and family_private <> new.family_private;
  else
    update public.expenses set family_private = new.family_private where recurring_rule_id = new.id and family_private <> new.family_private;
  end if;
  return null;
end;
$fn$;
drop trigger if exists expenses_keep_private on public.expenses;
create trigger expenses_keep_private after update of family_private, recurring_rule_id on public.expenses
for each row when (new.recurring_rule_id is not null and (new.family_private is distinct from old.family_private or new.recurring_rule_id is distinct from old.recurring_rule_id))
execute function public.keep_bill_private();
drop trigger if exists rules_keep_private on public.recurring_rules;
create trigger rules_keep_private after update of family_private on public.recurring_rules
for each row when (new.family_private is distinct from old.family_private) execute function public.keep_bill_private();

-- An expense that was paid as it was added is not a bill. Both rows are then written in one transaction, which gives them the
-- same time. Taking back everything that was paid leaves something still to pay, which is a bill. The app sets the mark again
-- when the person undoes that.
do $$
begin
  if not exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'expenses' and column_name = 'paid_when_added') then
    alter table public.expenses add column paid_when_added boolean not null default false;
    -- Without this, every one of them would look as if it had just been edited.
    alter table public.expenses disable trigger expenses_touch;
    update public.expenses e set paid_when_added = true
    where exists (select 1 from public.expense_payments p where p.expense_id = e.id and p.created_at = e.created_at);
    alter table public.expenses enable trigger expenses_touch;
  end if;
end $$;

create or replace function public.note_paid_when_added()
returns trigger
language plpgsql
set search_path = public
as $fn$
begin
  update public.expenses set paid_when_added = true where id = new.expense_id and created_at = new.created_at and not paid_when_added;
  return null;
end;
$fn$;
drop trigger if exists expense_payments_when_added on public.expense_payments;
create trigger expense_payments_when_added after insert on public.expense_payments
for each row execute function public.note_paid_when_added();

-- Who of the two confirmed a repeating entry, when that was not its owner. It is who can undo that.
alter table public.expenses add column if not exists confirmed_by uuid references public.profiles (id) on delete set null;
alter table public.income_entries add column if not exists confirmed_by uuid references public.profiles (id) on delete set null;

-- Forgotten once the owner changes it, so that nobody undoes what the owner did.
create or replace function public.forget_confirmed_by()
returns trigger
language plpgsql
set search_path = public
as $fn$
begin
  new.confirmed_by := null;
  return new;
end;
$fn$;
drop trigger if exists expenses_forget_confirmed on public.expenses;
create trigger expenses_forget_confirmed before update on public.expenses
for each row when (old.confirmed_by is not null and new.confirmed_by is not distinct from old.confirmed_by
  and (new.to_confirm, new.amount, new.payment_method, new.account_id, new.card_id) is distinct from (old.to_confirm, old.amount, old.payment_method, old.account_id, old.card_id)) execute function public.forget_confirmed_by();
drop trigger if exists income_forget_confirmed on public.income_entries;
create trigger income_forget_confirmed before update on public.income_entries
for each row when (old.confirmed_by is not null and new.confirmed_by is not distinct from old.confirmed_by
  and (new.status, new.actual_amount, new.actual_date, new.account_id) is distinct from (old.status, old.actual_amount, old.actual_date, old.account_id)) execute function public.forget_confirmed_by();

-- Runs as the owner of the database, because deleting an account deletes its payments as the sign-in service, which has no
-- rights on expenses.
create or replace function public.note_payment_changed()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $fn$
declare
  v_payment public.expense_payments%rowtype;
begin
  if tg_op = 'INSERT' then v_payment := new; else v_payment := old; end if;
  -- Any change to what was paid ends the undo of who confirmed it. confirm_family_entry sets that after its own payment.
  update public.expenses e set confirmed_by = null where e.id = v_payment.expense_id and e.user_id = v_payment.user_id and e.confirmed_by is not null;
  if tg_op = 'DELETE' then
    update public.expenses e set paid_when_added = false
    where e.id = old.expense_id and e.user_id = old.user_id and e.paid_when_added and not exists (select 1 from public.expense_payments p where p.expense_id = e.id);
  end if;
  return null;
end;
$fn$;
revoke all on function public.note_payment_changed() from public, anon, authenticated;
drop trigger if exists expense_payments_changed on public.expense_payments;
create trigger expense_payments_changed after insert or update or delete on public.expense_payments
for each row execute function public.note_payment_changed();

-- Same as the earlier definition, with the private mark.
create or replace function public.save_expense(p_id uuid, p_new boolean, p_entry jsonb, p_paid_on date, p_account_id uuid)
returns uuid
language plpgsql
security invoker
set search_path = public, pg_temp
as $fn$
declare
  v_row public.expenses%rowtype;
  v_left numeric(14,2);
begin
  if auth.uid() is null then
    raise exception 'Not authenticated';
  end if;
  select * into v_row from public.expenses where id = p_id and user_id = auth.uid() for update;
  if found then
    v_row := jsonb_populate_record(v_row, p_entry);
    update public.expenses set
      name = v_row.name, category_id = v_row.category_id, account_id = v_row.account_id, card_id = v_row.card_id,
      person_name = v_row.person_name, amount = v_row.amount, payment_method = v_row.payment_method,
      purchase_date = v_row.purchase_date, billing_date = v_row.billing_date, due_date = v_row.due_date, notes = v_row.notes,
      investment_id = v_row.investment_id, investment_included = v_row.investment_included, family_private = coalesce(v_row.family_private, false)
    where id = p_id;
  elsif p_new then
    v_row := jsonb_populate_record(null::public.expenses, p_entry);
    insert into public.expenses (id, name, category_id, account_id, card_id, person_name, amount, payment_method,
      purchase_date, billing_date, due_date, notes, investment_id, investment_included, family_private)
    values (p_id, v_row.name, v_row.category_id, v_row.account_id, v_row.card_id, v_row.person_name, v_row.amount, v_row.payment_method,
      v_row.purchase_date, v_row.billing_date, v_row.due_date, v_row.notes, v_row.investment_id, coalesce(v_row.investment_included, false), coalesce(v_row.family_private, false));
  else
    raise exception 'Expense not found';
  end if;
  if p_paid_on is not null then
    select e.amount - coalesce((select sum(p.amount) from public.expense_payments p where p.expense_id = e.id), 0) into v_left
    from public.expenses e where e.id = p_id;
    if v_left > 0 then
      perform public.record_expense_payment(p_id, v_left, p_paid_on, p_account_id);
    end if;
  end if;
  return p_id;
end;
$fn$;

-- ---------------------------------------------------------------- Agreeing

-- The first day of the month in which each of the two agreed to share this way. Bills are shared from then on.
alter table public.family_links
  add column if not exists inviter_agreed_on date,
  add column if not exists invitee_agreed_on date;

-- The app calls this once the person has read what is shared: with an invite they send, on accepting one, or later for
-- people who were linked before. Accounts, cards and loans they had chosen are then shared whole.
create or replace function public.agree_family_ledger()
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
  update public.family_links set inviter_agreed_on = coalesce(inviter_agreed_on, v_month)
  where inviter_id = v_me and ended_at is null;
  update public.family_links set invitee_agreed_on = coalesce(invitee_agreed_on, v_month)
  where invitee_id = v_me and accepted_at is not null and ended_at is null;
  -- What either chose under the older rules is widened once, when the second of them agrees.
  if v_before then
    return;
  end if;
  update public.family_shares set access = 'add', from_month = null, to_month = null
  where user_id in (select m.member from public.family_members(v_me) m) and pot_id is null and (access <> 'add' or from_month is not null);
end;
$fn$;

-- ---------------------------------------------------------------- Paying each other's bills

alter table public.family_payments add column if not exists expense_id uuid;
alter table public.family_payments drop constraint if exists family_payments_expense_fk;
alter table public.family_payments add constraint family_payments_expense_fk
  foreign key (expense_id, owner_id) references public.expenses (id, user_id) on delete cascade;
alter table public.family_payments drop constraint if exists family_payments_one_item;
alter table public.family_payments add constraint family_payments_one_item check (num_nonnulls(loan_id, pot_id, rule_id, expense_id) = 1);

-- ---------------------------------------------------------------- What is shared, which nobody can call directly

-- Both people of a link once both agreed, with the month each one's bills start. No rows otherwise.
create or replace function public.family_members(p_me uuid)
returns table (member uuid, bills_from date)
language sql
stable
security definer
set search_path = public, pg_temp
as $fn$
  select m.member, m.bills_from
  from public.family_links l
  cross join lateral (values (l.inviter_id, l.inviter_agreed_on), (l.invitee_id, l.invitee_agreed_on)) as m (member, bills_from)
  where p_me in (l.inviter_id, l.invitee_id) and public.family_partner(p_me) in (l.inviter_id, l.invitee_id)
    and l.accepted_at is not null and l.ended_at is null and l.inviter_agreed_on is not null and l.invitee_agreed_on is not null;
$fn$;

-- The entry types that are investments. Mirrors INVESTED_NAMES in src/domain/investments.ts.
create or replace function public.family_investment_names()
returns text[]
language sql
immutable
set search_path = public, pg_temp
as $fn$ select array['fixed deposit (fd)', 'recurring deposit (rd)', 'mutual fund / sip', 'stocks / equity', 'crypto', 'bonds', 'nsc', 'ppf', 'epf / pf', 'other investment', 'fd', 'fixed deposit', 'fixed deposits', 'rd', 'recurring deposit', 'recurring deposits', 'sip', 'mutual fund', 'mutual funds', 'mutual fund sip', 'stock', 'stocks', 'share', 'shares', 'equity', 'equities', 'cryptocurrency', 'bitcoin', 'bond', 'epf', 'pf', 'provident fund', 'investment', 'investments']; $fn$;

-- Every expense the two share. A bill is one that repeats, or that was added before it was paid. Investments are not bills.
-- `masked` is a private one paid from a shared account: the account would not add up without it, so what it paid shows.
create or replace function public.family_expenses(p_me uuid)
returns table (expense_id uuid, owner_id uuid, masked boolean)
language sql
stable
security definer
set search_path = public, pg_temp
as $fn$
  select x.id, x.user_id, x.private
  from (
    select e.id, e.user_id, e.family_private as private,
      e.payment_method = 'credit_card' as on_card,
      exists (select 1 from public.family_shares s where s.user_id = e.user_id and s.card_id = e.card_id) as card_shared,
      exists (select 1 from public.family_shares s where s.user_id = e.user_id and s.account_id = e.account_id) as account_shared,
      exists (select 1 from public.family_shares s join public.expense_payments p on p.account_id = s.account_id where s.user_id = e.user_id and p.expense_id = e.id) as paid_shared,
      e.investment_id is null and lower(trim(e.name)) <> all (public.family_investment_names())
        and coalesce(e.due_date, e.billing_date) >= m.bills_from
        and (e.recurring_rule_id is not null or not e.paid_when_added) as bill
    from public.family_members(p_me) m
    join public.expenses e on e.user_id = m.member
  ) x
  where case when x.on_card then x.card_shared when x.private then x.paid_shared else x.account_shared or x.paid_shared or x.bill end;
$fn$;

-- ---------------------------------------------------------------- The ledger of both

-- Items are named by the id of their share, so that no id of an account, card or loan leaves its owner. Null when the
-- caller is not linked to anyone.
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
      select r.id, r.user_id, 'receivable', 'Lent', r.person_name, r.amount_lent, r.date_lent, false, s.share, false, false from public.receivables r join shares s on s.account_id = r.account_id
      union all
      select r.id, r.user_id, 'repayment', 'Repayment received', v.person_name, r.amount, r.payment_date, true, s.share, false, false
      from public.receivable_repayments r join shares s on s.account_id = r.account_id join public.receivables v on v.id = r.receivable_id
      union all
      -- Says only which shared account the money left or reached.
      select t.id, t.user_id, 'transfer', 'Transfer', case when g.share is null then 'Out of ' || a.name when f.share is null then 'Into ' || b.name else a.name || ' to ' || b.name end,
        t.amount, t.moved_on, false, coalesce(f.share, g.share), false, true
      from public.account_transfers t join public.financial_accounts a on a.id = t.from_account_id join public.financial_accounts b on b.id = t.to_account_id
      left join shares f on f.account_id = t.from_account_id left join shares g on g.account_id = t.to_account_id
      where t.user_id in (v_me, v_partner) and coalesce(f.share, g.share) is not null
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
          from seen where case when seen.on_card then seen.bought_on between v_start and v_end else seen.billing_date between v_start and v_end or seen.due_on between v_start and v_end end
          union all
          select i.id, 'income', i.user_id = v_me, case when i.added_by in (v_me, v_partner) then i.added_by else i.user_id end = v_me, i.source, coalesce(i.notes, ''), public.money_text(coalesce(i.actual_amount, i.expected_amount)),
            public.money_text(case when i.status = 'received' then coalesce(i.actual_amount, 0) else 0 end), coalesce(i.actual_date, i.expected_date), null, i.expected_date, true, false, s.share, i.to_confirm, i.recurring_rule_id is not null, false,
            i.added_by is not distinct from v_me and i.user_id = v_partner and i.recurring_rule_id is null and i.investment_id is null
          from public.income_entries i join shares s on s.account_id = i.account_id
          where i.expected_date between v_start and v_end or i.actual_date between v_start and v_end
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
          'spent', public.money_text(coalesce((select sum(p.amount) from public.expense_payments p join public.expenses e on e.id = p.expense_id where p.account_id = a.id and e.payment_method <> 'credit_card' and p.payment_date between v_start and v_end), 0)
            + coalesce((select sum(m.amount) from moves m where m.share = s.share and m.kind in ('card-pay', 'emi-pay') and m.day between v_start and v_end), 0)),
          'received', public.money_text(coalesce((select sum(i.actual_amount) from public.income_entries i where i.account_id = a.id and i.status = 'received' and i.actual_date between v_start and v_end), 0)
            + coalesce((select sum(m.amount) from moves m where m.share = s.share and m.kind = 'repayment' and m.day between v_start and v_end), 0))) order by a.name, s.share)
        from shares s join public.financial_accounts a on a.id = s.account_id), '[]'::jsonb),
      'cards', coalesce((select jsonb_agg(jsonb_build_object('share', s.share, 'mine', s.user_id = v_me, 'name', c.name, 'bank', c.bank, 'lastFour', c.last_four, 'open', c.enabled, 'billingDay', c.billing_day, 'dueDay', c.due_day,
          'owed', case when s.show_balance then public.money_text(public.family_card_owed(c.id, v_as_of)) end,
          'purchases', coalesce((select jsonb_agg(jsonb_build_object('id', e.id, 'amount', public.money_text(e.amount), 'purchaseDate', coalesce(e.purchase_date, e.billing_date), 'billingDate', e.billing_date, 'dueDate', coalesce(e.due_date, e.billing_date)) order by e.id)
            from public.expenses e where e.card_id = c.id and e.payment_method = 'credit_card'), '[]'::jsonb),
          'payments', coalesce((select jsonb_agg(jsonb_build_object('amount', public.money_text(p.amount), 'on', p.payment_date) order by p.payment_date, p.id) from public.card_statement_payments p join public.card_statements t on t.id = p.statement_id where t.card_id = c.id), '[]'::jsonb),
          'statements', coalesce((select jsonb_agg(jsonb_build_object('id', u.id, 'month', u.month, 'statementDate', u.statement_date, 'dueDate', u.due_date, 'amountDue', public.money_text(u.amount_due)) order by u.month) from public.statement_uploads u where u.card_id = c.id), '[]'::jsonb)
          ) order by c.name, s.share)
        from shares s join public.credit_cards c on c.id = s.card_id), '[]'::jsonb),
      'loans', coalesce((select jsonb_agg(jsonb_build_object('share', s.share, 'mine', s.user_id = v_me, 'name', l.name, 'lastFour', l.last_four) order by l.name, s.share)
        from shares s join public.loans l on l.id = s.loan_id where l.status = 'active'), '[]'::jsonb)
    ));
end;
$fn$;

-- The savings pots of both. family_view also gave out accounts, cards and bills, without the private mark and before both
-- agreed, so nobody can call it directly any more.
create or replace function public.family_goals(p_month date)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $fn$
declare
  v_seen jsonb := public.family_view(p_month);
begin
  if v_seen is null then
    return null;
  end if;
  return coalesce((select jsonb_agg(i.item order by i.place) from jsonb_array_elements(v_seen -> 'items') with ordinality as i (item, place) where i.item ->> 'kind' = 'pot'), '[]'::jsonb);
end;
$fn$;

-- ---------------------------------------------------------------- What one can do to the other's

-- Changes something the caller added to the other person's account or card. It is taken back and added again, so every check
-- of those two applies, and either both happen or neither.
create or replace function public.change_family_entry(p_id uuid, p_type text, p_note text, p_amount numeric, p_on date)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $fn$
declare
  v_partner uuid := public.family_partner(auth.uid());
  v_share uuid;
  v_income boolean := false;
begin
  if auth.uid() is null then
    raise exception 'Not authenticated';
  end if;
  select s.id into v_share from public.expenses e join public.family_shares s on s.user_id = e.user_id and (s.card_id = e.card_id or s.account_id = e.account_id)
  where e.id = p_id and e.user_id = v_partner and e.added_by = auth.uid();
  if v_share is null then
    select s.id, true into v_share, v_income from public.income_entries i join public.family_shares s on s.user_id = i.user_id and s.account_id = i.account_id
    where i.id = p_id and i.user_id = v_partner and i.added_by = auth.uid();
  end if;
  if v_share is null then
    raise exception 'You can no longer change this';
  end if;
  perform public.remove_family_entry(p_id);
  perform public.add_family_entry(v_share, v_income, p_type, p_note, p_amount, p_on);
end;
$fn$;

-- Confirms a repeating entry of the other person: that it was paid, received or put on the card, on its own day, or today when
-- that is still ahead. This is recorded in the ledger of its owner, from the account it was set up with.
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
  where i.id = p_id and i.user_id = v_partner and i.to_confirm and i.recurring_rule_id is not null and exists (select 1 from public.family_members(v_me))
    and exists (select 1 from public.family_shares s where s.user_id = v_partner and s.account_id = i.account_id)
  for update;
  if not found then
    raise exception 'You can no longer change this';
  end if;
  if v_income.status = 'received' then
    raise exception 'This is already confirmed';
  end if;
  update public.income_entries set status = 'received', actual_amount = v_income.expected_amount, actual_date = least(v_income.expected_date, public.family_today()), confirmed_by = v_me
  where id = p_id;
end;
$fn$;

-- Takes back a confirmation that the caller made, as long as nothing about it has changed since.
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
  where i.id = p_id and i.user_id = v_partner and i.confirmed_by = v_me and i.status = 'received' and exists (select 1 from public.family_members(v_me))
    and exists (select 1 from public.family_shares s where s.user_id = v_partner and s.account_id = i.account_id);
  if not found then
    raise exception 'You can no longer change this';
  end if;
end;
$fn$;

-- Notes that the caller paid the other person's bill, or the EMI with this id. It changes neither ledger.
create or replace function public.pay_family_bill(p_id uuid, p_amount numeric, p_on date, p_note text)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $fn$
declare
  v_me uuid := auth.uid();
  v_partner uuid := public.family_partner(auth.uid());
  v_loan uuid;
begin
  if v_me is null then
    raise exception 'Not authenticated';
  end if;
  if p_amount is null or p_amount < 0.01 or p_amount >= 1000000000000 then
    raise exception 'Payment must be positive';
  end if;
  if p_on is null or p_on > public.family_today() then
    raise exception 'Choose a date up to today';
  end if;
  select n.loan_id into v_loan from public.loan_installments n
  where n.id = p_id and n.user_id = v_partner and exists (select 1 from public.family_members(v_me)) and exists (select 1 from public.family_shares s where s.loan_id = n.loan_id and s.user_id = v_partner);
  if v_loan is null and not exists (select 1 from public.family_expenses(v_me) x join public.expenses e on e.id = x.expense_id
    where x.expense_id = p_id and x.owner_id = v_partner and not x.masked and e.payment_method <> 'credit_card') then
    raise exception 'This bill is no longer shared';
  end if;
  insert into public.family_payments (user_id, owner_id, loan_id, expense_id, amount, paid_on, notes)
  values (v_me, v_partner, v_loan, case when v_loan is null then p_id end, round(p_amount, 2), p_on, nullif(left(trim(coalesce(p_note, '')), 200), ''));
end;
$fn$;

-- Either of the two can take back such a note.
create or replace function public.remove_family_payment(p_id uuid)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $fn$
declare
  v_partner uuid := public.family_partner(auth.uid());
begin
  if auth.uid() is null then
    raise exception 'Not authenticated';
  end if;
  delete from public.family_payments f
  where f.id = p_id and f.pot_id is null and (f.user_id, f.owner_id) in ((auth.uid(), v_partner), (v_partner, auth.uid()));
  if not found then
    raise exception 'You can no longer remove this';
  end if;
end;
$fn$;

revoke all on function public.family_view(date), public.family_members(uuid), public.family_expenses(uuid), public.family_investment_names() from public, anon, authenticated;
revoke all on function public.agree_family_ledger(), public.family_ledger(date), public.family_goals(date), public.change_family_entry(uuid, text, text, numeric, date), public.confirm_family_entry(uuid), public.undo_family_confirm(uuid), public.pay_family_bill(uuid, numeric, date, text), public.remove_family_payment(uuid) from public, anon;
grant execute on function public.agree_family_ledger(), public.family_ledger(date), public.family_goals(date), public.change_family_entry(uuid, text, text, numeric, date), public.confirm_family_entry(uuid), public.undo_family_confirm(uuid), public.pay_family_bill(uuid, numeric, date, text), public.remove_family_payment(uuid) to authenticated;

notify pgrst, 'reload schema';

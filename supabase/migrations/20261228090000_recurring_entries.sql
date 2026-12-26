-- Recurring entries: each rule adds its entries by itself, and they wait for the person to confirm them.
-- Paste this into the Supabase SQL editor after 20261227090000_investments.sql. Running it twice is harmless.

do $$
begin
  if to_regclass('public.investments') is null then
    raise exception 'Run 20261227090000_investments.sql before this file';
  end if;
end $$;

alter table public.recurring_rules
  -- The day asked for, such as 31. Shorter months use their last day.
  add column if not exists day_of_month integer check (day_of_month between 1 and 31),
  -- Entries up to this day have been added. A deleted entry is not added again.
  add column if not exists added_through date,
  add column if not exists investment_id uuid;
-- True on an entry a rule added, until the person confirms it. A payment or a receipt also settles it.
alter table public.expenses
  add column if not exists to_confirm boolean not null default false,
  -- The day the rule added this entry for. It stays the same when the entry's own dates are edited.
  add column if not exists recurring_on date;
alter table public.income_entries
  add column if not exists to_confirm boolean not null default false,
  add column if not exists recurring_on date;

-- Entries that rules added before this file. updated_at is left alone, because the ledger sorts by it.
alter table public.expenses disable trigger expenses_touch;
update public.expenses e
set recurring_on = coalesce(e.due_date, e.billing_date),
    to_confirm = coalesce(e.due_date, e.billing_date) >= current_date
      and not exists (select 1 from public.expense_payments p where p.expense_id = e.id)
where e.recurring_rule_id is not null and e.recurring_on is null;
alter table public.expenses enable trigger expenses_touch;
alter table public.income_entries disable trigger income_touch;
update public.income_entries
set recurring_on = expected_date, to_confirm = expected_date >= current_date and status <> 'received'
where recurring_rule_id is not null and recurring_on is null;
alter table public.income_entries enable trigger income_touch;

update public.recurring_rules r
set day_of_month = extract(day from r.start_date)::integer,
    added_through = greatest(
      (select max(e.recurring_on) from public.expenses e where e.recurring_rule_id = r.id),
      (select max(i.recurring_on) from public.income_entries i where i.recurring_rule_id = r.id)
    )
where r.day_of_month is null;

-- One entry for each rule and day. The earlier version compared due dates, which two card purchases can share.
alter table public.expenses drop constraint if exists expenses_recurring_rule_id_due_date_key;
alter table public.income_entries drop constraint if exists income_entries_recurring_rule_id_expected_date_key;
create unique index if not exists expenses_rule_day_idx on public.expenses (recurring_rule_id, recurring_on);
create unique index if not exists income_rule_day_idx on public.income_entries (recurring_rule_id, recurring_on);

-- Removing a rule keeps the entries it added.
alter table public.expenses drop constraint if exists expenses_rule_user_fk;
alter table public.expenses add constraint expenses_rule_user_fk
  foreign key (recurring_rule_id, user_id) references public.recurring_rules (id, user_id) on delete set null (recurring_rule_id);
alter table public.income_entries drop constraint if exists income_rule_user_fk;
alter table public.income_entries add constraint income_rule_user_fk
  foreign key (recurring_rule_id, user_id) references public.recurring_rules (id, user_id) on delete set null (recurring_rule_id);
alter table public.recurring_rules drop constraint if exists recurring_investment_user_fk;
alter table public.recurring_rules add constraint recurring_investment_user_fk
  foreign key (investment_id, user_id) references public.investments (id, user_id) on delete set null (investment_id);

-- The earlier versions added a deleted entry again, and gave card purchases no bill date.
drop function if exists public.materialize_recurring(date);
drop function if exists public.rewind_recurring(uuid);

-- The bill a card purchase falls on. Mirrors cardCycle in src/domain/cardPurchase.ts.
create or replace function public.card_bill_dates(p_on date, p_billing_day integer, p_due_day integer, out bill_date date, out due_date date)
language plpgsql
immutable
set search_path = public
as $fn$
declare
  v_billing integer := coalesce(p_billing_day, 1);
  v_due integer := coalesce(p_due_day, 1);
  v_month date := date_trunc('month', p_on)::date;
begin
  if extract(day from p_on) > v_billing then
    v_month := (v_month + interval '1 month')::date;
  end if;
  bill_date := public.month_day(v_month, v_billing);
  if v_due <= v_billing then
    v_month := (v_month + interval '1 month')::date;
  end if;
  due_date := public.month_day(v_month, v_due);
end;
$fn$;

-- Adds one entry for a rule. An entry the person already typed in for the same thing that month becomes the rule's own.
create or replace function public.add_recurring_entry(p_rule public.recurring_rules, p_on date)
returns void
language plpgsql
security invoker
set search_path = public
as $fn$
declare
  v_from date := case when p_rule.cadence = 'monthly' then date_trunc('month', p_on)::date else p_on end;
  v_to date := case when p_rule.cadence = 'monthly' then (date_trunc('month', p_on) + interval '1 month - 1 day')::date else p_on end;
  v_bill date := p_on;
  v_due date := p_on;
  v_match uuid;
begin
  if p_rule.kind = 'expense' then
    if exists (select 1 from public.expenses e where e.recurring_rule_id = p_rule.id and e.recurring_on between v_from and v_to) then
      return;
    end if;
    select e.id into v_match
    from public.expenses e
    where e.user_id = auth.uid() and e.recurring_rule_id is null
      -- A card purchase typed in by hand is named after its type, so its note says what it is.
      and (lower(trim(e.name)) = lower(trim(p_rule.name)) or (e.payment_method = 'credit_card' and trim(coalesce(e.notes, '')) <> '')) and e.amount = p_rule.amount
      and lower(trim(coalesce(e.notes, ''))) = lower(trim(coalesce(p_rule.notes, '')))
      and e.card_id is not distinct from p_rule.card_id
      and e.investment_id is not distinct from p_rule.investment_id
      and case when e.payment_method = 'credit_card' then coalesce(e.purchase_date, e.billing_date) else coalesce(e.due_date, e.billing_date) end between v_from and v_to
    order by e.created_at
    limit 1;
    if v_match is not null then
      update public.expenses set recurring_rule_id = p_rule.id, recurring_on = p_on where id = v_match;
      return;
    end if;
    if p_rule.payment_method = 'credit_card' then
      select d.bill_date, d.due_date into v_bill, v_due
      from public.credit_cards c
      cross join lateral public.card_bill_dates(p_on, c.billing_day, c.due_day) d
      where c.id = p_rule.card_id;
    end if;
    insert into public.expenses (
      category_id, account_id, card_id, recurring_rule_id, recurring_on, to_confirm, name, amount, payment_method,
      purchase_date, billing_date, due_date, notes, person_name, investment_id
    ) values (
      p_rule.category_id, p_rule.account_id, p_rule.card_id, p_rule.id, p_on, true, p_rule.name, p_rule.amount, coalesce(p_rule.payment_method, 'bank'),
      case when p_rule.payment_method = 'credit_card' then p_on end, v_bill, v_due, p_rule.notes, p_rule.person_name, p_rule.investment_id
    );
  else
    if exists (select 1 from public.income_entries i where i.recurring_rule_id = p_rule.id and i.recurring_on between v_from and v_to) then
      return;
    end if;
    select i.id into v_match
    from public.income_entries i
    where i.user_id = auth.uid() and i.recurring_rule_id is null
      and lower(trim(i.source)) = lower(trim(p_rule.name)) and i.expected_amount = p_rule.amount
      and lower(trim(coalesce(i.notes, ''))) = lower(trim(coalesce(p_rule.notes, '')))
      and i.investment_id is not distinct from p_rule.investment_id
      and i.expected_date between v_from and v_to
    order by i.created_at
    limit 1;
    if v_match is not null then
      update public.income_entries set recurring_rule_id = p_rule.id, recurring_on = p_on where id = v_match;
      return;
    end if;
    insert into public.income_entries (
      category_id, account_id, recurring_rule_id, recurring_on, to_confirm, source, expected_amount, expected_date, notes, status, investment_id
    ) values (
      p_rule.category_id, p_rule.account_id, p_rule.id, p_on, true, p_rule.name, p_rule.amount, p_on, p_rule.notes, 'expected', p_rule.investment_id
    );
  end if;
end;
$fn$;

-- Adds whatever is missing through the end of next month, so that next month's projected closing is right too.
create or replace function public.add_recurring_entries(p_today date)
returns void
language plpgsql
security invoker
set search_path = public
as $fn$
declare
  v_rule public.recurring_rules%rowtype;
  v_through date := (date_trunc('month', p_today) + interval '2 months - 1 day')::date;
  v_last date;
  v_after date;
  v_day date;
  v_step integer;
begin
  for v_rule in
    select * from public.recurring_rules where user_id = auth.uid() and enabled order by id for update
  loop
    v_last := least(v_through, coalesce(v_rule.end_date, v_through));
    v_after := coalesce(v_rule.added_through, v_rule.start_date - 1);
    v_step := 0;
    loop
      v_day := case v_rule.cadence
        when 'weekly' then v_rule.start_date + 7 * v_step
        when 'monthly' then public.month_day((date_trunc('month', v_rule.start_date) + make_interval(months => v_step))::date,
          coalesce(v_rule.day_of_month, extract(day from v_rule.start_date)::integer))
        else (v_rule.start_date + make_interval(years => v_step))::date
      end;
      exit when v_day > v_last;
      if v_day > v_after then
        perform public.add_recurring_entry(v_rule, v_day);
      end if;
      v_step := v_step + 1;
    end loop;
    if v_last > v_after then
      update public.recurring_rules set added_through = v_last where id = v_rule.id;
    end if;
  end loop;
end;
$fn$;

-- Makes a saved entry the first of a monthly rule. Months before the current one are not filled in.
create or replace function public.repeat_entry(p_kind text, p_id uuid, p_end date, p_today date)
returns void
language plpgsql
security invoker
set search_path = public
as $fn$
declare
  v_expense public.expenses%rowtype;
  v_income public.income_entries%rowtype;
  v_rule uuid;
  v_on date;
  v_through date;
begin
  if p_kind = 'expense' then
    select * into v_expense from public.expenses where id = p_id and user_id = auth.uid() for update;
    if not found then
      raise exception 'Expense not found';
    end if;
    if v_expense.recurring_rule_id is not null then
      return;
    end if;
    v_on := case when v_expense.payment_method = 'credit_card' then coalesce(v_expense.purchase_date, v_expense.billing_date) else coalesce(v_expense.due_date, v_expense.billing_date) end;
  else
    select * into v_income from public.income_entries where id = p_id and user_id = auth.uid() for update;
    if not found then
      raise exception 'Income not found';
    end if;
    if v_income.recurring_rule_id is not null then
      return;
    end if;
    v_on := v_income.expected_date;
  end if;
  v_through := greatest(v_on, date_trunc('month', p_today)::date - 1);
  if p_kind = 'expense' then
    insert into public.recurring_rules (kind, cadence, start_date, end_date, day_of_month, added_through, name, category_id, account_id, card_id, payment_method, amount, notes, person_name, investment_id)
    values ('expense', 'monthly', v_on, p_end, extract(day from v_on)::integer, v_through, v_expense.name, v_expense.category_id, v_expense.account_id, v_expense.card_id,
      v_expense.payment_method, v_expense.amount, v_expense.notes, v_expense.person_name, v_expense.investment_id)
    returning id into v_rule;
    update public.expenses set recurring_rule_id = v_rule, recurring_on = v_on where id = p_id;
  else
    insert into public.recurring_rules (kind, cadence, start_date, end_date, day_of_month, added_through, name, category_id, account_id, amount, notes, investment_id)
    values ('income', 'monthly', v_on, p_end, extract(day from v_on)::integer, v_through, v_income.source, v_income.category_id, v_income.account_id,
      v_income.expected_amount, v_income.notes, v_income.investment_id)
    returning id into v_rule;
    update public.income_entries set recurring_rule_id = v_rule, recurring_on = v_on where id = p_id;
  end if;
  perform public.add_recurring_entries(p_today);
end;
$fn$;

-- Takes back a rule's entries from today on that nobody has confirmed. Gives back the first day removed.
create or replace function public.clear_unconfirmed(p_rule_id uuid, p_today date)
returns date
language plpgsql
security invoker
set search_path = public
as $fn$
declare
  v_first date;
begin
  with gone as (
    delete from public.expenses e
    where e.recurring_rule_id = p_rule_id and e.to_confirm and e.recurring_on >= p_today
      and not exists (select 1 from public.expense_payments p where p.expense_id = e.id)
    returning e.recurring_on
  ), gone_income as (
    delete from public.income_entries i
    where i.recurring_rule_id = p_rule_id and i.to_confirm and i.recurring_on >= p_today and i.status <> 'received'
    returning i.recurring_on
  )
  select min(d.recurring_on) into v_first from (select * from gone union all select * from gone_income) d;
  return v_first;
end;
$fn$;

-- Changes a rule and the entries from today on that still wait for confirmation. A month skipped or confirmed stays that way.
create or replace function public.change_recurring(
  p_rule_id uuid, p_amount numeric, p_day integer, p_notes text, p_account_id uuid, p_card_id uuid, p_end date, p_enabled boolean, p_today date
) returns void
language plpgsql
security invoker
set search_path = public
as $fn$
declare
  v_rule public.recurring_rules%rowtype;
  v_first date;
  v_through date;
begin
  select * into v_rule from public.recurring_rules where id = p_rule_id and user_id = auth.uid() for update;
  if not found then
    raise exception 'Recurring rule not found';
  end if;
  v_first := public.clear_unconfirmed(p_rule_id, p_today);
  v_through := v_rule.added_through;
  if v_first is not null then
    v_through := least(v_through, case when v_rule.cadence = 'monthly' then date_trunc('month', v_first)::date - 1 else v_first - 1 end);
  end if;
  -- Months that passed while it was paused are not filled in.
  if p_enabled and not v_rule.enabled then
    v_through := greatest(v_through, p_today - 1);
  end if;
  update public.recurring_rules
  set amount = p_amount, day_of_month = p_day, notes = nullif(trim(p_notes), ''), account_id = case when p_card_id is null then p_account_id end, card_id = p_card_id,
      payment_method = case when p_card_id is not null then 'credit_card' when payment_method = 'credit_card' then 'bank' else payment_method end,
      end_date = p_end, enabled = p_enabled, added_through = v_through
  where id = p_rule_id;
  perform public.add_recurring_entries(p_today);
end;
$fn$;

create or replace function public.remove_recurring(p_rule_id uuid, p_today date)
returns void
language plpgsql
security invoker
set search_path = public
as $fn$
begin
  perform public.clear_unconfirmed(p_rule_id, p_today);
  delete from public.recurring_rules where id = p_rule_id and user_id = auth.uid();
end;
$fn$;

-- Sets the last day a loan can have an EMI. Unpaid EMIs after it go, and missing months up to it are added.
create or replace function public.set_loan_end(p_loan_id uuid, p_end date, p_today date)
returns void
language plpgsql
security invoker
set search_path = public
as $fn$
declare
  v_loan public.loans%rowtype;
  v_last date;
  v_number integer;
  v_day date;
begin
  select * into v_loan from public.loans where id = p_loan_id and user_id = auth.uid() and status = 'active' for update;
  if not found then
    raise exception 'Active loan not found';
  end if;
  if p_end is null or p_end < v_loan.emi_start_date or p_end > (v_loan.emi_start_date + interval '50 years')::date then
    raise exception 'The loan end date is out of range';
  end if;
  delete from public.loan_installments i
  where i.loan_id = p_loan_id and i.due_date > p_end
    and not exists (select 1 from public.loan_installment_payments p where p.installment_id = i.id);
  select max(due_date), coalesce(max(installment_number), 0) into v_last, v_number from public.loan_installments where loan_id = p_loan_id;
  v_day := public.month_day(coalesce((date_trunc('month', v_last) + interval '1 month')::date, v_loan.emi_start_date), v_loan.emi_due_day);
  while v_day <= p_end loop
    v_number := v_number + 1;
    insert into public.loan_installments (loan_id, installment_number, due_date, emi_amount, status)
    values (p_loan_id, v_number, v_day, v_loan.emi_amount, 'upcoming');
    v_day := public.month_day((date_trunc('month', v_day) + interval '1 month')::date, v_loan.emi_due_day);
  end loop;
  select max(due_date) into v_last from public.loan_installments where loan_id = p_loan_id;
  -- The old last EMI held whatever was left of the loan. With another end date it is an ordinary EMI.
  update public.loan_installments i
  set emi_amount = v_loan.emi_amount, opening_principal = null, principal_component = null, interest_component = null, closing_principal = null
  where i.loan_id = p_loan_id and i.due_date >= p_today and i.status = 'upcoming' and i.amount_paid = 0
    and (i.emi_amount > v_loan.emi_amount or (i.emi_amount < v_loan.emi_amount and i.due_date < v_last));
  update public.loans
  set end_date = p_end, tenure_months = greatest((select count(*) from public.loan_installments where loan_id = p_loan_id), 1)
  where id = p_loan_id;
end;
$fn$;

-- Deleting an EMI payment makes the EMI unpaid again. Until now only adding one updated it.
create or replace function public.sync_installment_unpaid()
returns trigger
language plpgsql
security invoker
set search_path = public
as $fn$
declare
  v_paid numeric(14,2);
  v_date date;
begin
  if old.installment_id is null then
    return null;
  end if;
  select coalesce(sum(amount), 0), max(payment_date) into v_paid, v_date
  from public.loan_installment_payments where installment_id = old.installment_id;
  update public.loan_installments
  set amount_paid = v_paid,
      payment_date = v_date,
      status = case when status = 'foreclosed' then 'foreclosed' when v_paid >= emi_amount then 'paid' when v_paid > 0 then 'partial' else 'upcoming' end
  where id = old.installment_id;
  update public.loans l set status = 'active'
  where l.id = old.loan_id and l.status = 'completed'
    and exists (select 1 from public.loan_installments i where i.loan_id = l.id and i.status not in ('paid', 'foreclosed'));
  return null;
end;
$fn$;
drop trigger if exists loan_payments_unsync on public.loan_installment_payments;
create trigger loan_payments_unsync after delete on public.loan_installment_payments
for each row execute function public.sync_installment_unpaid();

revoke all on function public.card_bill_dates(date, integer, integer), public.add_recurring_entry(public.recurring_rules, date), public.add_recurring_entries(date),
  public.repeat_entry(text, uuid, date, date), public.clear_unconfirmed(uuid, date),
  public.change_recurring(uuid, numeric, integer, text, uuid, uuid, date, boolean, date), public.remove_recurring(uuid, date), public.set_loan_end(uuid, date, date) from public, anon;
grant execute on function public.card_bill_dates(date, integer, integer), public.add_recurring_entry(public.recurring_rules, date), public.add_recurring_entries(date),
  public.repeat_entry(text, uuid, date, date), public.clear_unconfirmed(uuid, date),
  public.change_recurring(uuid, numeric, integer, text, uuid, uuid, date, boolean, date), public.remove_recurring(uuid, date), public.set_loan_end(uuid, date, date) to authenticated;

notify pgrst, 'reload schema';

-- Figures read from uploaded card, account and loan statements. The statement files themselves are never stored.

do $$
begin
  if to_regprocedure('public.delete_unpaid_card_statement()') is null then
    raise exception 'Run 20261226090000_ignore_leftover_card_bills.sql before this file';
  end if;
end $$;

-- One row for each card or account in each month. A second upload for the same month replaces the first.
create table if not exists public.statement_uploads (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade,
  card_id uuid,
  account_id uuid,
  month date not null check (month = date_trunc('month', month)::date),
  statement_date date,
  due_date date,
  amount_due numeric(14,2) check (amount_due >= 0),
  outstanding numeric(14,2) check (outstanding >= 0),
  spent numeric(14,2) check (spent >= 0),
  received numeric(14,2) check (received >= 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (user_id, card_id, month),
  unique (user_id, account_id, month),
  constraint statement_uploads_card_fk foreign key (card_id, user_id) references public.credit_cards (id, user_id) on delete cascade,
  constraint statement_uploads_account_fk foreign key (account_id, user_id) references public.financial_accounts (id, user_id) on delete cascade,
  constraint statement_uploads_figures check (
    (card_id is not null and account_id is null and amount_due is not null and due_date is not null and statement_date is not null
      and date_trunc('month', due_date)::date = month and spent is null and received is null)
    or (account_id is not null and card_id is null and spent is not null and received is not null and amount_due is null and due_date is null)
  )
);

drop trigger if exists statement_uploads_user on public.statement_uploads;
create trigger statement_uploads_user before insert on public.statement_uploads
for each row execute function public.set_user_id();
drop trigger if exists statement_uploads_touch on public.statement_uploads;
create trigger statement_uploads_touch before update on public.statement_uploads
for each row execute function public.touch_updated_at();

alter table public.statement_uploads enable row level security;
alter table public.statement_uploads force row level security;
drop policy if exists statement_uploads_own on public.statement_uploads;
create policy statement_uploads_own on public.statement_uploads for all to authenticated
using (user_id = auth.uid()) with check (user_id = auth.uid());
revoke all on public.statement_uploads from public, anon;
grant select, insert, update, delete on public.statement_uploads to authenticated;

alter table public.loans
  add column if not exists statement_outstanding numeric(14,2) check (statement_outstanding >= 0),
  add column if not exists statement_on date,
  add column if not exists statement_due date;

-- The part of each uploaded card bill that no saved purchase explains.
-- Mirrors withCardStatements in src/domain/statements.ts.
create or replace function public.card_statement_remainders()
returns table (upload_id uuid, card_id uuid, billed_on date, due_on date, missing numeric)
language sql
stable
security invoker
set search_path = public
as $fn$
  select * from (
    select u.id, u.card_id, u.statement_date, u.due_date, u.amount_due - coalesce((
      select sum(e.amount) from public.expenses e
      where e.user_id = u.user_id and e.card_id = u.card_id and e.payment_method = 'credit_card'
        and date_trunc('month', coalesce(e.due_date, e.billing_date))::date = u.month
    ), 0) as missing
    from public.statement_uploads u
    where u.user_id = auth.uid() and u.card_id is not null
  ) r where r.missing > 0;
$fn$;

-- What each account statement shows beyond the payments and receipts saved for that account and month.
-- Mirrors statementMovements in src/domain/statements.ts.
create or replace function public.account_statement_gaps()
returns table (account_id uuid, month_end date, spent_missing numeric, received_missing numeric)
language sql
stable
security invoker
set search_path = public
as $fn$
  select u.account_id, m.last_day,
    greatest(u.spent - (
      select coalesce(sum(x.amount), 0) from (
        select p.amount, p.payment_date as day from public.expense_payments p
          join public.expenses e on e.id = p.expense_id
          where p.account_id = u.account_id and e.payment_method <> 'credit_card'
        union all select p.amount, p.payment_date from public.card_statement_payments p where p.account_id = u.account_id
        union all select p.amount, p.payment_date from public.loan_installment_payments p where p.account_id = u.account_id
        union all select r.amount_lent, r.date_lent from public.receivables r where r.account_id = u.account_id
      ) x where x.day between greatest(u.month, a.opening_on) and m.last_day
    ), 0),
    greatest(u.received - (
      select coalesce(sum(x.amount), 0) from (
        select i.actual_amount as amount, i.actual_date as day from public.income_entries i
          where i.account_id = u.account_id and i.status = 'received'
        union all select r.amount, r.payment_date from public.receivable_repayments r where r.account_id = u.account_id
      ) x where x.day between greatest(u.month, a.opening_on) and m.last_day
    ), 0)
  from public.statement_uploads u
  join public.financial_accounts a on a.id = u.account_id
  cross join lateral (select (u.month + interval '1 month - 1 day')::date as last_day) m
  where u.user_id = auth.uid();
$fn$;

-- Same as the earlier definition, except the unexplained part of an uploaded bill is owed too.
create or replace function public.card_purchase_balances(p_as_of date)
returns table (expense_id uuid, card_id uuid, due_date date, balance numeric)
language plpgsql
stable
security invoker
set search_path = public
as $fn$
#variable_conflict use_column
declare
  v_ids uuid[];
  v_cards uuid[];
  v_bills date[];
  v_dues date[];
  v_owed numeric[];
  v_payment record;
  v_left numeric;
  v_used numeric;
begin
  with purchases as (
    select e.id, e.card_id, e.billing_date as billed_on, coalesce(e.due_date, e.billing_date) as due_on, e.amount::numeric as owed
    from public.expenses e
    where e.user_id = auth.uid() and e.payment_method = 'credit_card'
    union all
    select r.upload_id, r.card_id, r.billed_on, r.due_on, r.missing
    from public.card_statement_remainders() r
  )
  select array_agg(p.id order by p.due_on, p.billed_on, p.id),
    array_agg(p.card_id order by p.due_on, p.billed_on, p.id),
    array_agg(p.billed_on order by p.due_on, p.billed_on, p.id),
    array_agg(p.due_on order by p.due_on, p.billed_on, p.id),
    array_agg(p.owed order by p.due_on, p.billed_on, p.id)
  into v_ids, v_cards, v_bills, v_dues, v_owed
  from purchases p;
  if v_ids is null then
    return;
  end if;

  for v_payment in
    select s.card_id as paid_card, p.amount as paid_amount, p.payment_date as paid_on
    from public.card_statement_payments p
    join public.card_statements s on s.id = p.statement_id
    where p.user_id = auth.uid() and p.payment_date <= p_as_of
    order by p.payment_date, p.id
  loop
    v_left := v_payment.paid_amount;
    for i in 1 .. array_length(v_ids, 1) loop
      exit when v_left <= 0;
      continue when v_cards[i] <> v_payment.paid_card or v_bills[i] > v_payment.paid_on;
      v_used := least(v_owed[i], v_left);
      v_owed[i] := v_owed[i] - v_used;
      v_left := v_left - v_used;
    end loop;
  end loop;

  return query select * from unnest(v_ids, v_cards, v_dues, v_owed);
end;
$fn$;

-- Same as the earlier definition, except for what account statements show beyond the entries.
create or replace function public.cash_position_base(p_as_of date)
returns numeric
language plpgsql
stable
security invoker
set search_path = public
as $fn$
declare
  total numeric(14,2) := 0;
  acct record;
begin
  if auth.uid() is null then
    return 0;
  end if;
  for acct in
    select id, opening_balance, opening_on
    from public.financial_accounts
    where user_id = auth.uid() and enabled = true
  loop
    if p_as_of < acct.opening_on - 1 then
      continue;
    end if;
    total := total + acct.opening_balance;
    if p_as_of >= acct.opening_on then
      total := total
        + coalesce((
          select sum(i.actual_amount) from public.income_entries i
          where i.user_id = auth.uid() and i.account_id = acct.id and i.status = 'received'
            and i.actual_date >= acct.opening_on and i.actual_date <= p_as_of
        ), 0)
        - coalesce((
          select sum(p.amount) from public.expense_payments p
          join public.expenses e on e.id = p.expense_id
          where p.user_id = auth.uid() and p.account_id = acct.id
            and e.payment_method <> 'credit_card'
            and p.payment_date >= acct.opening_on and p.payment_date <= p_as_of
        ), 0)
        - coalesce((
          select sum(p.amount) from public.card_statement_payments p
          where p.user_id = auth.uid() and p.account_id = acct.id
            and p.payment_date >= acct.opening_on and p.payment_date <= p_as_of
        ), 0)
        - coalesce((
          select sum(p.amount) from public.loan_installment_payments p
          where p.user_id = auth.uid() and p.account_id = acct.id
            and p.payment_date >= acct.opening_on and p.payment_date <= p_as_of
        ), 0)
        - coalesce((
          select sum(r.amount_lent) from public.receivables r
          where r.user_id = auth.uid() and r.account_id = acct.id
            and r.date_lent >= acct.opening_on and r.date_lent <= p_as_of
        ), 0)
        + coalesce((
          select sum(r.amount) from public.receivable_repayments r
          where r.user_id = auth.uid() and r.account_id = acct.id
            and r.payment_date >= acct.opening_on and r.payment_date <= p_as_of
        ), 0);
    end if;
  end loop;
  -- What a statement shows beyond the entries counts from the last day of its month.
  total := total + coalesce((
    select sum(g.received_missing - g.spent_missing)
    from public.account_statement_gaps() g
    join public.financial_accounts a on a.id = g.account_id
    where a.enabled and g.month_end >= a.opening_on and g.month_end <= p_as_of
  ), 0);
  return round(total, 2);
end;
$fn$;

-- Same as the earlier definition, except for what account statements show beyond the entries.
create or replace function public.adjust_projection_for_opening(p_report jsonb, p_start date, p_end date)
returns jsonb
language plpgsql
stable
security invoker
set search_path = public
as $fn$
declare
  v_projection jsonb := p_report->'projection';
  v_cash_expenses numeric(14,2);
  v_emis numeric(14,2);
  v_card_dues numeric(14,2);
  v_card_unpaid numeric(14,2);
  v_opening numeric(14,2);
  v_income numeric(14,2);
  v_late_expenses numeric(14,2);
  v_late_emis numeric(14,2);
  v_late_card numeric(14,2);
  v_lending numeric(14,2);
  v_repayments numeric(14,2);
  v_closing numeric(14,2);
  v_spent_missing numeric(14,2);
  v_received_missing numeric(14,2);
  v_pending_out numeric(14,2);
  v_pending_in numeric(14,2);
begin
  select coalesce(sum(greatest(e.amount - paid.amount, 0)), 0)
  into v_cash_expenses
  from public.expenses e
  cross join lateral (
    select coalesce(sum(p.amount), 0) as amount from public.expense_payments p
    where p.expense_id = e.id and p.payment_date < p_start
  ) paid
  where e.user_id = auth.uid() and e.payment_method <> 'credit_card'
    and coalesce(e.due_date, e.billing_date) between p_start and p_end;

  select coalesce(sum(greatest(i.emi_amount - paid.amount, 0)), 0)
  into v_emis
  from public.loan_installments i
  join public.loans l on l.id = i.loan_id
  cross join lateral (
    select coalesce(sum(p.amount), 0) as amount from public.loan_installment_payments p
    where p.installment_id = i.id and p.payment_date < p_start
  ) paid
  where i.user_id = auth.uid() and i.due_date between p_start and p_end
    and i.status <> 'foreclosed' and (l.foreclosure_date is null or l.foreclosure_date > i.due_date);

  -- Payments made in the window for bills due in it. Payments for bills due outside it are already in lateCard.
  select coalesce(sum(p.amount), 0)
  into v_card_dues
  from public.card_statement_payments p
  join public.card_statements s on s.id = p.statement_id
  where p.user_id = auth.uid() and p.payment_date between p_start and p_end
    and s.due_date between p_start and p_end;

  -- Card purchases due in the window that are still unpaid at its end.
  select coalesce(sum(b.balance), 0)
  into v_card_unpaid
  from public.card_purchase_balances(p_end) b
  where b.due_date between p_start and p_end;
  v_card_dues := v_card_dues + v_card_unpaid;

  select opening_balance into v_opening
  from public.month_opening_balances
  where user_id = auth.uid() and month_start = p_start;
  if not found then v_opening := (v_projection->>'opening')::numeric; end if;

  v_income := (v_projection->>'income')::numeric;
  v_late_expenses := (v_projection->>'lateExpenses')::numeric;
  v_late_emis := (v_projection->>'lateEmis')::numeric;
  v_late_card := (v_projection->>'lateCard')::numeric;
  v_lending := (v_projection->>'lending')::numeric;
  v_repayments := (v_projection->>'repayments')::numeric;

  -- Account statements add only what neither a saved entry nor a pending one explains, so nothing is counted twice.
  select coalesce(sum(g.spent_missing), 0), coalesce(sum(g.received_missing), 0)
  into v_spent_missing, v_received_missing
  from public.account_statement_gaps() g
  join public.financial_accounts a on a.id = g.account_id
  where a.enabled and g.month_end between greatest(p_start, a.opening_on) and p_end;
  if v_spent_missing > 0 or v_received_missing > 0 then
    select v_card_unpaid + coalesce((
      select sum(greatest(e.amount - coalesce((
        select sum(p.amount) from public.expense_payments p where p.expense_id = e.id and p.payment_date <= p_end
      ), 0), 0))
      from public.expenses e
      where e.user_id = auth.uid() and e.payment_method <> 'credit_card' and coalesce(e.due_date, e.billing_date) between p_start and p_end
    ), 0) + coalesce((
      select sum(greatest(i.emi_amount - coalesce((
        select sum(p.amount) from public.loan_installment_payments p where p.installment_id = i.id and p.payment_date <= p_end
      ), 0), 0))
      from public.loan_installments i
      join public.loans l on l.id = i.loan_id
      where i.user_id = auth.uid() and i.due_date between p_start and p_end
        and i.status <> 'foreclosed' and (l.foreclosure_date is null or l.foreclosure_date > i.due_date)
    ), 0) into v_pending_out;
    select coalesce((
      select sum(i.expected_amount) from public.income_entries i
      where i.user_id = auth.uid() and i.expected_date between p_start and p_end
        and not (i.status = 'received' and i.actual_date is not null and i.actual_date <= p_end)
    ), 0) + coalesce((
      select sum(greatest(r.amount_lent - coalesce((
        select sum(p.amount) from public.receivable_repayments p where p.receivable_id = r.id and p.payment_date <= p_end
      ), 0), 0))
      from public.receivables r
      where r.user_id = auth.uid() and r.expected_repayment_date between p_start and p_end
    ), 0) into v_pending_in;
    v_spent_missing := greatest(v_spent_missing - v_pending_out, 0);
    v_received_missing := greatest(v_received_missing - v_pending_in, 0);
    v_cash_expenses := v_cash_expenses + v_spent_missing;
    v_income := v_income + v_received_missing;
    p_report := p_report
      || jsonb_build_object('expensesPaid', public.money_text((p_report->>'expensesPaid')::numeric + v_spent_missing))
      || jsonb_build_object('incomeReceived', public.money_text((p_report->>'incomeReceived')::numeric + v_received_missing))
      || jsonb_build_object('expectedIncome', public.money_text((p_report->>'expectedIncome')::numeric + v_received_missing));
  end if;

  v_closing := round(
    v_opening + v_income - v_cash_expenses - v_late_expenses - v_emis - v_late_emis
    - v_card_dues - v_late_card - v_lending + v_repayments, 2
  );

  v_projection := jsonb_set(v_projection, '{opening}', to_jsonb(public.money_text(v_opening)));
  v_projection := jsonb_set(v_projection, '{income}', to_jsonb(public.money_text(v_income)));
  v_projection := jsonb_set(v_projection, '{cashExpenses}', to_jsonb(public.money_text(v_cash_expenses)));
  v_projection := jsonb_set(v_projection, '{emis}', to_jsonb(public.money_text(v_emis)));
  v_projection := jsonb_set(v_projection, '{cardDues}', to_jsonb(public.money_text(v_card_dues)));
  v_projection := jsonb_set(v_projection, '{closing}', to_jsonb(public.money_text(v_closing)));
  p_report := jsonb_set(p_report, '{openingBalance}', to_jsonb(public.money_text(v_opening)));
  return jsonb_set(p_report, '{projection}', v_projection);
end;
$fn$;

-- Same as the earlier definition, except it follows the outstanding amount on the latest loan statement.
create or replace function public.loan_outstanding(p_loan_id uuid, p_as_of date)
returns numeric
language plpgsql
stable
security invoker
set search_path = public
as $fn$
declare
  v_original numeric(14,2);
  v_start date;
  v_fore date;
  v_applied numeric(14,2);
  v_stated numeric(14,2);
  v_stated_on date;
begin
  select original_amount, start_date, foreclosure_date, statement_outstanding, statement_on
    into v_original, v_start, v_fore, v_stated, v_stated_on
  from public.loans
  where id = p_loan_id and user_id = auth.uid();
  if not found or p_as_of < v_start then
    return 0;
  end if;
  if v_fore is not null and v_fore <= p_as_of then
    return 0;
  end if;
  -- From the statement's date on, the lender's figure replaces the worked-out one.
  if v_stated is not null and p_as_of >= v_stated_on then
    select coalesce(sum(principal_applied), 0) into v_applied
    from public.loan_installment_payments
    where loan_id = p_loan_id and user_id = auth.uid() and payment_date > v_stated_on and payment_date <= p_as_of;
    return round(greatest(v_stated - v_applied, 0), 2);
  end if;
  if v_original is null then
    return null;
  end if;
  select coalesce(sum(principal_applied), 0)
    into v_applied
  from public.loan_installment_payments
  where loan_id = p_loan_id and user_id = auth.uid() and payment_date <= p_as_of;
  if v_applied > v_original then
    v_applied := v_original;
  end if;
  return round(v_original - v_applied, 2);
end;
$fn$;

-- Same as the earlier definitions, except EMIs left are counted from the latest loan statement.
create or replace function public.emi_tracker(p_month date)
returns jsonb
language plpgsql
stable
security invoker
set search_path = public
as $fn$
declare
  v_start date := date_trunc('month', p_month)::date;
  v_end date := (v_start + interval '1 month' - interval '1 day')::date;
  v_as_of date := least(current_date, v_end);
  v_result jsonb;
begin
  select coalesce(jsonb_agg(jsonb_build_object(
    'id', i.id,
    'loanId', l.id,
    'loanName', l.name,
    'lender', l.lender,
    'emiAmount', public.money_text(i.emi_amount),
    'dueDate', i.due_date,
    'installmentNumber', i.installment_number,
    'totalEmis', (select count(*) from public.loan_installments x where x.loan_id = l.id and x.status <> 'foreclosed'),
    'emisPaid', (select count(*) from public.loan_installments x where x.loan_id = l.id and x.amount_paid >= x.emi_amount and x.status <> 'foreclosed'),
    'emisRemaining', (select count(*) from public.loan_installments x where x.loan_id = l.id and x.status <> 'foreclosed' and x.amount_paid < x.emi_amount and (l.statement_due is null or x.due_date >= date_trunc('month', l.statement_due))),
    'outstandingPrincipal', public.money_text(public.loan_outstanding(l.id, v_as_of)),
    'amountPaid', public.money_text(paid.paid),
    'paymentDate', paid.paid_on,
    'status', case
      when i.status = 'foreclosed' then 'foreclosed'
      when paid.paid >= i.emi_amount then 'paid'
      when paid.paid > 0 and i.due_date < v_as_of then 'partial'
      when paid.paid > 0 then 'partial'
      when i.due_date < case when v_end < current_date then v_end + 1 else current_date end then 'overdue'
      else 'upcoming'
    end
  ) order by i.due_date, l.name), '[]'::jsonb) into v_result
  from public.loan_installments i
  join public.loans l on l.id = i.loan_id
  cross join lateral (
    select coalesce(sum(p.amount), 0) as paid, max(p.payment_date) as paid_on
    from public.loan_installment_payments p
    where p.installment_id = i.id and p.payment_date <= v_as_of
  ) paid
  where i.user_id = auth.uid() and i.due_date between v_start and v_end;
  return v_result;
end;
$fn$;

create or replace function public.loan_overview()
returns jsonb
language plpgsql
stable
security invoker
set search_path = public
as $fn$
declare
  v_result jsonb;
begin
  select coalesce(jsonb_agg(jsonb_build_object(
    'id', l.id,
    'name', l.name,
    'lender', l.lender,
    'loanAccount', l.loan_account,
    'loanType', l.loan_type,
    'originalAmount', public.money_text(l.original_amount),
    'annualInterestRate', trim(to_char(l.annual_interest_rate, '990.0000')),
    'startDate', l.start_date,
    'endDate', l.end_date,
    'tenureMonths', l.tenure_months,
    'emiAmount', public.money_text(l.emi_amount),
    'emiStartDate', l.emi_start_date,
    'emiDueDay', l.emi_due_day,
    'status', l.status,
    'foreclosureAmount', case when l.foreclosure_amount is null then null else public.money_text(l.foreclosure_amount) end,
    'foreclosureDate', l.foreclosure_date,
    'emisPaid', (select count(*) from public.loan_installments i where i.loan_id = l.id and i.status = 'paid'),
    'emisRemaining', (select count(*) from public.loan_installments i where i.loan_id = l.id and i.status not in ('paid', 'foreclosed') and (l.statement_due is null or i.due_date >= date_trunc('month', l.statement_due))),
    'outstandingPrincipal', public.money_text(public.loan_outstanding(l.id, current_date)),
    'unpaidEmiSum', public.money_text(coalesce((
      select sum(greatest(i.emi_amount - i.amount_paid, 0))
      from public.loan_installments i
      where i.loan_id = l.id and i.status <> 'foreclosed'
    ), 0))
  ) order by l.start_date, l.name), '[]'::jsonb) into v_result
  from public.loans l
  where l.user_id = auth.uid();
  return v_result;
end;
$fn$;

-- Replaces a loan's unpaid schedule, from the month of the next EMI on, with the terms on its statement.
create or replace function public.apply_loan_statement(
  p_loan_id uuid,
  p_emi numeric,
  p_due date,
  p_months_left integer,
  p_outstanding numeric,
  p_on date
) returns void
language plpgsql
security invoker
set search_path = public
as $fn$
declare
  v_number integer;
  v_day date;
begin
  if p_emi is null or p_emi <= 0 or p_due is null or p_on is null or p_months_left is null or p_months_left not between 1 and 600 then
    raise exception 'Enter the EMI, its due date and the EMIs left';
  end if;
  if not exists (select 1 from public.loans where id = p_loan_id and user_id = auth.uid() and status = 'active') then
    raise exception 'Active loan not found';
  end if;
  delete from public.loan_installments i
  where i.loan_id = p_loan_id and i.user_id = auth.uid() and i.due_date >= date_trunc('month', p_due)
    and not exists (select 1 from public.loan_installment_payments p where p.installment_id = i.id);
  select coalesce(max(installment_number), 0) into v_number from public.loan_installments where loan_id = p_loan_id;
  for i in 0..(p_months_left - 1) loop
    v_day := public.month_day((date_trunc('month', p_due) + make_interval(months => i))::date, extract(day from p_due)::integer);
    -- An EMI that already has a payment stays as it is.
    continue when exists (
      select 1 from public.loan_installments x
      where x.loan_id = p_loan_id and date_trunc('month', x.due_date) = date_trunc('month', v_day)
    );
    v_number := v_number + 1;
    insert into public.loan_installments (loan_id, installment_number, due_date, emi_amount, status)
    values (p_loan_id, v_number, v_day, round(p_emi, 2), 'upcoming');
  end loop;
  update public.loans
  set emi_amount = p_emi,
      emi_due_day = extract(day from p_due)::integer,
      statement_outstanding = p_outstanding,
      statement_on = p_on,
      statement_due = p_due,
      end_date = (select max(due_date) from public.loan_installments where loan_id = p_loan_id),
      tenure_months = (select count(*) from public.loan_installments where loan_id = p_loan_id)
  where id = p_loan_id;
end;
$fn$;

revoke all on function public.card_statement_remainders() from public, anon;
revoke all on function public.account_statement_gaps() from public, anon;
revoke all on function public.apply_loan_statement(uuid, numeric, date, integer, numeric, date) from public, anon;
grant execute on function public.card_statement_remainders() to authenticated;
grant execute on function public.account_statement_gaps() to authenticated;
grant execute on function public.apply_loan_statement(uuid, numeric, date, integer, numeric, date) to authenticated;

notify pgrst, 'reload schema';

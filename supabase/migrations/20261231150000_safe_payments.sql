-- Safe payments: a bill cannot be paid twice at the same moment, and an entry is saved together with its payment.
-- Paste this into the Supabase SQL editor after every earlier file. Running it twice is harmless.

do $$
begin
  if to_regclass('public.savings_pots') is null or to_regclass('public.family_links') is null then
    raise exception using message = 'Run every earlier file up to 20261230120000_recurring_frequencies.sql before this one';
  end if;
end $$;

-- ---------------------------------------------------------------- One payment at a time

-- These are as before, except that each locks what is being paid first. A second payment waits for the first, then sees
-- what is really left.

create or replace function public.record_expense_payment(
  p_expense_id uuid,
  p_amount numeric,
  p_date date,
  p_account_id uuid
) returns void
language plpgsql
security invoker
set search_path = public
as $fn$
declare
  v_expense public.expenses%rowtype;
  v_paid numeric(14,2);
begin
  if p_amount <= 0 then
    raise exception 'Payment must be positive';
  end if;
  select * into v_expense from public.expenses where id = p_expense_id and user_id = auth.uid() for update;
  if not found then
    raise exception 'Expense not found';
  end if;
  if v_expense.payment_method = 'credit_card' then
    raise exception 'Card purchases are settled by a statement payment, not an expense payment';
  end if;
  select coalesce(sum(amount), 0) into v_paid from public.expense_payments where expense_id = v_expense.id;
  if p_amount > v_expense.amount - v_paid then
    raise exception 'Payment exceeds the remaining expense';
  end if;
  insert into public.expense_payments (expense_id, account_id, amount, payment_date)
  values (v_expense.id, p_account_id, p_amount, p_date);
end;
$fn$;

create or replace function public.record_card_payment(
  p_statement_id uuid,
  p_amount numeric,
  p_date date,
  p_account_id uuid
) returns void
language plpgsql
security invoker
set search_path = public
as $fn$
declare
  v_due numeric(14,2);
  v_paid numeric(14,2);
begin
  if p_amount <= 0 then
    raise exception 'Payment must be positive';
  end if;
  select total_due into v_due from public.card_statements where id = p_statement_id and user_id = auth.uid() for update;
  if not found then
    raise exception 'Statement not found';
  end if;
  select coalesce(sum(amount), 0) into v_paid from public.card_statement_payments where statement_id = p_statement_id;
  if p_amount > v_due - v_paid then
    raise exception 'Payment exceeds the statement balance';
  end if;
  insert into public.card_statement_payments (statement_id, account_id, amount, payment_date)
  values (p_statement_id, p_account_id, p_amount, p_date);
end;
$fn$;

create or replace function public.record_receivable_repayment(
  p_receivable_id uuid,
  p_amount numeric,
  p_date date,
  p_account_id uuid,
  p_notes text
) returns void
language plpgsql
security invoker
set search_path = public
as $fn$
declare
  v_lent numeric(14,2);
  v_paid numeric(14,2);
begin
  if p_amount <= 0 then
    raise exception 'Payment must be positive';
  end if;
  select amount_lent into v_lent from public.receivables where id = p_receivable_id and user_id = auth.uid() for update;
  if not found then
    raise exception 'Receivable not found';
  end if;
  select coalesce(sum(amount), 0) into v_paid from public.receivable_repayments where receivable_id = p_receivable_id;
  if p_amount > v_lent - v_paid then
    raise exception 'Repayment exceeds the outstanding receivable';
  end if;
  insert into public.receivable_repayments (receivable_id, account_id, amount, payment_date, notes)
  values (p_receivable_id, p_account_id, p_amount, p_date, nullif(trim(p_notes), ''));
end;
$fn$;

create or replace function public.record_installment_payment(
  p_installment_id uuid,
  p_amount numeric,
  p_date date,
  p_kind text,
  p_account_id uuid
) returns void
language plpgsql
security invoker
set search_path = public
as $fn$
declare
  v_inst public.loan_installments%rowtype;
  v_paid numeric(14,2);
  v_interest_paid numeric(14,2);
  v_interest numeric(14,2);
  v_principal numeric(14,2);
begin
  if p_kind not in ('emi', 'partial') then
    raise exception 'Use prepay or foreclose for that payment';
  end if;
  if p_amount <= 0 then
    raise exception 'Payment must be positive';
  end if;
  -- The loan is locked before its EMI, in the same order as a prepayment, so that the two cannot wait for each other.
  perform 1 from public.loans l
  where l.user_id = auth.uid() and l.id = (select i.loan_id from public.loan_installments i where i.id = p_installment_id and i.user_id = auth.uid())
  for update;
  select * into v_inst from public.loan_installments where id = p_installment_id and user_id = auth.uid() for update;
  if not found then
    raise exception 'Installment not found';
  end if;
  if v_inst.status = 'foreclosed' then
    raise exception 'Installment is closed';
  end if;
  select coalesce(sum(amount), 0), coalesce(sum(interest_applied), 0)
    into v_paid, v_interest_paid
  from public.loan_installment_payments
  where installment_id = v_inst.id;
  if p_amount > v_inst.emi_amount - v_paid then
    raise exception 'Payment exceeds the remaining EMI';
  end if;
  v_interest := least(p_amount, greatest(v_inst.interest_component - v_interest_paid, 0));
  v_principal := round(p_amount - v_interest, 2);
  insert into public.loan_installment_payments (
    loan_id, installment_id, account_id, amount, interest_applied, principal_applied, payment_date, kind
  ) values (
    v_inst.loan_id, v_inst.id, p_account_id, p_amount, v_interest, v_principal, p_date,
    case when p_amount + v_paid >= v_inst.emi_amount then 'emi' else 'partial' end
  );
  perform public.refresh_loan_status(v_inst.loan_id);
end;
$fn$;

create or replace function public.prepay_loan(
  p_loan_id uuid,
  p_amount numeric,
  p_date date,
  p_account_id uuid
) returns void
language plpgsql
security invoker
set search_path = public
as $fn$
declare
  v_loan public.loans%rowtype;
  v_left numeric(14,2);
  v_next date;
  v_number integer;
begin
  if p_amount <= 0 then
    raise exception 'Payment must be positive';
  end if;
  select * into v_loan from public.loans where id = p_loan_id and user_id = auth.uid() for update;
  if not found or v_loan.status <> 'active' then
    raise exception 'Active loan not found';
  end if;
  if exists (select 1 from public.loan_installments where loan_id = p_loan_id and status = 'partial') then
    raise exception 'Clear the partial installment before prepaying';
  end if;
  if p_amount > public.loan_outstanding(p_loan_id, p_date) then
    raise exception 'Prepayment exceeds outstanding principal';
  end if;
  insert into public.loan_installment_payments (
    loan_id, installment_id, account_id, amount, interest_applied, principal_applied, payment_date, kind
  ) values (
    p_loan_id, null, p_account_id, p_amount, 0, p_amount, p_date, 'prepayment'
  );
  delete from public.loan_installments i
  where i.loan_id = p_loan_id
    and i.status <> 'foreclosed'
    and not exists (
      select 1 from public.loan_installment_payments p where p.installment_id = i.id
    );
  v_left := public.loan_outstanding(p_loan_id, p_date);
  if v_left > 0 then
    select coalesce(max(due_date) + interval '1 month', v_loan.emi_start_date)::date
      into v_next
    from public.loan_installments
    where loan_id = p_loan_id;
    select coalesce(max(installment_number), 0) + 1 into v_number
    from public.loan_installments where loan_id = p_loan_id;
    perform public.build_installments(p_loan_id, v_left, v_loan.annual_interest_rate, v_loan.emi_amount, 600, v_next, v_number);
  end if;
  update public.loans
  set end_date = coalesce((select max(due_date) from public.loan_installments where loan_id = p_loan_id), end_date),
      tenure_months = coalesce((select count(*) from public.loan_installments where loan_id = p_loan_id), tenure_months)
  where id = p_loan_id;
  perform public.refresh_loan_status(p_loan_id);
end;
$fn$;

create or replace function public.foreclose_loan(
  p_loan_id uuid,
  p_amount numeric,
  p_date date,
  p_account_id uuid
) returns void
language plpgsql
security invoker
set search_path = public
as $fn$
declare
  v_outstanding numeric(14,2);
begin
  perform 1 from public.loans where id = p_loan_id and user_id = auth.uid() and status = 'active' for update;
  if not found then
    raise exception 'Active loan not found';
  end if;
  v_outstanding := public.loan_outstanding(p_loan_id, p_date);
  if p_amount < v_outstanding then
    raise exception 'Payoff is below outstanding principal';
  end if;
  insert into public.loan_installment_payments (
    loan_id, installment_id, account_id, amount, interest_applied, principal_applied, payment_date, kind
  ) values (
    p_loan_id, null, p_account_id, p_amount, round(p_amount - v_outstanding, 2), v_outstanding, p_date, 'foreclosure'
  );
  update public.loan_installments
  set status = 'foreclosed'
  where loan_id = p_loan_id and status <> 'paid';
  update public.loans
  set status = 'foreclosed', foreclosure_amount = p_amount, foreclosure_date = p_date
  where id = p_loan_id;
end;
$fn$;

-- ---------------------------------------------------------------- An entry and its payment in one step

-- Saves an expense, and pays what is left of it when p_paid_on is given. Either both are saved or neither is.
-- The app picks the id of a new expense, so trying again after a lost connection changes that expense and does not add
-- another. A key left out of p_entry keeps what is saved.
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
      investment_id = v_row.investment_id, investment_included = v_row.investment_included
    where id = p_id;
  elsif p_new then
    v_row := jsonb_populate_record(null::public.expenses, p_entry);
    insert into public.expenses (id, name, category_id, account_id, card_id, person_name, amount, payment_method,
      purchase_date, billing_date, due_date, notes, investment_id, investment_included)
    values (p_id, v_row.name, v_row.category_id, v_row.account_id, v_row.card_id, v_row.person_name, v_row.amount, v_row.payment_method,
      v_row.purchase_date, v_row.billing_date, v_row.due_date, v_row.notes, v_row.investment_id, coalesce(v_row.investment_included, false));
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

-- Records a card bill payment. The app picks p_id, so trying again does not pay twice.
create or replace function public.pay_card_bill(p_id uuid, p_card_id uuid, p_amount numeric, p_date date, p_account_id uuid)
returns void
language plpgsql
security invoker
set search_path = public, pg_temp
as $fn$
begin
  if auth.uid() is null then
    raise exception 'Not authenticated';
  end if;
  insert into public.card_statements (id, card_id, statement_date, due_date, total_due, minimum_due)
  values (p_id, p_card_id, p_date, p_date, p_amount, 0)
  on conflict (id) do nothing;
  if found then
    perform public.record_card_payment(p_id, p_amount, p_date, p_account_id);
  end if;
end;
$fn$;

revoke all on function public.save_expense(uuid, boolean, jsonb, date, uuid), public.pay_card_bill(uuid, uuid, numeric, date, uuid) from public, anon;
grant execute on function public.save_expense(uuid, boolean, jsonb, date, uuid), public.pay_card_bill(uuid, uuid, numeric, date, uuid) to authenticated;

notify pgrst, 'reload schema';

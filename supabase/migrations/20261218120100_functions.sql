-- Financial functions. Reports are computed here so the client does not keep a second ledger.

create or replace function public.money_text(p_amount numeric)
returns text
language sql
immutable
as $fn$
  select trim(to_char(round(coalesce(p_amount, 0), 2), '999999999990.00'));
$fn$;

create or replace function public.username_available(p_username text)
returns boolean
language sql
stable
security definer
set search_path = public
as $fn$
  select not exists (
    select 1 from public.profiles where lower(username) = lower(trim(p_username))
  );
$fn$;

create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $fn$
declare
  v_username text;
begin
  v_username := regexp_replace(
    coalesce(nullif(trim(new.raw_user_meta_data->>'username'), ''), split_part(new.email, '@', 1)),
    '[^A-Za-z0-9_]',
    '',
    'g'
  );
  if char_length(v_username) < 3 then
    v_username := 'user' || substr(replace(new.id::text, '-', ''), 1, 8);
  end if;
  v_username := lower(substr(v_username, 1, 30));
  insert into public.profiles (id, username, email, display_name)
  values (
    new.id,
    v_username,
    coalesce(new.email, ''),
    coalesce(nullif(trim(new.raw_user_meta_data->>'display_name'), ''), v_username)
  );
  insert into public.categories (user_id, name, kind, is_system)
  select new.id, category_name, 'expense', true
  from unnest(array[
    'Rent', 'Maintenance', 'Electricity', 'Water', 'Mobile', 'Internet',
    'Groceries', 'Food', 'Transport', 'Shopping', 'Subscriptions', 'Health', 'Other'
  ]) as category_name;
  insert into public.categories (user_id, name, kind, is_system)
  select new.id, category_name, 'income', true
  from unnest(array['Salary', 'Freelance', 'Investment', 'Rental', 'Refund', 'Other']) as category_name;
  insert into public.dashboard_preferences (user_id) values (new.id);
  return new;
end;
$fn$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
after insert on auth.users
for each row execute function public.handle_new_user();

create or replace function public.sync_profile_email()
returns trigger
language plpgsql
security definer
set search_path = public
as $fn$
begin
  update public.profiles set email = new.email, updated_at = now() where id = new.id;
  return new;
end;
$fn$;

drop trigger if exists on_auth_user_email on auth.users;
create trigger on_auth_user_email
after update of email on auth.users
for each row
when (old.email is distinct from new.email)
execute function public.sync_profile_email();

create or replace function public.preview_emi(
  p_principal numeric,
  p_annual_rate numeric,
  p_months integer
) returns numeric
language plpgsql
immutable
set search_path = public
as $fn$
declare
  v_rate numeric;
  v_pow numeric := 1;
  i integer;
begin
  if p_principal <= 0 or p_months <= 0 then
    raise exception 'Principal and tenure must be positive';
  end if;
  if p_annual_rate = 0 then
    return round(p_principal / p_months, 2);
  end if;
  v_rate := p_annual_rate / 100 / 12;
  for i in 1..p_months loop
    v_pow := v_pow * (1 + v_rate);
  end loop;
  return round(p_principal * v_rate * v_pow / (v_pow - 1), 2);
end;
$fn$;

create or replace function public.build_installments(
  p_loan_id uuid,
  p_principal numeric,
  p_rate numeric,
  p_emi numeric,
  p_months integer,
  p_first_due date,
  p_start_number integer
) returns integer
language plpgsql
security invoker
set search_path = public
as $fn$
declare
  v_open numeric(14,2);
  v_interest numeric(14,2);
  v_principal numeric(14,2);
  v_row_emi numeric(14,2);
  v_close numeric(14,2);
  v_count integer := 0;
  i integer;
begin
  if p_principal <= 0 or p_months < 1 then
    return 0;
  end if;
  v_open := round(p_principal, 2);
  for i in 0..(p_months - 1) loop
    exit when v_open <= 0;
    v_interest := round(v_open * p_rate / 100 / 12, 2);
    if i = p_months - 1 then
      v_principal := v_open;
      v_row_emi := round(v_principal + v_interest, 2);
    else
      v_principal := round(p_emi - v_interest, 2);
      v_row_emi := round(p_emi, 2);
      if v_principal > v_open then
        v_principal := v_open;
        v_row_emi := round(v_principal + v_interest, 2);
      end if;
    end if;
    if v_principal <= 0 then
      raise exception 'EMI does not cover interest';
    end if;
    v_close := round(v_open - v_principal, 2);
    insert into public.loan_installments (
      loan_id, installment_number, due_date, opening_principal, principal_component,
      interest_component, emi_amount, closing_principal, status
    ) values (
      p_loan_id,
      p_start_number + i,
      (p_first_due + make_interval(months => i))::date,
      v_open,
      v_principal,
      v_interest,
      v_row_emi,
      v_close,
      'upcoming'
    );
    v_open := v_close;
    v_count := v_count + 1;
  end loop;
  return v_count;
end;
$fn$;

create or replace function public.create_loan(
  p_name text,
  p_lender text,
  p_loan_account text,
  p_loan_type text,
  p_original numeric,
  p_rate numeric,
  p_start date,
  p_tenure integer,
  p_emi numeric,
  p_first_due date
) returns uuid
language plpgsql
security invoker
set search_path = public
as $fn$
declare
  v_id uuid;
  v_day integer;
begin
  v_day := extract(day from p_first_due);
  if v_day < 1 or v_day > 28 then
    raise exception 'EMI due day must be between 1 and 28';
  end if;
  insert into public.loans (
    name, lender, loan_account, loan_type, original_amount, annual_interest_rate,
    start_date, end_date, tenure_months, emi_amount, emi_start_date, emi_due_day, status
  ) values (
    p_name, p_lender, nullif(trim(p_loan_account), ''), p_loan_type, p_original, p_rate,
    p_start, p_first_due, p_tenure, p_emi, p_first_due, v_day, 'active'
  ) returning id into v_id;
  perform public.build_installments(v_id, p_original, p_rate, p_emi, p_tenure, p_first_due, 1);
  update public.loans
  set end_date = coalesce((select max(due_date) from public.loan_installments where loan_id = v_id), p_first_due),
      tenure_months = coalesce((select count(*) from public.loan_installments where loan_id = v_id), p_tenure)
  where id = v_id;
  return v_id;
end;
$fn$;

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
begin
  select original_amount, start_date, foreclosure_date
    into v_original, v_start, v_fore
  from public.loans
  where id = p_loan_id and user_id = auth.uid();
  if not found or p_as_of < v_start then
    return 0;
  end if;
  if v_fore is not null and v_fore <= p_as_of then
    return 0;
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

create or replace function public.sync_installment_paid()
returns trigger
language plpgsql
security invoker
set search_path = public
as $fn$
declare
  v_paid numeric(14,2);
  v_emi numeric(14,2);
  v_date date;
begin
  if new.installment_id is null then
    return new;
  end if;
  select coalesce(sum(amount), 0), max(payment_date)
    into v_paid, v_date
  from public.loan_installment_payments
  where installment_id = new.installment_id;
  select emi_amount into v_emi from public.loan_installments where id = new.installment_id;
  update public.loan_installments
  set amount_paid = v_paid,
      payment_date = v_date,
      status = case
        when status = 'foreclosed' then 'foreclosed'
        when v_paid >= v_emi then 'paid'
        when v_paid > 0 then 'partial'
        else 'upcoming'
      end
  where id = new.installment_id;
  return new;
end;
$fn$;

drop trigger if exists loan_payments_sync on public.loan_installment_payments;
create trigger loan_payments_sync
after insert on public.loan_installment_payments
for each row execute function public.sync_installment_paid();

create or replace function public.refresh_loan_status(p_loan_id uuid)
returns void
language plpgsql
security invoker
set search_path = public
as $fn$
begin
  if (select status from public.loans where id = p_loan_id and user_id = auth.uid()) = 'foreclosed' then
    return;
  end if;
  if public.loan_outstanding(p_loan_id, current_date) <= 0
     and not exists (
       select 1 from public.loan_installments
       where loan_id = p_loan_id and status not in ('paid', 'foreclosed') and amount_paid < emi_amount
     ) then
    update public.loans set status = 'completed' where id = p_loan_id and status = 'active';
  end if;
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
  select * into v_inst from public.loan_installments where id = p_installment_id and user_id = auth.uid();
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
  select * into v_loan from public.loans where id = p_loan_id and user_id = auth.uid();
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

create or replace function public.update_loan_terms(
  p_loan_id uuid,
  p_emi numeric,
  p_rate numeric,
  p_remaining_months integer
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
  if p_emi <= 0 or p_remaining_months < 1 or p_rate < 0 then
    raise exception 'Invalid loan terms';
  end if;
  select * into v_loan from public.loans where id = p_loan_id and user_id = auth.uid();
  if not found or v_loan.status <> 'active' then
    raise exception 'Active loan not found';
  end if;
  if exists (select 1 from public.loan_installments where loan_id = p_loan_id and status = 'partial') then
    raise exception 'Clear the partial installment before changing terms';
  end if;
  delete from public.loan_installments i
  where i.loan_id = p_loan_id
    and not exists (select 1 from public.loan_installment_payments p where p.installment_id = i.id);
  v_left := public.loan_outstanding(p_loan_id, current_date);
  select coalesce(max(due_date) + interval '1 month', v_loan.emi_start_date)::date
    into v_next
  from public.loan_installments where loan_id = p_loan_id;
  select coalesce(max(installment_number), 0) + 1 into v_number
  from public.loan_installments where loan_id = p_loan_id;
  update public.loans
  set emi_amount = p_emi, annual_interest_rate = p_rate
  where id = p_loan_id;
  if v_left > 0 then
    perform public.build_installments(p_loan_id, v_left, p_rate, p_emi, p_remaining_months, v_next, v_number);
  end if;
  update public.loans
  set end_date = coalesce((select max(due_date) from public.loan_installments where loan_id = p_loan_id), end_date),
      tenure_months = coalesce((select count(*) from public.loan_installments where loan_id = p_loan_id), tenure_months)
  where id = p_loan_id;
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
  if (select status from public.loans where id = p_loan_id and user_id = auth.uid()) <> 'active' then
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

create or replace function public.cash_position(p_as_of date)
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
  return round(total, 2);
end;
$fn$;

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
  select * into v_expense from public.expenses where id = p_expense_id and user_id = auth.uid();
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
  select total_due into v_due from public.card_statements where id = p_statement_id and user_id = auth.uid();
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
  select amount_lent into v_lent from public.receivables where id = p_receivable_id and user_id = auth.uid();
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

create or replace function public.report_window(
  p_start date,
  p_end date,
  p_as_of date,
  p_include_prior_overdue boolean
) returns jsonb
language plpgsql
stable
security invoker
set search_path = public
as $fn$
declare
  v_opening numeric(14,2);
  v_income_received numeric(14,2);
  v_income_projection numeric(14,2);
  v_expenses_paid numeric(14,2);
  v_cash_expenses numeric(14,2);
  v_late_expenses numeric(14,2);
  v_upcoming numeric(14,2);
  v_overdue numeric(14,2);
  v_card_purchases numeric(14,2);
  v_card_dues numeric(14,2);
  v_card_payments numeric(14,2);
  v_late_card numeric(14,2);
  v_emis numeric(14,2);
  v_emi_payments numeric(14,2);
  v_late_emis numeric(14,2);
  v_lending numeric(14,2);
  v_repayments numeric(14,2);
  v_repayments_received numeric(14,2);
  v_outstanding numeric(14,2);
  v_receivables numeric(14,2);
  v_actual numeric(14,2);
  v_emi_interest numeric(14,2);
  v_emi_principal numeric(14,2);
  v_closing numeric(14,2);
  v_emi_paid_amount numeric(14,2);
  v_emi_pending numeric(14,2);
  v_emi_count integer;
  v_emi_paid_count integer;
  v_emi_overdue_count integer;
  v_active_loans integer;
  v_remaining_installments integer;
  v_upcoming_items jsonb;
begin
  if auth.uid() is null then
    raise exception 'Not authenticated';
  end if;
  v_opening := public.cash_position(p_start - 1);
  v_actual := public.cash_position(p_as_of);

  select coalesce(sum(actual_amount), 0) into v_income_received
  from public.income_entries
  where user_id = auth.uid() and status = 'received' and actual_date between p_start and p_end;

  select coalesce(sum(
    case
      when status = 'received' and actual_date between p_start and p_end then actual_amount
      when expected_date between p_start and p_end
        and not (status = 'received' and actual_date is not null and actual_date <= p_end)
        then expected_amount
      else 0
    end
  ), 0) into v_income_projection
  from public.income_entries
  where user_id = auth.uid();

  select coalesce(sum(p.amount), 0) into v_expenses_paid
  from public.expense_payments p
  join public.expenses e on e.id = p.expense_id
  where p.user_id = auth.uid() and e.payment_method <> 'credit_card' and p.payment_date between p_start and p_end;

  select coalesce(sum(e.amount), 0) into v_cash_expenses
  from public.expenses e
  where e.user_id = auth.uid() and e.payment_method <> 'credit_card'
    and coalesce(e.due_date, e.billing_date) between p_start and p_end;

  select coalesce(sum(p.amount), 0) into v_late_expenses
  from public.expense_payments p
  join public.expenses e on e.id = p.expense_id
  where p.user_id = auth.uid() and e.payment_method <> 'credit_card'
    and p.payment_date between p_start and p_end
    and coalesce(e.due_date, e.billing_date) not between p_start and p_end;

  select coalesce(sum(e.amount - paid.paid), 0) into v_upcoming
  from public.expenses e
  cross join lateral (
    select coalesce(sum(p.amount), 0) as paid
    from public.expense_payments p
    where p.expense_id = e.id and p.payment_date <= p_as_of
  ) paid
  where e.user_id = auth.uid() and e.payment_method <> 'credit_card'
    and e.amount > paid.paid
    and coalesce(e.due_date, e.billing_date) between p_start and p_end
    and coalesce(e.due_date, e.billing_date) >= case when p_end < current_date then p_end + 1 else current_date end;

  select coalesce(sum(e.amount - paid.paid), 0) into v_overdue
  from public.expenses e
  cross join lateral (
    select coalesce(sum(p.amount), 0) as paid
    from public.expense_payments p
    where p.expense_id = e.id and p.payment_date <= p_as_of
  ) paid
  where e.user_id = auth.uid() and e.payment_method <> 'credit_card'
    and e.amount > paid.paid
    and (
      (p_end < current_date and coalesce(e.due_date, e.billing_date) between p_start and p_end)
      or (p_end >= current_date and p_include_prior_overdue and coalesce(e.due_date, e.billing_date) < current_date)
      or (p_end >= current_date and not p_include_prior_overdue
          and coalesce(e.due_date, e.billing_date) between p_start and p_end
          and coalesce(e.due_date, e.billing_date) < current_date)
    );

  select coalesce(sum(amount), 0) into v_card_purchases
  from public.expenses
  where user_id = auth.uid() and payment_method = 'credit_card' and billing_date between p_start and p_end;

  select coalesce(sum(total_due), 0) into v_card_dues
  from public.card_statements
  where user_id = auth.uid() and due_date between p_start and p_end;

  select coalesce(sum(amount), 0) into v_card_payments
  from public.card_statement_payments
  where user_id = auth.uid() and payment_date between p_start and p_end;

  select coalesce(sum(p.amount), 0) into v_late_card
  from public.card_statement_payments p
  join public.card_statements s on s.id = p.statement_id
  where p.user_id = auth.uid() and p.payment_date between p_start and p_end
    and s.due_date not between p_start and p_end;

  select coalesce(sum(i.emi_amount), 0) into v_emis
  from public.loan_installments i
  join public.loans l on l.id = i.loan_id
  where i.user_id = auth.uid() and i.due_date between p_start and p_end
    and i.status <> 'foreclosed'
    and (l.foreclosure_date is null or l.foreclosure_date > i.due_date);

  select coalesce(sum(amount), 0) into v_emi_payments
  from public.loan_installment_payments
  where user_id = auth.uid() and payment_date between p_start and p_end;

  select coalesce(sum(p.amount), 0) into v_late_emis
  from public.loan_installment_payments p
  left join public.loan_installments i on i.id = p.installment_id
  where p.user_id = auth.uid() and p.payment_date between p_start and p_end
    and (p.installment_id is null or i.due_date not between p_start and p_end);

  select coalesce(sum(amount_lent), 0) into v_lending
  from public.receivables
  where user_id = auth.uid() and date_lent between p_start and p_end;

  select coalesce(sum(greatest(r.amount_lent - coalesce(paid.paid, 0), 0)), 0) into v_repayments
  from public.receivables r
  left join lateral (
    select sum(p.amount) as paid
    from public.receivable_repayments p
    where p.receivable_id = r.id and p.payment_date < p_start
  ) paid on true
  where r.user_id = auth.uid() and r.expected_repayment_date between p_start and p_end;

  select coalesce(sum(amount), 0) into v_repayments_received
  from public.receivable_repayments
  where user_id = auth.uid() and payment_date between p_start and p_end;

  select coalesce(sum(public.loan_outstanding(l.id, p_as_of)), 0) into v_outstanding
  from public.loans l
  where l.user_id = auth.uid();

  select coalesce(sum(greatest(r.amount_lent - coalesce(paid.paid, 0), 0)), 0) into v_receivables
  from public.receivables r
  left join lateral (
    select sum(p.amount) as paid
    from public.receivable_repayments p
    where p.receivable_id = r.id and p.payment_date <= p_as_of
  ) paid on true
  where r.user_id = auth.uid() and r.date_lent <= p_as_of;

  select coalesce(sum(interest_applied), 0), coalesce(sum(principal_applied), 0)
    into v_emi_interest, v_emi_principal
  from public.loan_installment_payments
  where user_id = auth.uid() and payment_date between p_start and p_end;

  v_closing := round(
    v_opening + v_income_projection - v_cash_expenses - v_late_expenses - v_emis - v_late_emis
    - v_card_dues - v_late_card - v_lending + v_repayments,
    2
  );

  select count(*), coalesce(sum(i.emi_amount), 0)
    into v_emi_count, v_emis
  from public.loan_installments i
  join public.loans l on l.id = i.loan_id
  where i.user_id = auth.uid() and i.due_date between p_start and p_end
    and i.status <> 'foreclosed'
    and (l.foreclosure_date is null or l.foreclosure_date > i.due_date);

  select count(*) into v_emi_paid_count
  from public.loan_installments i
  where i.user_id = auth.uid() and i.due_date between p_start and p_end and i.status <> 'foreclosed'
    and coalesce((
      select sum(p.amount) from public.loan_installment_payments p
      where p.installment_id = i.id and p.payment_date <= p_as_of
    ), 0) >= i.emi_amount;

  select coalesce(sum(least(paid.paid, i.emi_amount)), 0),
         coalesce(sum(greatest(i.emi_amount - paid.paid, 0)), 0)
    into v_emi_paid_amount, v_emi_pending
  from public.loan_installments i
  cross join lateral (
    select coalesce(sum(p.amount), 0) as paid
    from public.loan_installment_payments p
    where p.installment_id = i.id and p.payment_date <= p_as_of
  ) paid
  where i.user_id = auth.uid() and i.due_date between p_start and p_end and i.status <> 'foreclosed';

  select count(*) into v_emi_overdue_count
  from public.loan_installments i
  cross join lateral (
    select coalesce(sum(p.amount), 0) as paid
    from public.loan_installment_payments p
    where p.installment_id = i.id and p.payment_date <= p_as_of
  ) paid
  where i.user_id = auth.uid() and i.due_date between p_start and p_end and i.status <> 'foreclosed'
    and i.due_date < case when p_end < current_date then p_end + 1 else current_date end
    and paid.paid < i.emi_amount;

  select count(*) into v_active_loans
  from public.loans
  where user_id = auth.uid() and status = 'active' and start_date <= p_as_of;

  select count(*) into v_remaining_installments
  from public.loan_installments i
  join public.loans l on l.id = i.loan_id
  where i.user_id = auth.uid() and l.start_date <= p_as_of
    and (l.foreclosure_date is null or l.foreclosure_date > p_as_of)
    and i.status <> 'foreclosed'
    and coalesce((
      select sum(p.amount) from public.loan_installment_payments p
      where p.installment_id = i.id and p.payment_date <= p_as_of
    ), 0) < i.emi_amount;

  select coalesce(jsonb_agg(jsonb_build_object(
    'kind', s.kind,
    'label', s.label,
    'amount', public.money_text(s.amount),
    'dueDate', s.due_date,
    'status', s.status
  ) order by s.due_date, s.label), '[]'::jsonb)
  into v_upcoming_items
  from (
    select 'expense'::text as kind, e.name as label, (e.amount - paid.paid) as amount,
      coalesce(e.due_date, e.billing_date) as due_date,
      case when coalesce(e.due_date, e.billing_date) < current_date then 'overdue' else 'pending' end as status
    from public.expenses e
    cross join lateral (
      select coalesce(sum(p.amount), 0) as paid from public.expense_payments p
      where p.expense_id = e.id and p.payment_date <= p_as_of
    ) paid
    where e.user_id = auth.uid() and e.payment_method <> 'credit_card' and e.amount > paid.paid
      and (
        coalesce(e.due_date, e.billing_date) between p_start and p_end
        or (p_include_prior_overdue and coalesce(e.due_date, e.billing_date) < current_date)
      )
    union all
    select 'emi', l.name || ' EMI', greatest(i.emi_amount - paid.paid, 0), i.due_date,
      case when i.due_date < current_date then 'overdue' when paid.paid > 0 then 'partial' else 'upcoming' end
    from public.loan_installments i
    join public.loans l on l.id = i.loan_id
    cross join lateral (
      select coalesce(sum(p.amount), 0) as paid from public.loan_installment_payments p
      where p.installment_id = i.id and p.payment_date <= p_as_of
    ) paid
    where i.user_id = auth.uid() and i.status <> 'foreclosed' and i.emi_amount > paid.paid
      and (i.due_date between p_start and p_end or (p_include_prior_overdue and i.due_date < current_date))
    union all
    select 'card', c.name || ' bill', greatest(s.total_due - paid.paid, 0), s.due_date,
      case when s.due_date < current_date then 'overdue' else 'pending' end
    from public.card_statements s
    join public.credit_cards c on c.id = s.card_id
    cross join lateral (
      select coalesce(sum(p.amount), 0) as paid from public.card_statement_payments p
      where p.statement_id = s.id and p.payment_date <= p_as_of
    ) paid
    where s.user_id = auth.uid() and s.total_due > paid.paid
      and (s.due_date between p_start and p_end or (p_include_prior_overdue and s.due_date < current_date))
    union all
    select 'receivable', r.person_name || ' repayment',
      greatest(r.amount_lent - coalesce(paid.paid, 0), 0), r.expected_repayment_date,
      'expected'
    from public.receivables r
    left join lateral (
      select sum(p.amount) as paid from public.receivable_repayments p
      where p.receivable_id = r.id and p.payment_date <= p_as_of
    ) paid on true
    where r.user_id = auth.uid() and r.expected_repayment_date between p_start and p_end
      and r.amount_lent > coalesce(paid.paid, 0)
  ) s
  where s.amount > 0;

  return jsonb_build_object(
    'start', p_start,
    'end', p_end,
    'asOf', p_as_of,
    'openingBalance', public.money_text(v_opening),
    'expectedIncome', public.money_text(v_income_projection),
    'incomeReceived', public.money_text(v_income_received),
    'expensesPaid', public.money_text(v_expenses_paid),
    'expensesUpcoming', public.money_text(v_upcoming),
    'expensesOverdue', public.money_text(v_overdue),
    'cardPurchases', public.money_text(v_card_purchases),
    'cardDues', public.money_text(v_card_dues),
    'cardPayments', public.money_text(v_card_payments),
    'emisDue', public.money_text(v_emis),
    'emiPayments', public.money_text(v_emi_payments),
    'loanOutstandingPrincipal', public.money_text(v_outstanding),
    'receivablesOutstanding', public.money_text(v_receivables),
    'expectedRepayments', public.money_text(v_repayments),
    'repaymentsReceived', public.money_text(v_repayments_received),
    'actualAvailableCash', public.money_text(v_actual),
    'actualNet', public.money_text(v_actual - v_opening),
    'emiInterest', public.money_text(v_emi_interest),
    'emiPrincipal', public.money_text(v_emi_principal),
    'projection', jsonb_build_object(
      'opening', public.money_text(v_opening),
      'income', public.money_text(v_income_projection),
      'cashExpenses', public.money_text(v_cash_expenses),
      'lateExpenses', public.money_text(v_late_expenses),
      'emis', public.money_text(v_emis),
      'lateEmis', public.money_text(v_late_emis),
      'cardDues', public.money_text(v_card_dues),
      'lateCard', public.money_text(v_late_card),
      'lending', public.money_text(v_lending),
      'repayments', public.money_text(v_repayments),
      'closing', public.money_text(v_closing)
    ),
    'emiSummary', jsonb_build_object(
      'countDue', v_emi_count,
      'amountDue', public.money_text(v_emis),
      'countPaid', v_emi_paid_count,
      'amountPaid', public.money_text(v_emi_paid_amount),
      'amountPending', public.money_text(v_emi_pending),
      'overdueCount', v_emi_overdue_count,
      'activeLoans', v_active_loans,
      'outstandingPrincipal', public.money_text(v_outstanding),
      'remainingInstallments', v_remaining_installments
    ),
    'upcoming', v_upcoming_items
  );
end;
$fn$;

create or replace function public.month_report(p_month date)
returns jsonb
language plpgsql
stable
security invoker
set search_path = public
as $fn$
declare
  v_start date := date_trunc('month', p_month)::date;
  v_end date := (v_start + interval '1 month' - interval '1 day')::date;
  v_current boolean := v_start = date_trunc('month', current_date)::date;
begin
  return public.report_window(v_start, v_end, least(current_date, v_end), v_current);
end;
$fn$;

create or replace function public.period_report(p_start date, p_end date)
returns jsonb
language plpgsql
stable
security invoker
set search_path = public
as $fn$
begin
  if p_end < p_start then
    raise exception 'Range end is before the start';
  end if;
  return public.report_window(p_start, p_end, least(current_date, p_end), false);
end;
$fn$;

create or replace function public.period_series(p_start date, p_end date)
returns jsonb
language plpgsql
stable
security invoker
set search_path = public
as $fn$
declare
  v_result jsonb := '[]'::jsonb;
  v_month date;
begin
  if p_end < p_start then
    raise exception 'Range end is before the start';
  end if;
  for v_month in
    select generate_series(date_trunc('month', p_start)::date, date_trunc('month', p_end)::date, interval '1 month')::date
  loop
    v_result := v_result || jsonb_build_array(public.month_report(v_month));
  end loop;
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
    'emisRemaining', (select count(*) from public.loan_installments i where i.loan_id = l.id and i.status not in ('paid', 'foreclosed')),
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
    'emisRemaining', (select count(*) from public.loan_installments x where x.loan_id = l.id and x.status <> 'foreclosed' and x.amount_paid < x.emi_amount),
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

create or replace function public.card_overview()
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
    'id', c.id,
    'name', c.name,
    'bank', c.bank,
    'creditLimit', public.money_text(c.credit_limit),
    'billingDay', c.billing_day,
    'dueDay', c.due_day,
    'enabled', c.enabled,
    'purchases', public.money_text(coalesce(buy.total, 0)),
    'payments', public.money_text(coalesce(pay.total, 0)),
    'outstanding', public.money_text(greatest(coalesce(buy.total, 0) - coalesce(pay.total, 0), 0)),
    'availableLimit', public.money_text(greatest(c.credit_limit - greatest(coalesce(buy.total, 0) - coalesce(pay.total, 0), 0), 0)),
    'statementDues', public.money_text(coalesce(due.total, 0))
  ) order by c.name), '[]'::jsonb) into v_result
  from public.credit_cards c
  left join lateral (
    select sum(e.amount) as total from public.expenses e
    where e.card_id = c.id and e.payment_method = 'credit_card'
  ) buy on true
  left join lateral (
    select sum(p.amount) as total
    from public.card_statement_payments p
    join public.card_statements s on s.id = p.statement_id
    where s.card_id = c.id
  ) pay on true
  left join lateral (
    select sum(greatest(s.total_due - coalesce(paid.total, 0), 0)) as total
    from public.card_statements s
    left join lateral (
      select sum(p.amount) as total from public.card_statement_payments p where p.statement_id = s.id
    ) paid on true
    where s.card_id = c.id
  ) due on true
  where c.user_id = auth.uid();
  return v_result;
end;
$fn$;

create or replace function public.rewind_recurring(p_rule_id uuid)
returns void
language plpgsql
security invoker
set search_path = public
as $fn$
begin
  if not exists (select 1 from public.recurring_rules where id = p_rule_id and user_id = auth.uid()) then
    raise exception 'Recurring rule not found';
  end if;
  delete from public.expenses e
  where e.recurring_rule_id = p_rule_id and e.due_date >= current_date
    and not exists (select 1 from public.expense_payments p where p.expense_id = e.id);
  delete from public.income_entries i
  where i.recurring_rule_id = p_rule_id and i.expected_date >= current_date and i.status <> 'received';
end;
$fn$;

create or replace function public.materialize_recurring(p_through date)
returns integer
language plpgsql
security invoker
set search_path = public
as $fn$
declare
  v_rule public.recurring_rules%rowtype;
  v_date date;
  v_count integer := 0;
  v_guard integer;
begin
  for v_rule in
    select * from public.recurring_rules
    where user_id = auth.uid() and enabled = true and start_date <= p_through
  loop
    v_date := v_rule.start_date;
    v_guard := 0;
    while v_date <= least(p_through, coalesce(v_rule.end_date, p_through)) and v_guard < 500 loop
      if v_rule.kind = 'expense' and v_rule.payment_method is not null then
        insert into public.expenses (
          category_id, account_id, card_id, recurring_rule_id, name, amount, payment_method, billing_date, due_date, notes
        )
        select v_rule.category_id, v_rule.account_id, v_rule.card_id, v_rule.id, v_rule.name, v_rule.amount,
          v_rule.payment_method, v_date, v_date, v_rule.notes
        where not exists (
          select 1 from public.expenses e where e.recurring_rule_id = v_rule.id and e.due_date = v_date
        );
        v_count := v_count + 1;
      elsif v_rule.kind = 'income' then
        insert into public.income_entries (
          category_id, account_id, recurring_rule_id, source, expected_amount, expected_date, notes, status
        )
        select v_rule.category_id, v_rule.account_id, v_rule.id, v_rule.name, v_rule.amount, v_date, v_rule.notes, 'expected'
        where not exists (
          select 1 from public.income_entries i where i.recurring_rule_id = v_rule.id and i.expected_date = v_date
        );
        v_count := v_count + 1;
      end if;
      v_date := case v_rule.cadence
        when 'weekly' then v_date + 7
        when 'monthly' then (v_date + interval '1 month')::date
        else (v_date + interval '1 year')::date
      end;
      v_guard := v_guard + 1;
    end loop;
  end loop;
  return v_count;
end;
$fn$;

create or replace view public.expenses_v with (security_invoker = true) as
select
  e.id, e.user_id, e.category_id, e.account_id, e.card_id, e.recurring_rule_id,
  e.name, e.amount, e.payment_method, e.billing_date, e.due_date, e.notes, e.created_at, e.updated_at,
  coalesce(c.name, '') as category_name,
  coalesce(paid.amount_paid, 0)::numeric(14,2) as amount_paid,
  paid.payment_date,
  case
    when coalesce(paid.amount_paid, 0) >= e.amount then 'paid'
    when coalesce(paid.amount_paid, 0) > 0 and coalesce(e.due_date, e.billing_date) < current_date then 'overdue'
    when coalesce(paid.amount_paid, 0) > 0 then 'partial'
    when coalesce(e.due_date, e.billing_date) < current_date then 'overdue'
    else 'pending'
  end as derived_status
from public.expenses e
left join public.categories c on c.id = e.category_id and c.user_id = e.user_id
left join lateral (
  select sum(p.amount) as amount_paid, max(p.payment_date) as payment_date
  from public.expense_payments p
  where p.expense_id = e.id
) paid on true;

create or replace view public.income_v with (security_invoker = true) as
select
  i.*,
  coalesce(c.name, '') as category_name,
  case
    when i.status = 'received' then 'received'
    when i.expected_date < current_date then 'delayed'
    when i.status = 'delayed' then 'delayed'
    else 'expected'
  end as derived_status
from public.income_entries i
left join public.categories c on c.id = i.category_id and c.user_id = i.user_id;

create or replace view public.receivables_v with (security_invoker = true) as
select
  r.id, r.user_id, r.account_id, r.person_name, r.amount_lent, r.date_lent,
  r.expected_repayment_date, r.notes, r.created_at, r.updated_at,
  coalesce(paid.amount_repaid, 0)::numeric(14,2) as amount_repaid,
  greatest(r.amount_lent - coalesce(paid.amount_repaid, 0), 0)::numeric(14,2) as outstanding,
  case
    when coalesce(paid.amount_repaid, 0) >= r.amount_lent then 'repaid'
    when coalesce(paid.amount_repaid, 0) > 0 and r.expected_repayment_date < current_date then 'partial'
    when coalesce(paid.amount_repaid, 0) > 0 then 'partial'
    when r.expected_repayment_date < current_date then 'overdue'
    else 'pending'
  end as derived_status
from public.receivables r
left join lateral (
  select sum(p.amount) as amount_repaid
  from public.receivable_repayments p
  where p.receivable_id = r.id
) paid on true;

create or replace view public.loan_installments_v with (security_invoker = true) as
select
  i.*,
  l.name as loan_name,
  l.lender,
  case
    when i.status = 'foreclosed' then 'foreclosed'
    when i.amount_paid >= i.emi_amount then 'paid'
    when i.amount_paid > 0 and i.due_date < current_date then 'partial'
    when i.amount_paid > 0 then 'partial'
    when i.due_date < current_date then 'overdue'
    else 'upcoming'
  end as derived_status,
  (i.due_date < current_date and i.amount_paid < i.emi_amount and i.status <> 'foreclosed') as is_overdue
from public.loan_installments i
join public.loans l on l.id = i.loan_id and l.user_id = i.user_id;

revoke all on all functions in schema public from public;
grant execute on all functions in schema public to authenticated;
grant execute on function public.username_available(text) to anon;

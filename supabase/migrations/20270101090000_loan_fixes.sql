-- Loans: EMIs run until the loan is repaid, interest is worked out from a yearly rate, and deleting a loan keeps what was
-- paid on it. Safe to run more than once.

alter table public.loans
  -- True when nobody chose an end date, so the EMIs carry on until nothing is owed.
  add column if not exists until_repaid boolean not null default false,
  -- The day a loan with payments was deleted. Its payments stay, because the money left the account.
  add column if not exists removed_on date;

-- Same as the earlier definition, except a deleted loan owes nothing from that day on.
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
  v_removed date;
  v_applied numeric(14,2);
  v_stated numeric(14,2);
  v_stated_on date;
begin
  select original_amount, start_date, foreclosure_date, removed_on, statement_outstanding, statement_on
    into v_original, v_start, v_fore, v_removed, v_stated, v_stated_on
  from public.loans
  where id = p_loan_id and user_id = auth.uid();
  if not found or p_as_of < v_start then
    return 0;
  end if;
  if v_fore <= p_as_of or v_removed <= p_as_of then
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

-- Splits every EMI that has no payment yet into interest and principal, from what is owed now. EMI amounts, due dates and
-- recorded payments stay as they are. Gives back what is still owed after the last EMI, or null when that is not known.
create or replace function public.split_unpaid_emis(p_loan_id uuid)
returns numeric
language plpgsql
security invoker
set search_path = public
as $fn$
declare
  v_loan public.loans%rowtype;
  v_emi public.loan_installments%rowtype;
  v_open numeric(14,2);
  v_interest numeric(14,2);
  v_close numeric(14,2);
begin
  select * into v_loan from public.loans where id = p_loan_id and user_id = auth.uid() and status = 'active';
  if not found then
    return null;
  end if;
  v_open := public.loan_outstanding(p_loan_id, greatest(
    current_date, v_loan.start_date, v_loan.statement_on,
    (select max(payment_date) from public.loan_installment_payments where loan_id = p_loan_id)
  ));
  if v_open is null then
    return null;
  end if;
  for v_emi in
    select * from public.loan_installments
    where loan_id = p_loan_id and status not in ('paid', 'foreclosed') and amount_paid < emi_amount
      -- A loan statement settles the months before the EMI it asks for.
      and (v_loan.statement_due is null or due_date >= date_trunc('month', v_loan.statement_due))
    order by due_date, installment_number
  loop
    if v_emi.amount_paid > 0 then
      -- A part-paid EMI keeps its split. Only the principal left on it still comes off.
      v_open := greatest(v_open - coalesce(
        greatest(v_emi.principal_component - (select sum(principal_applied) from public.loan_installment_payments where installment_id = v_emi.id), 0),
        v_emi.emi_amount - v_emi.amount_paid
      ), 0);
      continue;
    end if;
    v_interest := least(round(v_open * coalesce(v_loan.annual_interest_rate, 0) / 100 / 12, 2), v_emi.emi_amount);
    v_close := greatest(v_open - (v_emi.emi_amount - v_interest), 0);
    update public.loan_installments
    set opening_principal = v_open, interest_component = v_interest, principal_component = v_emi.emi_amount - v_interest, closing_principal = v_close
    where id = v_emi.id;
    v_open := v_close;
  end loop;
  return v_open;
end;
$fn$;

-- Replaces the unpaid EMIs from p_today on with as many as it takes to repay the loan. Only the last one is smaller.
create or replace function public.run_until_repaid(p_loan_id uuid, p_today date)
returns void
language plpgsql
security invoker
set search_path = public
as $fn$
declare
  v_loan public.loans%rowtype;
  v_open numeric(14,2);
  v_interest numeric(14,2);
  v_emi numeric(14,2);
  v_last date;
  v_number integer;
  v_day date;
begin
  select * into v_loan from public.loans where id = p_loan_id and user_id = auth.uid() and status = 'active' for update;
  if not found then
    raise exception 'Active loan not found';
  end if;
  delete from public.loan_installments i
  where i.loan_id = p_loan_id and i.due_date >= p_today
    and not exists (select 1 from public.loan_installment_payments p where p.installment_id = i.id);
  v_open := public.split_unpaid_emis(p_loan_id);
  if v_open is null then
    raise exception 'Choose an end date for this loan';
  end if;
  select max(due_date), coalesce(max(installment_number), 0) into v_last, v_number from public.loan_installments where loan_id = p_loan_id;
  v_day := public.month_day(coalesce((date_trunc('month', v_last) + interval '1 month')::date, v_loan.emi_start_date), v_loan.emi_due_day);
  while v_open > 0 loop
    v_interest := round(v_open * coalesce(v_loan.annual_interest_rate, 0) / 100 / 12, 2);
    if v_interest >= v_loan.emi_amount then
      raise exception 'EMI does not cover interest';
    end if;
    if v_day > (v_loan.emi_start_date + interval '50 years')::date then
      raise exception 'This loan would take more than 50 years to repay';
    end if;
    v_emi := least(v_loan.emi_amount, v_open + v_interest);
    v_number := v_number + 1;
    insert into public.loan_installments (
      user_id, loan_id, installment_number, due_date, opening_principal, principal_component, interest_component, emi_amount, closing_principal, status
    ) values (
      v_loan.user_id, p_loan_id, v_number, v_day, v_open, v_emi - v_interest, v_interest, v_emi, v_open - (v_emi - v_interest), 'upcoming'
    );
    v_open := v_open - (v_emi - v_interest);
    v_day := public.month_day((date_trunc('month', v_day) + interval '1 month')::date, v_loan.emi_due_day);
  end loop;
  update public.loans
  set until_repaid = true,
      end_date = coalesce((select max(due_date) from public.loan_installments where loan_id = p_loan_id), end_date),
      tenure_months = greatest((select count(*) from public.loan_installments where loan_id = p_loan_id), 1)
  where id = p_loan_id;
end;
$fn$;

-- Same as the earlier definition, except it keeps the split into interest and principal.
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
  set emi_amount = v_loan.emi_amount
  where i.loan_id = p_loan_id and i.due_date >= p_today and i.status = 'upcoming' and i.amount_paid = 0
    and (i.emi_amount > v_loan.emi_amount or (i.emi_amount < v_loan.emi_amount and i.due_date < v_last));
  update public.loans
  set end_date = p_end, until_repaid = false, tenure_months = greatest((select count(*) from public.loan_installments where loan_id = p_loan_id), 1)
  where id = p_loan_id;
  perform public.split_unpaid_emis(p_loan_id);
end;
$fn$;

-- Saves a loan with its EMIs. Without an end date they run until it is repaid. A rate of 0 stands for not entered.
create or replace function public.add_loan(
  p_name text, p_lender text, p_amount numeric, p_rate numeric, p_emi numeric, p_first_due date, p_end date, p_today date
) returns uuid
language plpgsql
security invoker
set search_path = public
as $fn$
declare
  v_id uuid;
begin
  if p_amount is null or p_amount <= 0 or p_emi is null or p_emi <= 0 or p_rate is null or p_rate not between 0 and 100 or p_first_due is null then
    raise exception 'Invalid loan terms';
  end if;
  if round(p_amount * p_rate / 100 / 12, 2) >= p_emi then
    raise exception 'EMI does not cover interest';
  end if;
  insert into public.loans (
    name, lender, loan_type, original_amount, annual_interest_rate, start_date, end_date, tenure_months, emi_amount, emi_start_date, emi_due_day
  ) values (
    p_name, p_lender, 'other', p_amount, p_rate, p_first_due, p_first_due, 1, p_emi, p_first_due, extract(day from p_first_due)::integer
  ) returning id into v_id;
  if p_end is null then
    perform public.run_until_repaid(v_id, p_today);
  else
    perform public.set_loan_end(v_id, p_end, p_today);
  end if;
  return v_id;
end;
$fn$;

-- Changes a loan. A new EMI or rate applies to unpaid EMIs from p_today on, never to payments already recorded.
-- An empty end date makes the EMIs run until the loan is repaid.
create or replace function public.change_loan(
  p_loan_id uuid, p_name text, p_lender text, p_emi numeric, p_rate numeric, p_end date, p_today date
) returns void
language plpgsql
security invoker
set search_path = public
as $fn$
declare
  v_loan public.loans%rowtype;
  v_terms boolean;
begin
  select * into v_loan from public.loans where id = p_loan_id and user_id = auth.uid() and removed_on is null for update;
  if not found then
    raise exception 'Active loan not found';
  end if;
  if p_emi is null or p_emi <= 0 or p_rate is null or p_rate not between 0 and 100 then
    raise exception 'Invalid loan terms';
  end if;
  update public.loans set name = p_name, lender = p_lender where id = p_loan_id;
  if v_loan.status <> 'active' then
    return;
  end if;
  v_terms := p_emi <> v_loan.emi_amount or p_rate <> coalesce(v_loan.annual_interest_rate, 0);
  if not v_terms and p_end is not distinct from v_loan.end_date then
    return;
  end if;
  if v_terms and round(coalesce(public.loan_outstanding(p_loan_id, greatest(current_date, v_loan.start_date)), 0) * p_rate / 100 / 12, 2) >= p_emi then
    raise exception 'EMI does not cover interest';
  end if;
  update public.loans set emi_amount = p_emi, annual_interest_rate = p_rate where id = p_loan_id;
  if p_emi <> v_loan.emi_amount then
    update public.loan_installments
    set emi_amount = p_emi
    where loan_id = p_loan_id and due_date >= p_today and status = 'upcoming' and amount_paid = 0;
  end if;
  if p_end is null or (v_loan.until_repaid and p_end = v_loan.end_date) then
    perform public.run_until_repaid(p_loan_id, p_today);
  elsif p_end <> v_loan.end_date then
    perform public.set_loan_end(p_loan_id, p_end, p_today);
  else
    perform public.split_unpaid_emis(p_loan_id);
  end if;
end;
$fn$;

-- Deletes a loan. One with payments is only taken out of sight: its unpaid EMIs go, and the payments stay, so that past
-- balances do not change.
create or replace function public.delete_loan(p_loan_id uuid, p_today date)
returns void
language plpgsql
security invoker
set search_path = public
as $fn$
begin
  perform 1 from public.loans where id = p_loan_id and user_id = auth.uid() and removed_on is null for update;
  if not found then
    raise exception 'Active loan not found';
  end if;
  if not exists (select 1 from public.loan_installment_payments where loan_id = p_loan_id) then
    delete from public.loans where id = p_loan_id;
    return;
  end if;
  delete from public.family_shares where loan_id = p_loan_id;
  delete from public.loan_installments i
  where i.loan_id = p_loan_id
    and not exists (select 1 from public.loan_installment_payments p where p.installment_id = i.id);
  -- Nothing more is due on a part-paid EMI.
  update public.loan_installments i
  set emi_amount = i.amount_paid, status = 'paid'
  where i.loan_id = p_loan_id and i.status <> 'foreclosed' and i.amount_paid < i.emi_amount;
  update public.loans
  set removed_on = p_today, status = case when status = 'active' then 'completed' else status end
  where id = p_loan_id;
end;
$fn$;

-- An app page left open from before this change still deletes loans directly. That may not take payments along.
-- Deleting a whole account is not done as the signed-in person, so it still removes everything.
create or replace function public.keep_loan_payments()
returns trigger
language plpgsql
security invoker
set search_path = public
as $fn$
begin
  if current_user in ('anon', 'authenticated') and exists (select 1 from public.loan_installment_payments where loan_id = old.id) then
    raise exception 'This loan has recorded payments';
  end if;
  return old;
end;
$fn$;
drop trigger if exists loans_keep_payments on public.loans;
create trigger loans_keep_payments before delete on public.loans
for each row execute function public.keep_loan_payments();

-- Same as the earlier definition, except it does nothing when nobody is signed in. The sign-in service deletes whole accounts
-- that way and has no access to these tables, so deleting an account failed for anyone who had recorded an EMI payment.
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
  if old.installment_id is null or auth.uid() is null then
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

-- Same as the earlier definition, except it leaves out deleted loans.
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
  where l.user_id = auth.uid() and l.removed_on is null;
  return v_result;
end;
$fn$;

-- Same as the earlier definition, except it splits the new EMIs into interest and principal.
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
      until_repaid = false,
      end_date = (select max(due_date) from public.loan_installments where loan_id = p_loan_id),
      tenure_months = (select count(*) from public.loan_installments where loan_id = p_loan_id)
  where id = p_loan_id;
  perform public.split_unpaid_emis(p_loan_id);
end;
$fn$;

-- Loans saved without an end date got 12 EMIs, with everything still owed in the last one. Those now run until repaid.
-- Only EMIs due from today on change. Loans with a rate, an uploaded statement or a chosen end date do not have the problem.
do $do$
declare
  v_was text := coalesce(current_setting('request.jwt.claim.sub', true), '');
  v_loan record;
begin
  for v_loan in
    select l.id, l.user_id
    from public.loans l
    join lateral (
      select i.* from public.loan_installments i where i.loan_id = l.id order by i.due_date desc, i.installment_number desc limit 1
    ) last on true
    where l.status = 'active' and not l.until_repaid and l.original_amount is not null and coalesce(l.annual_interest_rate, 0) = 0 and l.statement_on is null
      and last.status = 'upcoming' and last.amount_paid = 0 and last.due_date >= current_date and last.emi_amount > l.emi_amount
      and last.emi_amount > coalesce((
        select max(i.emi_amount) from public.loan_installments i where i.loan_id = l.id and i.id <> last.id
      ), 0)
      and not exists (select 1 from public.loan_installment_payments p where p.installment_id = last.id)
  loop
    -- The functions above only work on the loans of the person they run for.
    perform set_config('request.jwt.claim.sub', v_loan.user_id::text, true);
    begin
      perform public.run_until_repaid(v_loan.id, current_date);
    exception when raise_exception then
      raise notice 'Loan % would take more than 50 years to repay, so it was left as it is', v_loan.id;
    end;
  end loop;
  perform set_config('request.jwt.claim.sub', v_was, true);
end;
$do$;

revoke all on function public.split_unpaid_emis(uuid), public.run_until_repaid(uuid, date), public.keep_loan_payments(),
  public.add_loan(text, text, numeric, numeric, numeric, date, date, date),
  public.change_loan(uuid, text, text, numeric, numeric, date, date), public.delete_loan(uuid, date) from public, anon;
grant execute on function public.split_unpaid_emis(uuid), public.run_until_repaid(uuid, date),
  public.add_loan(text, text, numeric, numeric, numeric, date, date, date),
  public.change_loan(uuid, text, text, numeric, numeric, date, date), public.delete_loan(uuid, date) to authenticated;

notify pgrst, 'reload schema';

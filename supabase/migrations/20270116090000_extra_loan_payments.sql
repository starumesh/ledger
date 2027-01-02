-- Extra loan payments, closing a loan early, and taking either of them back.
-- The publish workflow runs this. By hand, paste it into the Supabase SQL editor after every earlier file. Running it twice
-- is harmless. No saved loan, EMI or payment is changed.

do $$
begin
  if to_regprocedure('public.change_loan(uuid, text, text, numeric, numeric, date, date, text, uuid)') is null
    or to_regprocedure('public.item_insights(date, date, date, text[])') is null then
    raise exception using message = 'Run every earlier file up to 20270114090000_item_insights.sql before this one';
  end if;
end $$;

-- The day a loan was closed early. foreclosure_date is left empty, because the reports leave out every EMI due from that day
-- on, and so also one that was paid before the loan was closed.
alter table public.loans add column if not exists closed_on date;
-- What the loan's terms were before and after an extra payment, or which EMIs were part paid when it was closed.
alter table public.loan_installment_payments add column if not exists terms jsonb;

-- Nothing in the app used these. They also replaced EMIs that were already late.
drop function if exists public.prepay_loan(uuid, numeric, date, uuid);
drop function if exists public.foreclose_loan(uuid, numeric, date, uuid);

-- Same as the earlier definition, except a loan closed early owes nothing from that day on.
create or replace function public.loan_outstanding(p_loan_id uuid, p_as_of date)
returns numeric
language plpgsql
stable
security invoker
set search_path = public
as $fn$
declare
  v_loan public.loans%rowtype;
  v_applied numeric(14,2);
begin
  select * into v_loan from public.loans where id = p_loan_id and user_id = auth.uid();
  if not found or p_as_of < v_loan.start_date then
    return 0;
  end if;
  if v_loan.foreclosure_date <= p_as_of or v_loan.removed_on <= p_as_of or v_loan.closed_on <= p_as_of then
    return 0;
  end if;
  -- From the statement's date on, the lender's figure replaces the worked-out one.
  if v_loan.statement_outstanding is not null and p_as_of >= v_loan.statement_on then
    select coalesce(sum(principal_applied), 0) into v_applied
    from public.loan_installment_payments
    where loan_id = p_loan_id and user_id = auth.uid() and payment_date > v_loan.statement_on and payment_date <= p_as_of;
    return round(greatest(v_loan.statement_outstanding - v_applied, 0), 2);
  end if;
  if v_loan.original_amount is null then
    return null;
  end if;
  select coalesce(sum(principal_applied), 0) into v_applied
  from public.loan_installment_payments
  where loan_id = p_loan_id and user_id = auth.uid() and payment_date <= p_as_of;
  return round(greatest(v_loan.original_amount - v_applied, 0), 2);
end;
$fn$;

-- Same as the earlier definition, except a loan closed early owes nothing from that day on.
create or replace function public.family_loan_left(p_loan uuid, p_as_of date)
returns numeric
language sql
stable
security definer
set search_path = public, pg_temp
as $fn$
  select case
    when p_as_of < l.start_date or l.foreclosure_date <= p_as_of or l.closed_on <= p_as_of then 0
    when l.statement_outstanding is not null and p_as_of >= l.statement_on then greatest(l.statement_outstanding - coalesce((
      select sum(p.principal_applied) from public.loan_installment_payments p where p.loan_id = l.id and p.payment_date > l.statement_on and p.payment_date <= p_as_of
    ), 0), 0)
    else greatest(l.original_amount - coalesce((
      select sum(p.principal_applied) from public.loan_installment_payments p where p.loan_id = l.id and p.payment_date <= p_as_of
    ), 0), 0)
  end
  from public.loans l where l.id = p_loan;
$fn$;

-- What is owed once everything recorded so far has been counted.
create or replace function public.loan_left_now(p_loan_id uuid, p_today date)
returns numeric
language sql
stable
security invoker
set search_path = public
as $fn$
  select public.loan_outstanding(p_loan_id, greatest(
    current_date, p_today, (select max(payment_date) from public.loan_installment_payments where loan_id = p_loan_id)
  ));
$fn$;

-- Records an extra payment, all of it off the principal, and sets the EMI and end date the loan has from then on.
-- src/domain/loanExtra.ts works those out. Without an end date the EMIs run until the loan is repaid.
-- The app picks p_id, so trying again does not pay twice.
create or replace function public.pay_loan_extra(
  p_id uuid, p_loan_id uuid, p_amount numeric, p_date date, p_account_id uuid, p_emi numeric, p_end date, p_today date
) returns void
language plpgsql
security invoker
set search_path = public
as $fn$
declare
  v_loan public.loans%rowtype;
  v_left numeric(14,2);
begin
  if p_amount is null or p_amount <= 0 then
    raise exception 'Payment must be positive';
  end if;
  if p_date is null or p_date > p_today then
    raise exception 'Choose a date up to today';
  end if;
  select * into v_loan from public.loans where id = p_loan_id and user_id = auth.uid() and removed_on is null for update;
  if exists (select 1 from public.loan_installment_payments where id = p_id and user_id = auth.uid()) then
    return;
  end if;
  if v_loan.id is null or v_loan.status <> 'active' then
    raise exception 'Active loan not found';
  end if;
  if p_date < v_loan.start_date then
    raise exception 'This is before the loan starts';
  end if;
  if p_date <= v_loan.statement_on then
    raise exception 'The loan statement already counts this';
  end if;
  if exists (
    select 1 from public.loan_installments
    where loan_id = p_loan_id and status <> 'foreclosed' and amount_paid > 0 and amount_paid < emi_amount
      and (v_loan.statement_due is null or due_date >= date_trunc('month', v_loan.statement_due))
  ) then
    raise exception 'Clear the partial installment before prepaying';
  end if;
  v_left := public.loan_left_now(p_loan_id, p_today);
  if v_left is null then
    raise exception 'What is left on this loan is not known';
  end if;
  if p_amount >= v_left then
    raise exception 'This pays off the whole loan';
  end if;
  insert into public.loan_installment_payments (id, loan_id, installment_id, account_id, amount, interest_applied, principal_applied, payment_date, kind)
  values (p_id, p_loan_id, null, p_account_id, p_amount, 0, p_amount, p_date, 'prepayment');
  perform public.change_loan(p_loan_id, v_loan.name, v_loan.lender, p_emi, coalesce(v_loan.annual_interest_rate, 0), p_end, p_today);
  perform public.fit_unpaid_emis(p_loan_id);
  update public.loan_installment_payments p
  set terms = jsonb_build_object(
    'emi', v_loan.emi_amount, 'end', v_loan.end_date, 'untilRepaid', v_loan.until_repaid, 'newEmi', l.emi_amount, 'newEnd', l.end_date
  )
  from public.loans l where p.id = p_id and l.id = p_loan_id;
end;
$fn$;

-- Splits the unpaid EMIs again. Late EMIs are kept as they were when a schedule changes, so after an extra payment they can
-- come to more than is owed. Those that run until the loan is repaid are then cut to what is left.
create or replace function public.fit_unpaid_emis(p_loan_id uuid)
returns void
language plpgsql
security invoker
set search_path = public
as $fn$
begin
  perform public.split_unpaid_emis(p_loan_id);
  if not (select until_repaid from public.loans where id = p_loan_id and user_id = auth.uid()) then
    return;
  end if;
  delete from public.loan_installments i
  where i.loan_id = p_loan_id and i.status = 'upcoming' and i.amount_paid = 0 and i.opening_principal = 0
    and not exists (select 1 from public.loan_installment_payments p where p.installment_id = i.id);
  update public.loan_installments
  set emi_amount = opening_principal + interest_component, principal_component = opening_principal, closing_principal = 0
  where loan_id = p_loan_id and status = 'upcoming' and amount_paid = 0 and opening_principal + interest_component < emi_amount;
  update public.loans
  set end_date = coalesce((select max(due_date) from public.loan_installments where loan_id = p_loan_id), end_date),
      tenure_months = greatest((select count(*) from public.loan_installments where loan_id = p_loan_id), 1)
  where id = p_loan_id;
end;
$fn$;

-- Closes a loan with one last payment. What it is above the principal left counts as interest. It can also be less, because
-- the lender's figure decides. The EMIs still to come are kept out of sight, so that taking the payment back restores them.
create or replace function public.close_loan(
  p_id uuid, p_loan_id uuid, p_amount numeric, p_date date, p_account_id uuid, p_today date
) returns void
language plpgsql
security invoker
set search_path = public
as $fn$
declare
  v_loan public.loans%rowtype;
  v_principal numeric(14,2);
begin
  if p_amount is null or p_amount <= 0 then
    raise exception 'Payment must be positive';
  end if;
  if p_date is null or p_date > p_today then
    raise exception 'Choose a date up to today';
  end if;
  select * into v_loan from public.loans where id = p_loan_id and user_id = auth.uid() and removed_on is null for update;
  if exists (select 1 from public.loan_installment_payments where id = p_id and user_id = auth.uid()) then
    return;
  end if;
  if v_loan.id is null or v_loan.status <> 'active' then
    raise exception 'Active loan not found';
  end if;
  if p_date < v_loan.start_date then
    raise exception 'This is before the loan starts';
  end if;
  if p_date < (select max(payment_date) from public.loan_installment_payments where loan_id = p_loan_id) then
    raise exception 'This is before the last payment on the loan';
  end if;
  v_principal := least(p_amount, coalesce(public.loan_left_now(p_loan_id, p_today), p_amount));
  insert into public.loan_installment_payments (id, loan_id, installment_id, account_id, amount, interest_applied, principal_applied, payment_date, kind, terms)
  values (p_id, p_loan_id, null, p_account_id, p_amount, p_amount - v_principal, v_principal, p_date, 'foreclosure', jsonb_build_object('partPaid', (
    select coalesce(jsonb_agg(jsonb_build_object('number', i.installment_number, 'emi', i.emi_amount)), '[]'::jsonb)
    from public.loan_installments i
    where i.loan_id = p_loan_id and i.status <> 'foreclosed' and i.amount_paid > 0 and i.amount_paid < i.emi_amount
  )));
  -- Nothing more is due on a part-paid EMI, and what was paid on it still counts.
  update public.loan_installments
  set emi_amount = amount_paid, status = 'paid'
  where loan_id = p_loan_id and status <> 'foreclosed' and amount_paid > 0 and amount_paid < emi_amount;
  update public.loan_installments
  set status = 'foreclosed'
  where loan_id = p_loan_id and status <> 'paid' and amount_paid < emi_amount;
  update public.loans set status = 'foreclosed', closed_on = p_date where id = p_loan_id;
end;
$fn$;

-- Takes back an extra payment or the one that closed a loan. The amount is owed again, and the EMIs go back to what they
-- were. If the loan's terms were changed since, those are kept and the EMIs are worked out from them.
create or replace function public.remove_loan_payment(p_id uuid, p_today date)
returns void
language plpgsql
security invoker
set search_path = public
as $fn$
declare
  v_payment public.loan_installment_payments%rowtype;
  v_loan public.loans%rowtype;
  v_emi numeric(14,2);
  v_end date;
  v_until boolean;
begin
  -- The loan is locked before its payment, in the same order as when one is recorded.
  select l.* into v_loan from public.loans l
  where l.user_id = auth.uid() and l.id = (select p.loan_id from public.loan_installment_payments p where p.id = p_id and p.user_id = auth.uid())
  for update;
  select * into v_payment from public.loan_installment_payments where id = p_id and user_id = auth.uid() and kind in ('prepayment', 'foreclosure') for update;
  if not found then
    raise exception 'Loan payment not found';
  end if;
  if v_payment.kind = 'prepayment' and v_loan.closed_on is not null and v_loan.removed_on is null then
    raise exception 'Take back the payment that closed this loan first';
  end if;
  delete from public.loan_installment_payments where id = p_id;
  -- A deleted loan stays deleted.
  if v_loan.removed_on is not null then
    return;
  end if;
  if v_payment.kind = 'foreclosure' then
    update public.loan_installments set status = 'upcoming' where loan_id = v_loan.id and status = 'foreclosed';
    update public.loan_installments i
    set emi_amount = (was ->> 'emi')::numeric, status = 'partial'
    from jsonb_array_elements(coalesce(v_payment.terms -> 'partPaid', '[]'::jsonb)) was
    where i.loan_id = v_loan.id and i.installment_number = (was ->> 'number')::integer;
    update public.loans set status = 'active', closed_on = null where id = v_loan.id;
    return;
  end if;
  v_emi := v_loan.emi_amount;
  v_end := v_loan.end_date;
  v_until := v_loan.until_repaid;
  if v_loan.emi_amount = (v_payment.terms ->> 'newEmi')::numeric and v_loan.end_date = (v_payment.terms ->> 'newEnd')::date then
    v_emi := (v_payment.terms ->> 'emi')::numeric;
    v_end := (v_payment.terms ->> 'end')::date;
    v_until := (v_payment.terms ->> 'untilRepaid')::boolean;
  end if;
  update public.loans set status = 'active', until_repaid = v_until where id = v_loan.id;
  perform public.change_loan(v_loan.id, v_loan.name, v_loan.lender, v_emi, coalesce(v_loan.annual_interest_rate, 0), case when v_until then null else v_end end, p_today);
  perform public.fit_unpaid_emis(v_loan.id);
end;
$fn$;

-- Family already counts these payments under what was spent, but left them out of the list as if they were part of an EMI.
-- The function is long, so only these parts of it change. Without them the list stays as it was.
do $do$
declare
  v_code text := pg_get_functiondef('public.family_ledger(date)'::regprocedure);
  v_name text := $a$'emi-pay', l.name || ' EMI', ''$a$;
  v_part text := $a$not (m.kind = 'emi-pay' and m.known)$a$;
begin
  if position(v_name in v_code) = 0 or position(v_part in v_code) = 0 then
    raise notice 'family_ledger was not changed';
    return;
  end if;
  v_code := replace(v_code, v_name, $a$'emi-pay', l.name || case p.kind when 'prepayment' then ' extra payment' when 'foreclosure' then ' closing payment' else ' EMI' end, ''$a$);
  v_code := replace(v_code, v_part, $a$not (m.kind = 'emi-pay' and m.known and exists (select 1 from public.loan_installment_payments p where p.id = m.id and p.installment_id is not null))$a$);
  execute v_code;
end;
$do$;

revoke all on function public.loan_left_now(uuid, date), public.fit_unpaid_emis(uuid),
  public.pay_loan_extra(uuid, uuid, numeric, date, uuid, numeric, date, date),
  public.close_loan(uuid, uuid, numeric, date, uuid, date), public.remove_loan_payment(uuid, date) from public, anon;
grant execute on function public.loan_left_now(uuid, date), public.fit_unpaid_emis(uuid),
  public.pay_loan_extra(uuid, uuid, numeric, date, uuid, numeric, date, date),
  public.close_loan(uuid, uuid, numeric, date, uuid, date), public.remove_loan_payment(uuid, date) to authenticated;

notify pgrst, 'reload schema';

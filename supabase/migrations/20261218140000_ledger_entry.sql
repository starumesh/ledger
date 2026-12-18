-- Ledger entry kinds and month-end day clamping. Tables stay separate.

alter table public.expenses add column if not exists ledger_kind text;
alter table public.income_entries add column if not exists ledger_kind text;
alter table public.card_statements add column if not exists reference text;

alter table public.credit_cards alter column bank drop not null;
alter table public.credit_cards alter column billing_day drop not null;
alter table public.credit_cards alter column due_day drop not null;
alter table public.credit_cards alter column credit_limit set default 0;

alter table public.loans alter column original_amount drop not null;
alter table public.loans alter column annual_interest_rate drop not null;
alter table public.loan_installments alter column opening_principal drop not null;
alter table public.loan_installments alter column principal_component drop not null;
alter table public.loan_installments alter column interest_component drop not null;
alter table public.loan_installments alter column closing_principal drop not null;

do $$
declare
  r record;
begin
  for r in
    select conrelid::regclass as tbl, conname
    from pg_constraint
    where contype = 'c'
      and connamespace = 'public'::regnamespace
      and pg_get_constraintdef(oid) like '%28%'
      and conrelid in ('public.credit_cards'::regclass, 'public.loans'::regclass)
  loop
    execute format('alter table %s drop constraint %I', r.tbl, r.conname);
  end loop;
end $$;

alter table public.credit_cards drop constraint if exists credit_cards_billing_day_check;
alter table public.credit_cards drop constraint if exists credit_cards_due_day_check;
alter table public.credit_cards
  add constraint credit_cards_billing_day_check check (billing_day is null or billing_day between 1 and 31),
  add constraint credit_cards_due_day_check check (due_day is null or due_day between 1 and 31);

alter table public.loans drop constraint if exists loans_emi_due_day_check;
alter table public.loans drop constraint if exists loans_original_amount_check;
alter table public.loans
  add constraint loans_emi_due_day_check check (emi_due_day between 1 and 31),
  add constraint loans_original_amount_check check (original_amount is null or original_amount > 0);

create or replace function public.month_day(p_month date, p_day integer)
returns date
language plpgsql
immutable
as $fn$
declare
  v_last integer;
  v_day integer;
begin
  v_last := extract(day from (date_trunc('month', p_month) + interval '1 month - 1 day')::date);
  v_day := least(greatest(coalesce(p_day, 1), 1), v_last);
  return (date_trunc('month', p_month)::date + (v_day - 1));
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
  v_nominal integer;
  i integer;
begin
  if p_principal <= 0 or p_months < 1 then
    return 0;
  end if;
  v_nominal := extract(day from p_first_due);
  v_open := round(p_principal, 2);
  for i in 0..(p_months - 1) loop
    exit when v_open <= 0;
    v_interest := round(v_open * coalesce(p_rate, 0) / 100 / 12, 2);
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
      public.month_day((date_trunc('month', p_first_due) + make_interval(months => i))::date, v_nominal),
      v_open, v_principal, v_interest, v_row_emi, v_close, 'upcoming'
    );
    v_open := v_close;
    v_count := v_count + 1;
  end loop;
  return v_count;
end;
$fn$;

create or replace function public.build_obligation_installments(
  p_loan_id uuid,
  p_emi numeric,
  p_months integer,
  p_first_due date
) returns integer
language plpgsql
security invoker
set search_path = public
as $fn$
declare
  v_nominal integer := extract(day from p_first_due);
  i integer;
begin
  if p_months < 1 or p_emi <= 0 then
    return 0;
  end if;
  for i in 0..(p_months - 1) loop
    insert into public.loan_installments (
      loan_id, installment_number, due_date, opening_principal, principal_component,
      interest_component, emi_amount, closing_principal, status
    ) values (
      p_loan_id,
      i + 1,
      public.month_day((date_trunc('month', p_first_due) + make_interval(months => i))::date, v_nominal),
      null, null, null, round(p_emi, 2), null, 'upcoming'
    );
  end loop;
  return p_months;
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
  v_day := extract(day from p_first_due)::integer;
  if v_day < 1 or v_day > 31 then
    raise exception 'EMI due day must be between 1 and 31';
  end if;
  insert into public.loans (
    name, lender, loan_account, loan_type, original_amount, annual_interest_rate,
    start_date, end_date, tenure_months, emi_amount, emi_start_date, emi_due_day, status
  ) values (
    p_name, p_lender, nullif(trim(p_loan_account), ''), p_loan_type, p_original, p_rate,
    p_start, p_first_due, p_tenure, p_emi, p_first_due, v_day, 'active'
  ) returning id into v_id;
  if p_original is null then
    perform public.build_obligation_installments(v_id, p_emi, p_tenure, p_first_due);
  else
    perform public.build_installments(v_id, p_original, coalesce(p_rate, 0), p_emi, p_tenure, p_first_due, 1);
  end if;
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
  if v_original is null then
    return null;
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

drop view if exists public.expenses_v;
create view public.expenses_v with (security_invoker = true) as
select
  e.id, e.user_id, e.category_id, e.account_id, e.card_id, e.recurring_rule_id, e.ledger_kind,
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

grant execute on function public.month_day(date, integer) to authenticated;
grant execute on function public.build_obligation_installments(uuid, numeric, integer, date) to authenticated;

-- The last 4 digits of a card, account or loan, to tell apart two with the same name.
-- Paste this into the Supabase SQL editor after 20270102090000_coming_up.sql. Running it twice is harmless.
-- It adds one empty column to three tables. No saved entry is changed.

do $$
begin
  if to_regclass('public.planned_expenses') is null then
    raise exception 'Run 20270102090000_coming_up.sql before this file';
  end if;
end $$;

-- Only ever 4 digits, so that a whole card or account number cannot be stored here.
alter table public.financial_accounts add column if not exists last_four text check (last_four ~ '^[0-9]{4}$');
alter table public.credit_cards add column if not exists last_four text check (last_four ~ '^[0-9]{4}$');
alter table public.loans add column if not exists last_four text check (last_four ~ '^[0-9]{4}$');

-- The functions below are the same as their earlier definitions, except that they also give the last 4 digits.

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
    'lastFour', c.last_four,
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
    'lastFour', l.last_four,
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

create or replace function public.account_rows()
returns jsonb
language sql
stable
security invoker
set search_path = public
as $fn$
  select coalesce(jsonb_agg(jsonb_build_object(
    'id', id, 'name', name, 'kind', kind, 'opening_balance', opening_balance, 'opening_on', opening_on, 'enabled', enabled, 'last_four', last_four
  ) order by name), '[]'::jsonb)
  from public.financial_accounts where user_id = auth.uid();
$fn$;

create or replace function public.unpaid_emi_rows(p_through date)
returns jsonb
language sql
stable
security invoker
set search_path = public
as $fn$
  select jsonb_build_object(
    'emis', (
      select coalesce(jsonb_agg(jsonb_build_object(
        'id', i.id, 'loan_id', i.loan_id, 'loan_name', i.loan_name, 'due_date', i.due_date, 'emi_amount', i.emi_amount, 'amount_paid', i.amount_paid, 'payment_date', i.payment_date
      ) order by i.id), '[]'::jsonb)
      from public.loan_installments_v i
      where i.user_id = auth.uid() and i.due_date <= p_through and i.derived_status not in ('paid', 'foreclosed')
    ),
    'loans', (
      select coalesce(jsonb_agg(jsonb_build_object('id', l.id, 'status', l.status, 'statement_due', l.statement_due, 'last_four', l.last_four)), '[]'::jsonb)
      from public.loans l where l.user_id = auth.uid()
    )
  );
$fn$;

create or replace function public.reminder_activity(p_today date, p_through date)
returns jsonb
language sql
stable
security invoker
set search_path = public
as $fn$
  select jsonb_build_object(
    'widgets', (select widgets from public.dashboard_preferences where user_id = auth.uid()),
    'cards', (select coalesce(jsonb_agg(jsonb_build_object('id', id, 'name', name, 'lastFour', last_four)), '[]'::jsonb) from public.credit_cards where user_id = auth.uid()),
    'card_activity', public.card_activity(null, p_today),
    'uploads', public.statement_upload_rows(),
    'unpaid', public.unpaid_emi_rows(p_through)
  );
$fn$;

-- Adds a loan together with its last 4 digits. The function without them stays for app pages left open from before.
create or replace function public.add_loan(
  p_name text, p_lender text, p_amount numeric, p_rate numeric, p_emi numeric, p_first_due date, p_end date, p_today date, p_last_four text
) returns uuid
language plpgsql
security invoker
set search_path = public
as $fn$
declare
  v_id uuid := public.add_loan(p_name, p_lender, p_amount, p_rate, p_emi, p_first_due, p_end, p_today);
begin
  update public.loans set last_four = p_last_four where id = v_id;
  return v_id;
end;
$fn$;

create or replace function public.change_loan(
  p_loan_id uuid, p_name text, p_lender text, p_emi numeric, p_rate numeric, p_end date, p_today date, p_last_four text
) returns void
language plpgsql
security invoker
set search_path = public
as $fn$
begin
  perform public.change_loan(p_loan_id, p_name, p_lender, p_emi, p_rate, p_end, p_today);
  update public.loans set last_four = p_last_four where id = p_loan_id;
end;
$fn$;

revoke all on function public.add_loan(text, text, numeric, numeric, numeric, date, date, date, text),
  public.change_loan(uuid, text, text, numeric, numeric, date, date, text) from public, anon;
grant execute on function public.add_loan(text, text, numeric, numeric, numeric, date, date, date, text),
  public.change_loan(uuid, text, text, numeric, numeric, date, date, text) to authenticated;

notify pgrst, 'reload schema';

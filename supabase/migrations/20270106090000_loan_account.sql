-- The account a loan is paid from, so that its EMIs start with that account.
-- Paste this into the Supabase SQL editor after 20270105090000_card_emis.sql. Running it twice is harmless.
-- It adds one empty column. No saved entry is changed.

alter table public.loans add column if not exists account_id uuid;
alter table public.loans drop constraint if exists loans_account_user_fk;
alter table public.loans add constraint loans_account_user_fk
  foreign key (account_id, user_id) references public.financial_accounts (id, user_id) on delete set null (account_id);

-- Same as the earlier definition, except that it also gives the account.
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
    'accountId', l.account_id,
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

-- Adds or changes a loan together with its account. The functions without it stay for app pages left open from before.
create or replace function public.add_loan(
  p_name text, p_lender text, p_amount numeric, p_rate numeric, p_emi numeric, p_first_due date, p_end date, p_today date, p_last_four text, p_account_id uuid
) returns uuid
language plpgsql
security invoker
set search_path = public
as $fn$
declare
  v_id uuid := public.add_loan(p_name, p_lender, p_amount, p_rate, p_emi, p_first_due, p_end, p_today, p_last_four);
begin
  update public.loans set account_id = p_account_id where id = v_id;
  return v_id;
end;
$fn$;

create or replace function public.change_loan(
  p_loan_id uuid, p_name text, p_lender text, p_emi numeric, p_rate numeric, p_end date, p_today date, p_last_four text, p_account_id uuid
) returns void
language plpgsql
security invoker
set search_path = public
as $fn$
begin
  perform public.change_loan(p_loan_id, p_name, p_lender, p_emi, p_rate, p_end, p_today, p_last_four);
  update public.loans set account_id = p_account_id where id = p_loan_id;
end;
$fn$;

revoke all on function public.add_loan(text, text, numeric, numeric, numeric, date, date, date, text, uuid),
  public.change_loan(uuid, text, text, numeric, numeric, date, date, text, uuid) from public, anon;
grant execute on function public.add_loan(text, text, numeric, numeric, numeric, date, date, date, text, uuid),
  public.change_loan(uuid, text, text, numeric, numeric, date, date, text, uuid) to authenticated;

notify pgrst, 'reload schema';

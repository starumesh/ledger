create table if not exists public.month_opening_balances (
  user_id uuid not null default auth.uid() references public.profiles (id) on delete cascade,
  month_start date not null check (extract(day from month_start) = 1),
  opening_balance numeric(14,2) not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (user_id, month_start)
);

alter table public.month_opening_balances enable row level security;
alter table public.month_opening_balances force row level security;
drop policy if exists month_opening_balances_select on public.month_opening_balances;
drop policy if exists month_opening_balances_insert on public.month_opening_balances;
drop policy if exists month_opening_balances_update on public.month_opening_balances;
drop policy if exists month_opening_balances_delete on public.month_opening_balances;
create policy month_opening_balances_select on public.month_opening_balances
  for select to authenticated using (user_id = auth.uid());
create policy month_opening_balances_insert on public.month_opening_balances
  for insert to authenticated with check (user_id = auth.uid());
create policy month_opening_balances_update on public.month_opening_balances
  for update to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());
create policy month_opening_balances_delete on public.month_opening_balances
  for delete to authenticated using (user_id = auth.uid());
grant select, insert, update, delete on public.month_opening_balances to authenticated;

drop trigger if exists month_opening_balances_touch on public.month_opening_balances;
create trigger month_opening_balances_touch before update on public.month_opening_balances
for each row execute function public.touch_updated_at();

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
  return round(total, 2);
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
  v_month date;
  v_opening numeric(14,2);
begin
  select month_start, opening_balance into v_month, v_opening
  from public.month_opening_balances
  where user_id = auth.uid() and month_start <= p_as_of
  order by month_start desc
  limit 1;
  if not found then
    return public.cash_position_base(p_as_of);
  end if;
  return round(v_opening + public.cash_position_base(p_as_of) - public.cash_position_base(v_month - 1), 2);
end;
$fn$;

revoke all on function public.cash_position_base(date) from public, anon;
grant execute on function public.cash_position_base(date) to authenticated;
grant execute on function public.cash_position(date) to authenticated;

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
  v_opening numeric(14,2);
  v_income numeric(14,2);
  v_late_expenses numeric(14,2);
  v_late_emis numeric(14,2);
  v_late_card numeric(14,2);
  v_lending numeric(14,2);
  v_repayments numeric(14,2);
  v_closing numeric(14,2);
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

  select coalesce(sum(greatest(s.total_due - paid.amount, 0)), 0)
  into v_card_dues
  from public.card_statements s
  cross join lateral (
    select coalesce(sum(p.amount), 0) as amount from public.card_statement_payments p
    where p.statement_id = s.id and p.payment_date < p_start
  ) paid
  where s.user_id = auth.uid() and s.due_date between p_start and p_end;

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
  v_closing := round(
    v_opening + v_income - v_cash_expenses - v_late_expenses - v_emis - v_late_emis
    - v_card_dues - v_late_card - v_lending + v_repayments, 2
  );

  v_projection := jsonb_set(v_projection, '{opening}', to_jsonb(public.money_text(v_opening)));
  v_projection := jsonb_set(v_projection, '{cashExpenses}', to_jsonb(public.money_text(v_cash_expenses)));
  v_projection := jsonb_set(v_projection, '{emis}', to_jsonb(public.money_text(v_emis)));
  v_projection := jsonb_set(v_projection, '{cardDues}', to_jsonb(public.money_text(v_card_dues)));
  v_projection := jsonb_set(v_projection, '{closing}', to_jsonb(public.money_text(v_closing)));
  p_report := jsonb_set(p_report, '{openingBalance}', to_jsonb(public.money_text(v_opening)));
  return jsonb_set(p_report, '{projection}', v_projection);
end;
$fn$;

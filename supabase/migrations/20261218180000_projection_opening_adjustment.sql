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
    select coalesce(sum(p.amount), 0) as amount
    from public.expense_payments p
    where p.expense_id = e.id and p.payment_date < p_start
  ) paid
  where e.user_id = auth.uid() and e.payment_method <> 'credit_card'
    and coalesce(e.due_date, e.billing_date) between p_start and p_end;

  select coalesce(sum(greatest(i.emi_amount - paid.amount, 0)), 0)
  into v_emis
  from public.loan_installments i
  join public.loans l on l.id = i.loan_id
  cross join lateral (
    select coalesce(sum(p.amount), 0) as amount
    from public.loan_installment_payments p
    where p.installment_id = i.id and p.payment_date < p_start
  ) paid
  where i.user_id = auth.uid() and i.due_date between p_start and p_end
    and i.status <> 'foreclosed'
    and (l.foreclosure_date is null or l.foreclosure_date > i.due_date);

  select coalesce(sum(greatest(s.total_due - paid.amount, 0)), 0)
  into v_card_dues
  from public.card_statements s
  cross join lateral (
    select coalesce(sum(p.amount), 0) as amount
    from public.card_statement_payments p
    where p.statement_id = s.id and p.payment_date < p_start
  ) paid
  where s.user_id = auth.uid() and s.due_date between p_start and p_end;

  v_opening := (v_projection->>'opening')::numeric;
  v_income := (v_projection->>'income')::numeric;
  v_late_expenses := (v_projection->>'lateExpenses')::numeric;
  v_late_emis := (v_projection->>'lateEmis')::numeric;
  v_late_card := (v_projection->>'lateCard')::numeric;
  v_lending := (v_projection->>'lending')::numeric;
  v_repayments := (v_projection->>'repayments')::numeric;
  v_closing := round(
    v_opening + v_income - v_cash_expenses - v_late_expenses - v_emis - v_late_emis
    - v_card_dues - v_late_card - v_lending + v_repayments,
    2
  );

  v_projection := jsonb_set(v_projection, '{cashExpenses}', to_jsonb(public.money_text(v_cash_expenses)));
  v_projection := jsonb_set(v_projection, '{emis}', to_jsonb(public.money_text(v_emis)));
  v_projection := jsonb_set(v_projection, '{cardDues}', to_jsonb(public.money_text(v_card_dues)));
  v_projection := jsonb_set(v_projection, '{closing}', to_jsonb(public.money_text(v_closing)));
  return jsonb_set(p_report, '{projection}', v_projection);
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
  v_report jsonb;
begin
  v_report := public.report_window(v_start, v_end, least(current_date, v_end), v_current);
  return public.adjust_projection_for_opening(v_report, v_start, v_end);
end;
$fn$;

create or replace function public.period_report(p_start date, p_end date)
returns jsonb
language plpgsql
stable
security invoker
set search_path = public
as $fn$
declare
  v_report jsonb;
begin
  if p_end < p_start then
    raise exception 'Range end is before the start';
  end if;
  v_report := public.report_window(p_start, p_end, least(current_date, p_end), false);
  return public.adjust_projection_for_opening(v_report, p_start, p_end);
end;
$fn$;

revoke all on function public.adjust_projection_for_opening(jsonb, date, date) from public, anon;
grant execute on function public.adjust_projection_for_opening(jsonb, date, date) to authenticated;
grant execute on function public.month_report(date) to authenticated;
grant execute on function public.period_report(date, date) to authenticated;

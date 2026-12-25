-- Every card bill payment is saved with its own statement. Deleting the payment used to leave that statement behind as an
-- unpaid bill that no screen lists, and projected closing subtracted it.

do $$
begin
  if to_regprocedure('public.card_purchase_balances(date)') is null then
    raise exception 'Run 20261225130000_card_bills_in_projection.sql before this file';
  end if;
end $$;

-- Projected closing now counts card payments made and card purchases still owed. Statement totals are not used, so
-- statements that were already left behind stop counting without being deleted.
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

-- A statement goes away with its last payment.
create or replace function public.delete_unpaid_card_statement()
returns trigger
language plpgsql
security invoker
set search_path = public
as $fn$
begin
  delete from public.card_statements s
  where s.id = old.statement_id
    and not exists (select 1 from public.card_statement_payments p where p.statement_id = s.id);
  return null;
end;
$fn$;

drop trigger if exists card_payments_statement_cleanup on public.card_statement_payments;
create trigger card_payments_statement_cleanup after delete on public.card_statement_payments
for each row execute function public.delete_unpaid_card_statement();

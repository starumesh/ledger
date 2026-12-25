-- What is still owed on each card purchase after the card payments made up to p_as_of.
-- A payment clears the oldest due purchases first, and only those already billed when it was made.
-- Mirrors cardPurchaseBalances in src/domain/cardPurchase.ts.
create or replace function public.card_purchase_balances(p_as_of date)
returns table (expense_id uuid, card_id uuid, due_date date, balance numeric)
language plpgsql
stable
security invoker
set search_path = public
as $fn$
#variable_conflict use_column
declare
  v_ids uuid[];
  v_cards uuid[];
  v_bills date[];
  v_dues date[];
  v_owed numeric[];
  v_payment record;
  v_left numeric;
  v_used numeric;
begin
  select array_agg(e.id order by coalesce(e.due_date, e.billing_date), e.billing_date, e.id),
    array_agg(e.card_id order by coalesce(e.due_date, e.billing_date), e.billing_date, e.id),
    array_agg(e.billing_date order by coalesce(e.due_date, e.billing_date), e.billing_date, e.id),
    array_agg(coalesce(e.due_date, e.billing_date) order by coalesce(e.due_date, e.billing_date), e.billing_date, e.id),
    array_agg(e.amount::numeric order by coalesce(e.due_date, e.billing_date), e.billing_date, e.id)
  into v_ids, v_cards, v_bills, v_dues, v_owed
  from public.expenses e
  where e.user_id = auth.uid() and e.payment_method = 'credit_card';
  if v_ids is null then
    return;
  end if;

  for v_payment in
    select s.card_id as paid_card, p.amount as paid_amount, p.payment_date as paid_on
    from public.card_statement_payments p
    join public.card_statements s on s.id = p.statement_id
    where p.user_id = auth.uid() and p.payment_date <= p_as_of
    order by p.payment_date, p.id
  loop
    v_left := v_payment.paid_amount;
    for i in 1 .. array_length(v_ids, 1) loop
      exit when v_left <= 0;
      continue when v_cards[i] <> v_payment.paid_card or v_bills[i] > v_payment.paid_on;
      v_used := least(v_owed[i], v_left);
      v_owed[i] := v_owed[i] - v_used;
      v_left := v_left - v_used;
    end loop;
  end loop;

  return query select * from unnest(v_ids, v_cards, v_dues, v_owed);
end;
$fn$;

revoke all on function public.card_purchase_balances(date) from public, anon;
grant execute on function public.card_purchase_balances(date) to authenticated;

-- Same as the earlier definition, except unpaid card purchases count as card dues in the window their bill is due.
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

  select coalesce(sum(greatest(s.total_due - paid.amount, 0)), 0)
  into v_card_dues
  from public.card_statements s
  cross join lateral (
    select coalesce(sum(p.amount), 0) as amount from public.card_statement_payments p
    where p.statement_id = s.id and p.payment_date < p_start
  ) paid
  where s.user_id = auth.uid() and s.due_date between p_start and p_end;

  -- Card purchases still unpaid at the end of the window, beyond what an open statement of the same card already covers.
  select coalesce(sum(greatest(owed.amount - open_statements.amount, 0)), 0)
  into v_card_unpaid
  from (
    select b.card_id, sum(b.balance) as amount
    from public.card_purchase_balances(p_end) b
    where b.due_date between p_start and p_end
    group by b.card_id
  ) owed
  cross join lateral (
    select coalesce(sum(greatest(s.total_due - (
      select coalesce(sum(p.amount), 0) from public.card_statement_payments p
      where p.statement_id = s.id and p.payment_date <= p_end
    ), 0)), 0) as amount
    from public.card_statements s
    where s.user_id = auth.uid() and s.card_id = owed.card_id and s.due_date between p_start and p_end
  ) open_statements;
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

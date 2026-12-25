-- A card purchase keeps the day it was bought. Rows without a purchase date fall back to billing_date.
alter table public.expenses add column if not exists purchase_date date;

-- Fill in older card purchases where the day the entry was made (India time) leads to exactly the bill date that was saved.
-- The rest stay empty and keep using their bill date. updated_at is left alone, because the ledger sorts by it.
alter table public.expenses disable trigger expenses_touch;
update public.expenses e
set purchase_date = entered.day
from (
  select x.id, (x.created_at at time zone 'Asia/Kolkata')::date as day, c.billing_day
  from public.expenses x
  join public.credit_cards c on c.id = x.card_id
  where x.payment_method = 'credit_card' and x.purchase_date is null and x.recurring_rule_id is null
) entered
where e.id = entered.id
  and e.billing_date = public.month_day(
    (date_trunc('month', entered.day)
      + case when extract(day from entered.day) > coalesce(entered.billing_day, 1) then interval '1 month' else interval '0' end)::date,
    entered.billing_day
  );
alter table public.expenses enable trigger expenses_touch;

create or replace view public.expenses_v with (security_invoker = true) as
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
  end as derived_status,
  e.person_name,
  e.purchase_date
from public.expenses e
left join public.categories c on c.id = e.category_id and c.user_id = e.user_id
left join lateral (
  select sum(p.amount) as amount_paid, max(p.payment_date) as payment_date
  from public.expense_payments p
  where p.expense_id = e.id
) paid on true;

grant select on public.expenses_v to authenticated;

-- Same as the earlier definition, except card purchases are totalled by purchase date.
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
  where user_id = auth.uid() and payment_method = 'credit_card'
    and coalesce(purchase_date, billing_date) between p_start and p_end;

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

-- A card bill counts only purchases that are confirmed. One that added itself and still waits under To confirm joins its bill
-- once it is confirmed. The projected closing goes on planning for it, and says how much of it is still to confirm.
-- Family no longer gives out the last 4 digits of an account, card or loan.
-- The publish workflow runs this. By hand, paste it into the Supabase SQL editor after every earlier file. Running it twice
-- is harmless. No entry is changed. An amount entered for a bill loses only what waiting purchases had added on top of it.

do $$
begin
  if not exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'recurring_rules' and column_name = 'private_on') then
    raise exception using message = 'Run this file before this one: 20270112090000_private_one_entry.sql';
  end if;
end $$;

-- A purchase waits while it has a rule and to_confirm. Without its rule it cannot be confirmed any more, so it counts.

-- The amounts entered for card bills. With p_planned, also what confirming the waiting purchases would add on top of them,
-- by the rule of card_purchase_on_outstanding.
create or replace function public.entered_card_bills(p_user uuid, p_planned boolean)
returns table (upload_id uuid, card_id uuid, month date, billed_on date, due_on date, amount numeric)
language sql
stable
security invoker
set search_path = public
as $fn$
  select u.id, u.card_id, u.month, u.statement_date, u.due_date, u.amount_due + case when p_planned then coalesce((
    select sum(e.amount) from public.expenses e
    where e.user_id = u.user_id and e.card_id = u.card_id and e.payment_method = 'credit_card' and (e.to_confirm and e.recurring_rule_id is not null)
      and date_trunc('month', coalesce(e.due_date, e.billing_date))::date = u.month
      and e.created_at > u.entered_at and (e.created_at at time zone 'Asia/Kolkata')::date < u.statement_date
  ), 0) else 0 end
  from public.statement_uploads u
  where u.user_id = p_user and u.card_id is not null;
$fn$;

-- Same as the earlier definitions, except that waiting purchases count only with p_planned.
create or replace function public.counted_card_purchases(p_user uuid, p_planned boolean)
returns table (expense_id uuid, card_id uuid, bought_on date, billed_on date, due_on date, counted numeric)
language sql
stable
security invoker
set search_path = public
as $fn$
  select b.id, b.card_id, b.bought_on, b.billing_date, b.due_on,
    case when u.upload_id is null then b.amount else greatest(least(b.amount, u.amount - b.before), 0) end
  from (
    select e.id, e.card_id, e.amount::numeric as amount, e.billing_date, coalesce(e.purchase_date, e.billing_date) as bought_on,
      coalesce(e.due_date, e.billing_date) as due_on,
      coalesce(sum(e.amount) over (
        partition by e.card_id, date_trunc('month', coalesce(e.due_date, e.billing_date))
        order by e.billing_date, coalesce(e.purchase_date, e.billing_date), e.id
        rows between unbounded preceding and 1 preceding
      ), 0) as before
    from public.expenses e
    where e.user_id = p_user and e.payment_method = 'credit_card' and (p_planned or not (e.to_confirm and e.recurring_rule_id is not null))
  ) b
  left join public.entered_card_bills(p_user, p_planned) u on u.card_id = b.card_id and u.month = date_trunc('month', b.due_on)::date;
$fn$;

create or replace function public.card_statement_remainders(p_planned boolean)
returns table (upload_id uuid, card_id uuid, billed_on date, due_on date, missing numeric)
language sql
stable
security invoker
set search_path = public
as $fn$
  select * from (
    select u.upload_id, u.card_id, u.billed_on, u.due_on, u.amount - coalesce((
      select sum(e.amount) from public.expenses e
      where e.user_id = auth.uid() and e.card_id = u.card_id and e.payment_method = 'credit_card' and (p_planned or not (e.to_confirm and e.recurring_rule_id is not null))
        and date_trunc('month', coalesce(e.due_date, e.billing_date))::date = u.month
    ), 0) as missing
    from public.entered_card_bills(auth.uid(), p_planned) u
  ) r where r.missing > 0;
$fn$;

create or replace function public.card_purchase_balances(p_as_of date, p_planned boolean)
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
  with purchases as (
    select c.expense_id as id, c.card_id, c.billed_on, c.due_on, c.counted as owed
    from public.counted_card_purchases(auth.uid(), p_planned) c
    union all
    select r.upload_id, r.card_id, r.billed_on, r.due_on, r.missing
    from public.card_statement_remainders(p_planned) r
  )
  select array_agg(p.id order by p.due_on, p.billed_on, p.id),
    array_agg(p.card_id order by p.due_on, p.billed_on, p.id),
    array_agg(p.billed_on order by p.due_on, p.billed_on, p.id),
    array_agg(p.due_on order by p.due_on, p.billed_on, p.id),
    array_agg(p.owed order by p.due_on, p.billed_on, p.id)
  into v_ids, v_cards, v_bills, v_dues, v_owed
  from purchases p;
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

-- What card bills come to, which is what everything but the projection asks for.
create or replace function public.counted_card_purchases(p_user uuid)
returns table (expense_id uuid, card_id uuid, bought_on date, billed_on date, due_on date, counted numeric)
language sql
stable
security invoker
set search_path = public
as $fn$
  select * from public.counted_card_purchases(p_user, false);
$fn$;

create or replace function public.card_statement_remainders()
returns table (upload_id uuid, card_id uuid, billed_on date, due_on date, missing numeric)
language sql
stable
security invoker
set search_path = public
as $fn$
  select * from public.card_statement_remainders(false);
$fn$;

create or replace function public.card_purchase_balances(p_as_of date)
returns table (expense_id uuid, card_id uuid, due_date date, balance numeric)
language sql
stable
security invoker
set search_path = public
as $fn$
  select * from public.card_purchase_balances(p_as_of, false);
$fn$;

revoke all on function public.entered_card_bills(uuid, boolean), public.counted_card_purchases(uuid, boolean),
  public.card_statement_remainders(boolean), public.card_purchase_balances(date, boolean) from public, anon;
grant execute on function public.entered_card_bills(uuid, boolean), public.counted_card_purchases(uuid, boolean),
  public.card_statement_remainders(boolean), public.card_purchase_balances(date, boolean) to authenticated;

-- Same as the earlier definition, without waiting purchases.
create or replace function public.card_activity(p_month date, p_today date)
returns jsonb
language plpgsql
stable
security invoker
set search_path = public
as $fn$
declare
  v_start date := date_trunc('month', p_month)::date;
  v_end date := (v_start + interval '1 month' - interval '1 day')::date;
  v_first date;
  v_last date;
begin
  if v_start is not null then
    select least(min(d), (v_start - interval '1 month')::date, p_today), greatest(max(d), v_end) into v_first, v_last
    from (
      select billing_date as d from public.expenses
      where user_id = auth.uid() and payment_method = 'credit_card' and not (to_confirm and recurring_rule_id is not null) and coalesce(due_date, billing_date) between v_start and v_end
      union all
      select statement_date from public.statement_uploads where user_id = auth.uid() and card_id is not null and month = v_start
    ) bills;
  end if;
  return jsonb_build_object(
    'purchases', (
      with bought as (
        select id, card_id, amount, billing_date, due_date, coalesce(purchase_date, billing_date) as day,
          date_trunc('month', coalesce(due_date, billing_date))::date as due_month
        from public.expenses
        where user_id = auth.uid() and payment_method = 'credit_card' and card_id is not null and not (to_confirm and recurring_rule_id is not null)
      ), near as (
        select distinct card_id, due_month from bought where day between v_start and v_end or due_month = v_start
      ), grouped as (
        select (array_agg(b.id order by b.id))[1] as id, b.card_id, sum(b.amount) as amount, b.billing_date, b.due_date, min(b.day) as purchase_date
        from bought b left join near n on n.card_id = b.card_id and n.due_month = b.due_month
        group by b.card_id, b.billing_date, b.due_date,
          case when n.card_id is not null then b.id end,
          case when v_start is null then null when b.day < v_first then date '0001-01-01' when b.day > v_last then date '9999-12-31' else b.day end
      )
      select coalesce(jsonb_agg(to_jsonb(g) order by g.id), '[]'::jsonb) from grouped g
    ),
    'payments', (
      select coalesce(jsonb_agg(jsonb_build_object('card_id', p.card_id, 'amount', p.amount, 'payment_date', p.payment_date) order by p.payment_date, p.card_id), '[]'::jsonb)
      from (
        select s.card_id, p.payment_date, sum(p.amount) as amount
        from public.card_statement_payments p join public.card_statements s on s.id = p.statement_id
        where p.user_id = auth.uid()
        group by s.card_id, p.payment_date
      ) p
    )
  );
end;
$fn$;

-- Same as the earlier definition, without waiting purchases.
create or replace function public.family_card_owed(p_card uuid, p_as_of date)
returns numeric
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $fn$
begin
  return greatest(coalesce((
    select sum(c.counted) from public.counted_card_purchases((select user_id from public.credit_cards where id = p_card)) c
    where c.card_id = p_card and c.bought_on <= p_as_of
  ), 0) + coalesce((
    -- The part of an uploaded bill that no saved purchase explains.
    select sum(greatest(u.amount_due - coalesce((
      select sum(e.amount) from public.expenses e
      where e.card_id = p_card and e.payment_method = 'credit_card' and not (e.to_confirm and e.recurring_rule_id is not null)
        and date_trunc('month', coalesce(e.due_date, e.billing_date))::date = u.month
    ), 0), 0)) from public.statement_uploads u where u.card_id = p_card and least(u.statement_date, (u.entered_at at time zone 'Asia/Kolkata')::date) <= p_as_of
  ), 0) - coalesce((
    select sum(p.amount) from public.card_statement_payments p join public.card_statements s on s.id = p.statement_id
    where s.card_id = p_card and p.payment_date <= p_as_of
  ), 0), 0);
end;
$fn$;

-- Same as the earlier definition, except that a purchase counts from when it is confirmed.
create or replace function public.card_purchase_on_outstanding()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $fn$
declare
  v_old boolean;
  v_new boolean;
begin
  v_old := tg_op <> 'INSERT' and old.payment_method = 'credit_card' and not (old.to_confirm and old.recurring_rule_id is not null);
  v_new := tg_op <> 'DELETE' and new.payment_method = 'credit_card' and not (new.to_confirm and new.recurring_rule_id is not null);
  if tg_op = 'UPDATE' and v_old = v_new and (new.amount, new.card_id, new.payment_method, date_trunc('month', coalesce(new.due_date, new.billing_date)))
    is not distinct from (old.amount, old.card_id, old.payment_method, date_trunc('month', coalesce(old.due_date, old.billing_date))) then
    return null;
  end if;
  if v_old then
    update public.statement_uploads u set amount_due = greatest(u.amount_due - old.amount, 0)
    where u.user_id = old.user_id and u.card_id = old.card_id and u.month = date_trunc('month', coalesce(old.due_date, old.billing_date))::date
      and old.created_at > u.entered_at and (old.created_at at time zone 'Asia/Kolkata')::date < u.statement_date;
  end if;
  if v_new then
    update public.statement_uploads u set amount_due = u.amount_due + new.amount
    where u.user_id = new.user_id and u.card_id = new.card_id and u.month = date_trunc('month', coalesce(new.due_date, new.billing_date))::date
      and new.created_at > u.entered_at and (new.created_at at time zone 'Asia/Kolkata')::date < u.statement_date;
  end if;
  return null;
end;
$fn$;
drop trigger if exists expenses_on_outstanding on public.expenses;
create trigger expenses_on_outstanding after insert or delete or update of amount, card_id, payment_method, billing_date, due_date, to_confirm, recurring_rule_id on public.expenses
for each row execute function public.card_purchase_on_outstanding();

-- Takes waiting purchases off the amounts they were added to. The trigger is off so that this does not count as entering a new amount.
alter table public.statement_uploads disable trigger statement_uploads_entered;
with bills as (
  select u.id, u.entered_amount + coalesce(sum(e.amount) filter (where not (e.to_confirm and e.recurring_rule_id is not null)), 0) as amount
  from public.statement_uploads u
  join public.expenses e on e.user_id = u.user_id and e.card_id = u.card_id and e.payment_method = 'credit_card'
    and date_trunc('month', coalesce(e.due_date, e.billing_date))::date = u.month
    and e.created_at > u.entered_at and (e.created_at at time zone 'Asia/Kolkata')::date < u.statement_date
  where u.entered_amount is not null
  group by u.id
  having bool_or((e.to_confirm and e.recurring_rule_id is not null))
)
update public.statement_uploads u set amount_due = b.amount from bills b where b.id = u.id and u.amount_due > b.amount;
alter table public.statement_uploads enable trigger statement_uploads_entered;

-- Same as the earlier definition, except that it plans for waiting purchases by name, and says how much they come to.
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
  v_card_to_confirm numeric(14,2);
  v_opening numeric(14,2);
  v_income numeric(14,2);
  v_late_expenses numeric(14,2);
  v_late_emis numeric(14,2);
  v_late_card numeric(14,2);
  v_lending numeric(14,2);
  v_repayments numeric(14,2);
  v_closing numeric(14,2);
  v_spent_missing numeric(14,2);
  v_received_missing numeric(14,2);
  v_pending_out numeric(14,2);
  v_pending_in numeric(14,2);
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

  -- Card purchases due in the window that are still unpaid at its end, with those that wait to be confirmed.
  select coalesce(sum(b.balance), 0)
  into v_card_unpaid
  from public.card_purchase_balances(p_end, true) b
  where b.due_date between p_start and p_end;
  -- The part of it that no card bill shows yet.
  select greatest(v_card_unpaid - coalesce(sum(b.balance), 0), 0)
  into v_card_to_confirm
  from public.card_purchase_balances(p_end, false) b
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

  -- Account statements add only what neither a saved entry nor a pending one explains, so nothing is counted twice.
  select coalesce(sum(g.spent_missing), 0), coalesce(sum(g.received_missing), 0)
  into v_spent_missing, v_received_missing
  from public.account_statement_gaps() g
  join public.financial_accounts a on a.id = g.account_id
  where a.enabled and g.month_end between greatest(p_start, a.opening_on) and p_end;
  if v_spent_missing > 0 or v_received_missing > 0 then
    select v_card_unpaid + coalesce((
      select sum(greatest(e.amount - coalesce((
        select sum(p.amount) from public.expense_payments p where p.expense_id = e.id and p.payment_date <= p_end
      ), 0), 0))
      from public.expenses e
      where e.user_id = auth.uid() and e.payment_method <> 'credit_card' and coalesce(e.due_date, e.billing_date) between p_start and p_end
    ), 0) + coalesce((
      select sum(greatest(i.emi_amount - coalesce((
        select sum(p.amount) from public.loan_installment_payments p where p.installment_id = i.id and p.payment_date <= p_end
      ), 0), 0))
      from public.loan_installments i
      join public.loans l on l.id = i.loan_id
      where i.user_id = auth.uid() and i.due_date between p_start and p_end
        and i.status <> 'foreclosed' and (l.foreclosure_date is null or l.foreclosure_date > i.due_date)
    ), 0) into v_pending_out;
    select coalesce((
      select sum(i.expected_amount) from public.income_entries i
      where i.user_id = auth.uid() and i.expected_date between p_start and p_end
        and not (i.status = 'received' and i.actual_date is not null and i.actual_date <= p_end)
    ), 0) + coalesce((
      select sum(greatest(r.amount_lent - coalesce((
        select sum(p.amount) from public.receivable_repayments p where p.receivable_id = r.id and p.payment_date <= p_end
      ), 0), 0))
      from public.receivables r
      where r.user_id = auth.uid() and r.expected_repayment_date between p_start and p_end
    ), 0) into v_pending_in;
    v_spent_missing := greatest(v_spent_missing - v_pending_out, 0);
    v_received_missing := greatest(v_received_missing - v_pending_in, 0);
    v_cash_expenses := v_cash_expenses + v_spent_missing;
    v_income := v_income + v_received_missing;
    p_report := p_report
      || jsonb_build_object('expensesPaid', public.money_text((p_report->>'expensesPaid')::numeric + v_spent_missing))
      || jsonb_build_object('incomeReceived', public.money_text((p_report->>'incomeReceived')::numeric + v_received_missing))
      || jsonb_build_object('expectedIncome', public.money_text((p_report->>'expectedIncome')::numeric + v_received_missing));
  end if;

  v_closing := round(
    v_opening + v_income - v_cash_expenses - v_late_expenses - v_emis - v_late_emis
    - v_card_dues - v_late_card - v_lending + v_repayments, 2
  );

  v_projection := jsonb_set(v_projection, '{opening}', to_jsonb(public.money_text(v_opening)));
  v_projection := jsonb_set(v_projection, '{income}', to_jsonb(public.money_text(v_income)));
  v_projection := jsonb_set(v_projection, '{cashExpenses}', to_jsonb(public.money_text(v_cash_expenses)));
  v_projection := jsonb_set(v_projection, '{emis}', to_jsonb(public.money_text(v_emis)));
  v_projection := jsonb_set(v_projection, '{cardDues}', to_jsonb(public.money_text(v_card_dues)));
  v_projection := jsonb_set(v_projection, '{cardToConfirm}', to_jsonb(public.money_text(v_card_to_confirm)));
  v_projection := jsonb_set(v_projection, '{closing}', to_jsonb(public.money_text(v_closing)));
  p_report := jsonb_set(p_report, '{openingBalance}', to_jsonb(public.money_text(v_opening)));
  return jsonb_set(p_report, '{projection}', v_projection);
end;
$fn$;

-- Same as the earlier definition, except that it plans for waiting purchases by name.
create or replace function public.coming_up_outlook(p_today date)
returns jsonb
language plpgsql
stable
security invoker
set search_path = public
as $fn$
declare
  v_me uuid := auth.uid();
  v_start date := date_trunc('month', p_today)::date;
  v_overdue numeric(14,2);
begin
  if v_me is null then
    raise exception 'Not authenticated';
  end if;

  -- Bills from before this month that are still unpaid. The projected closing leaves them out.
  select coalesce((
    select sum(greatest(e.amount - coalesce((select sum(p.amount) from public.expense_payments p where p.expense_id = e.id), 0), 0))
    from public.expenses e
    where e.user_id = v_me and e.payment_method <> 'credit_card' and coalesce(e.due_date, e.billing_date) < v_start
  ), 0) + coalesce((
    select sum(b.balance) from public.card_purchase_balances(p_today, true) b where b.due_date < v_start
  ), 0) + coalesce((
    select sum(greatest(i.emi_amount - i.amount_paid, 0))
    from public.loan_installments_v i
    join public.loans l on l.id = i.loan_id
    where i.user_id = v_me and i.due_date < v_start and i.derived_status not in ('paid', 'foreclosed') and l.status = 'active'
      -- A loan statement settles everything before the month of the EMI it asks for.
      and (l.statement_due is null or i.due_date >= date_trunc('month', l.statement_due))
  ), 0) into v_overdue;

  return jsonb_build_object(
    'closing', public.month_report(v_start)->'projection'->>'closing',
    'overdue', public.money_text(v_overdue),
    'everyday', (select d.everyday_spending::text from public.dashboard_preferences d where d.user_id = v_me),
    -- What each of the next six months adds or takes away.
    'months', (
      select jsonb_agg(jsonb_build_object('month', m.start, 'opening', r.projection->>'opening', 'closing', r.projection->>'closing') order by m.start)
      from (select (v_start + make_interval(months => n))::date as start from generate_series(1, 6) n) m
      cross join lateral (select public.month_report(m.start)->'projection' as projection) r
    ),
    -- What was spent in each of the last three months, other than on what repeats by itself.
    'spent', (
      select jsonb_agg(public.money_text(coalesce((
        select sum(e.amount) from public.expenses e
        where e.user_id = v_me and e.recurring_rule_id is null
          and case when e.payment_method = 'credit_card' then coalesce(e.purchase_date, e.billing_date) else coalesce(e.due_date, e.billing_date) end
            between m.start and (m.start + interval '1 month - 1 day')::date
      ), 0)) order by m.start)
      from (select (v_start - make_interval(months => n))::date as start from generate_series(1, 3) n) m
    ),
    -- Repeating entries, which are added only up to the end of next month. The app works out the later ones.
    'rules', (
      select coalesce(jsonb_agg(jsonb_build_object(
        'kind', r.kind, 'cadence', r.cadence, 'start_date', r.start_date, 'end_date', r.end_date, 'day_of_month', r.day_of_month, 'amount', r.amount::text,
        'added_through', coalesce(r.added_through, r.start_date - 1), 'billing_day', c.billing_day, 'due_day', c.due_day
      ) order by r.id), '[]'::jsonb)
      from public.recurring_rules r
      left join public.credit_cards c on c.id = r.card_id
      where r.user_id = v_me and r.enabled
    )
  );
end;
$fn$;

-- Same as the earlier definition, except that the bill of a shared card leaves out waiting purchases, and that the last 4
-- digits of accounts, cards and loans are never given out. `own` is the id of the caller's own, to add an entry to it.
create or replace function public.family_ledger(p_month date)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $fn$
declare
  v_me uuid := auth.uid();
  v_partner uuid;
  v_start date := date_trunc('month', p_month)::date;
  v_end date := (date_trunc('month', p_month) + interval '1 month - 1 day')::date;
  v_as_of date := least(public.family_today(), (date_trunc('month', p_month) + interval '1 month - 1 day')::date);
  v_link public.family_links%rowtype;
  v_head jsonb;
  -- Whether each of the two shares everything.
  v_mine_all boolean;
  v_theirs_all boolean;
  -- The current month also lists what still waits from earlier ones.
  v_current boolean := date_trunc('month', p_month) = date_trunc('month', public.family_today());
begin
  if v_me is null then
    raise exception 'Not authenticated';
  end if;
  v_partner := public.family_partner(v_me);
  if v_partner is null then
    return null;
  end if;
  select * into v_link from public.family_links l
  where l.accepted_at is not null and l.ended_at is null and v_me in (l.inviter_id, l.invitee_id) limit 1;
  v_head := jsonb_build_object(
    -- Each keeps one color on both phones, so the two must agree on who comes first.
    'first', v_link.inviter_id = v_me,
    'agreed', case when v_link.inviter_id = v_me then v_link.inviter_agreed_on else v_link.invitee_agreed_on end is not null,
    'partnerAgreed', case when v_link.inviter_id = v_me then v_link.invitee_agreed_on else v_link.inviter_agreed_on end is not null);
  if not exists (select 1 from public.family_members(v_me)) then
    return v_head;
  end if;
  v_mine_all := public.family_everything(v_me);
  v_theirs_all := public.family_everything(v_partner);

  return v_head || (
    with shares as (
      select s.id as share, s.user_id, s.account_id, s.card_id, s.loan_id, s.show_balance from public.family_shares s where s.user_id in (v_me, v_partner)
        and not exists (select 1 from public.loans l where l.id = s.loan_id and l.family_private)
    ), seen as materialized (
      select x.masked, e.id, e.user_id, e.name, e.notes, case when x.masked and e.payment_method <> 'credit_card' then t.shared else e.amount end as amount, e.card_id, e.payment_method = 'credit_card' as on_card, e.to_confirm, e.recurring_rule_id is not null as repeats,
        e.investment_id is not null as invests, e.added_by, e.billing_date, coalesce(e.due_date, e.billing_date) as due_on, e.due_date, coalesce(e.purchase_date, e.billing_date) as bought_on,
        -- Of a private one, only what shared accounts paid.
        case when x.masked then t.shared else t.paid end as paid,
        (select s.share from shares s where s.user_id = e.user_id and (s.card_id = e.card_id or (s.account_id = e.account_id and not x.masked)
          or s.account_id in (select p.account_id from public.expense_payments p where p.expense_id = e.id)) order by s.account_id = e.account_id desc nulls last limit 1) as share
      from public.family_expenses(v_me) x join public.expenses e on e.id = x.expense_id
      cross join lateral (select coalesce(sum(p.amount), 0) as paid, coalesce(sum(p.amount) filter (where p.account_id in (select s.account_id from shares s)), 0) as shared
        from public.expense_payments p where p.expense_id = e.id) t
    ), helped as (
      select f.id, f.user_id, f.owner_id, f.expense_id, f.loan_id, f.amount, f.paid_on, f.notes,
        coalesce((select e.name from public.expenses e where e.id = f.expense_id), (select l.name || ' EMI' from public.loans l where l.id = f.loan_id)) as type
      from public.family_payments f
      where f.owner_id in (v_me, v_partner) and f.user_id in (v_me, v_partner)
        and (exists (select 1 from seen where seen.id = f.expense_id and not seen.masked) or exists (select 1 from shares s where s.loan_id = f.loan_id))
    ), moves as (
      -- `known` is false when the money went to a card, loan, person or account that is not shared. Only its owner is told more
      -- than that it was a payment.
      select p.id, p.user_id, 'card-pay' as kind, 'Card bill payment' as type, c.name as note, p.amount, p.payment_date as day, false as income, coalesce(s.share, b.share) as share,
        b.share is null as counts, b.share is not null as known
      from public.card_statement_payments p
      join public.card_statements t on t.id = p.statement_id join public.credit_cards c on c.id = t.card_id
      left join shares s on s.account_id = p.account_id left join shares b on b.card_id = t.card_id
      where p.user_id in (v_me, v_partner) and not p.family_private and (s.share is not null or b.share is not null)
      union all
      select p.id, p.user_id, 'emi-pay', l.name || ' EMI', '', p.amount, p.payment_date, false, coalesce(s.share, b.share), true, b.share is not null
      from public.loan_installment_payments p join public.loans l on l.id = p.loan_id
      left join shares s on s.account_id = p.account_id left join shares b on b.loan_id = p.loan_id
      where p.user_id in (v_me, v_partner) and not l.family_private and (s.share is not null or b.share is not null)
      union all
      select r.id, r.user_id, 'receivable', 'Lent', r.person_name, r.amount_lent, r.date_lent, false, s.share, false, case when r.user_id = v_me then v_mine_all else v_theirs_all end
      from public.receivables r join shares s on s.account_id = r.account_id where not r.family_private
      union all
      select r.id, r.user_id, 'repayment', 'Repayment received', v.person_name, r.amount, r.payment_date, true, s.share, false, case when r.user_id = v_me then v_mine_all else v_theirs_all end
      from public.receivable_repayments r join shares s on s.account_id = r.account_id join public.receivables v on v.id = r.receivable_id where not v.family_private
      union all
      -- Says only which shared account the money left or reached.
      select t.id, t.user_id, 'transfer', 'Transfer', case when g.share is null then 'Out of ' || a.name when f.share is null then 'Into ' || b.name else a.name || ' to ' || b.name end,
        t.amount, t.moved_on, false, coalesce(f.share, g.share), false, true
      from public.account_transfers t join public.financial_accounts a on a.id = t.from_account_id join public.financial_accounts b on b.id = t.to_account_id
      left join shares f on f.account_id = t.from_account_id left join shares g on g.account_id = t.to_account_id
      where t.user_id in (v_me, v_partner) and not t.family_private and coalesce(f.share, g.share) is not null
    ), spent as (
      select e.user_id, case when seen.masked then 'Private' else e.name end as type, p.amount
      from seen join public.expenses e on e.id = seen.id join public.expense_payments p on p.expense_id = e.id
      where not seen.on_card and p.payment_date between v_start and v_end and (not seen.masked or p.account_id in (select s.account_id from shares s))
      union all
      select seen.user_id, case when seen.masked then 'Private' else seen.name end, seen.amount from seen where seen.on_card and not seen.to_confirm and seen.bought_on between v_start and v_end
      union all
      select m.user_id, case when m.known then m.type else 'Other payment' end, m.amount from moves m where m.counts and m.day between v_start and v_end
      union all
      select h.user_id, h.type, h.amount from helped h where h.paid_on between v_start and v_end
    )
    select jsonb_build_object(
      'balanceOn', v_as_of,
      -- What the other person paid of the caller's, which the caller can take back.
      'taken', coalesce((select jsonb_agg(c.id order by c.id) from public.family_confirms c where c.owner_id = v_me and c.payer_id = v_partner), '[]'::jsonb),
      'entries', coalesce((
        select jsonb_agg(to_jsonb(r) order by r."on" desc, r.id) from (
          select seen.id, 'expense' as kind, seen.user_id = v_me as mine, case when seen.added_by in (v_me, v_partner) then seen.added_by else seen.user_id end = v_me as "byMe",
            case when seen.masked then 'Private' else seen.name end as type, case when seen.masked then '' else coalesce(seen.notes, '') end as note, public.money_text(seen.amount) as amount, public.money_text(seen.paid) as paid,
            case when seen.on_card then seen.bought_on else seen.billing_date end as "on", seen.billing_date as bill, seen.due_date as due, false as income, seen.on_card as "onCard", seen.share as item,
            seen.to_confirm as waiting, seen.repeats, seen.masked as private,
            seen.added_by is not distinct from v_me and seen.user_id = v_partner and not seen.repeats and not seen.invests as changeable
          from seen where (v_current and seen.to_confirm and seen.repeats and seen.paid = 0 and case when seen.on_card then seen.bought_on else seen.due_on end < v_start)
            or case when seen.on_card then seen.bought_on between v_start and v_end else seen.billing_date between v_start and v_end or seen.due_on between v_start and v_end end
          union all
          select i.id, 'income', i.user_id = v_me, case when i.added_by in (v_me, v_partner) then i.added_by else i.user_id end = v_me, i.source, coalesce(i.notes, ''), public.money_text(coalesce(i.actual_amount, i.expected_amount)),
            public.money_text(case when i.status = 'received' then coalesce(i.actual_amount, 0) else 0 end), coalesce(i.actual_date, i.expected_date), null, i.expected_date, true, false, s.share, i.to_confirm, i.recurring_rule_id is not null, false,
            i.added_by is not distinct from v_me and i.user_id = v_partner and i.recurring_rule_id is null and i.investment_id is null
          from public.income_entries i left join shares s on s.account_id = i.account_id
          where i.user_id in (v_me, v_partner) and not i.family_private and (s.share is not null or public.family_confirmed_with(i.id, i.user_id) or case when i.user_id = v_me then v_mine_all else v_theirs_all end)
            and (i.expected_date between v_start and v_end or i.actual_date between v_start and v_end
              or (v_current and i.to_confirm and i.recurring_rule_id is not null and i.status <> 'received' and i.expected_date < v_start))
          union all
          select m.id, case when m.told then m.kind else 'other' end, m.user_id = v_me, m.user_id = v_me, case when m.told then m.type when m.income then 'Other money in' else 'Other payment' end,
            case when m.told then m.note else '' end, public.money_text(m.amount), public.money_text(m.amount), m.day, null, null, m.income, false, m.share, false, false, false, false
          from (select moves.*, moves.known or moves.user_id = v_me as told from moves) m
          -- The payment of a shared loan's EMI is part of that EMI.
          where m.day between v_start and v_end and not (m.kind = 'emi-pay' and m.known)
          union all
          -- An EMI shows by its month, as in the ledger, when its loan is shared.
          select n.id, 'emi', n.user_id = v_me, n.user_id = v_me, l.name || ' EMI', '', public.money_text(n.emi_amount),
            public.money_text(coalesce((select sum(p.amount) from public.loan_installment_payments p where p.installment_id = n.id), 0)
              + coalesce((select sum(e.amount) from public.family_confirms c join public.expenses e on e.id = c.id where c.kind = 'emi' and c.owner_id = n.user_id and c.original ->> 'id' = n.id::text), 0)), n.due_date, null, n.due_date, false, false, s.share, false, true, false, false
          from public.loan_installments n join public.loans l on l.id = n.loan_id join shares s on s.loan_id = l.id
          where n.status <> 'foreclosed' and l.status = 'active' and n.due_date between v_start and v_end
        ) r), '[]'::jsonb),
      'helped', coalesce((select jsonb_agg(jsonb_build_object('id', h.id, 'byMe', h.user_id = v_me, 'expense', h.expense_id, 'loan', (select s.share from shares s where s.loan_id = h.loan_id),
          'type', h.type, 'note', coalesce(h.notes, ''), 'amount', public.money_text(h.amount), 'on', h.paid_on) order by h.paid_on desc, h.id)
        from helped h where h.paid_on between v_start and v_end or h.expense_id in (select seen.id from seen where seen.due_on between v_start and v_end)), '[]'::jsonb),
      'spent', coalesce((select jsonb_agg(jsonb_build_object('mine', t.user_id = v_me, 'type', t.type, 'amount', public.money_text(t.amount)) order by t.type, t.user_id)
        from (select user_id, type, sum(amount) as amount from spent group by user_id, type) t), '[]'::jsonb),
      'accounts', coalesce((select jsonb_agg(jsonb_build_object('share', s.share, 'mine', s.user_id = v_me, 'own', case when s.user_id = v_me then a.id end, 'name', a.name, 'kind', a.kind, 'open', a.enabled,
          'balance', case when s.show_balance then public.money_text(public.family_account_balance(a.id, v_as_of)) end,
          'spent', public.money_text(coalesce((select sum(p.amount) from public.expense_payments p join public.expenses e on e.id = p.expense_id where p.account_id = a.id and not e.family_private and e.payment_method <> 'credit_card' and p.payment_date between v_start and v_end), 0)
            + coalesce((select sum(m.amount) from moves m where m.share = s.share and m.kind in ('card-pay', 'emi-pay') and m.day between v_start and v_end), 0)),
          'received', public.money_text(coalesce((select sum(i.actual_amount) from public.income_entries i where i.account_id = a.id and not i.family_private and i.status = 'received' and i.actual_date between v_start and v_end), 0)
            + coalesce((select sum(m.amount) from moves m where m.share = s.share and m.kind = 'repayment' and m.day between v_start and v_end), 0))) order by a.name, s.share)
        from shares s join public.financial_accounts a on a.id = s.account_id), '[]'::jsonb),
      'cards', coalesce((select jsonb_agg(jsonb_build_object('share', s.share, 'mine', s.user_id = v_me, 'own', case when s.user_id = v_me then c.id end, 'name', c.name, 'bank', c.bank, 'open', c.enabled, 'billingDay', c.billing_day, 'dueDay', c.due_day,
          'owed', case when s.show_balance then public.money_text(public.family_card_owed(c.id, v_as_of)) end,
          'purchases', coalesce((select jsonb_agg(jsonb_build_object('id', e.id, 'amount', public.money_text(e.amount), 'purchaseDate', coalesce(e.purchase_date, e.billing_date), 'billingDate', e.billing_date, 'dueDate', coalesce(e.due_date, e.billing_date)) order by e.id)
            from (
              select e.id, e.amount, e.purchase_date, e.billing_date, e.due_date from public.expenses e where e.card_id = c.id and e.payment_method = 'credit_card' and not e.family_private and not (e.to_confirm and e.recurring_rule_id is not null)
              union all
              -- The bill counts private ones too, so they are given as one sum for each bill.
              select md5(s.share::text || e.billing_date::text || coalesce(e.due_date, e.billing_date)::text)::uuid, sum(e.amount), e.billing_date, e.billing_date, coalesce(e.due_date, e.billing_date)
              from public.expenses e where e.card_id = c.id and e.payment_method = 'credit_card' and e.family_private and not (e.to_confirm and e.recurring_rule_id is not null) group by e.billing_date, coalesce(e.due_date, e.billing_date)
            ) e), '[]'::jsonb),
          'payments', coalesce((select jsonb_agg(jsonb_build_object('amount', public.money_text(p.amount), 'on', p.day) order by p.day, p.id) from (
              select p.id::text as id, p.amount, p.payment_date as day from public.card_statement_payments p join public.card_statements t on t.id = p.statement_id where t.card_id = c.id and not p.family_private
              union all
              -- Private ones still settle their bill, so they are given as one sum for each month, without the day.
              select 'private', sum(p.amount), least((date_trunc('month', p.payment_date) + interval '1 month - 1 day')::date, public.family_today()) from public.card_statement_payments p join public.card_statements t on t.id = p.statement_id where t.card_id = c.id and p.family_private group by date_trunc('month', p.payment_date)
            ) p), '[]'::jsonb),
          'statements', coalesce((select jsonb_agg(jsonb_build_object('id', u.id, 'month', u.month, 'statementDate', u.statement_date, 'dueDate', u.due_date, 'amountDue', public.money_text(u.amount_due)) order by u.month) from public.statement_uploads u where u.card_id = c.id), '[]'::jsonb)
          ) order by c.name, s.share)
        from shares s join public.credit_cards c on c.id = s.card_id), '[]'::jsonb),
      'loans', coalesce((select jsonb_agg(jsonb_build_object('share', s.share, 'mine', s.user_id = v_me, 'own', case when s.user_id = v_me then l.id end, 'name', l.name) order by l.name, s.share)
        from shares s join public.loans l on l.id = s.loan_id where l.status = 'active'), '[]'::jsonb)
    ));
end;
$fn$;

notify pgrst, 'reload schema';

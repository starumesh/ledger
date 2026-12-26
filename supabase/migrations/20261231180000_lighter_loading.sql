-- Lighter loading: each screen asks for one month, with everything before it already added up here.
-- Paste this into the Supabase SQL editor after every earlier file. Running it twice is harmless.
-- It adds functions and two indexes, and lets the own-row rules use the indexes. No saved entry is changed.

do $$
begin
  if to_regprocedure('public.save_expense(uuid, boolean, jsonb, date, uuid)') is null then
    raise exception using message = 'Run this file before this one: 20261231150000_safe_payments.sql';
  end if;
end $$;

create index if not exists expenses_user_purchase_idx on public.expenses (user_id, purchase_date) where payment_method = 'credit_card';
create index if not exists expenses_user_confirm_idx on public.expenses (user_id) where to_confirm;

-- ---------------------------------------------------------------- Own-row policies that can use the indexes

-- The rules stay the same: a person reaches only their own rows. Since accounts need approval, each table has two policies,
-- and the database then trusts an index for the second only when it is sure that the condition gives nothing away. It is not
-- sure of the way auth.uid() is written, so every question read the rows of all accounts. Asked for once, as (select auth.uid()),
-- it is a plain value, and only the person's own rows are read.
do $$
declare
  p record;
  c_plain constant text := 'auth.uid()';
  c_once constant text := '(select auth.uid())';
begin
  for p in
    select tablename, policyname, qual, with_check from pg_policies
    where schemaname = 'public' and permissive = 'PERMISSIVE'
      and coalesce(qual, '') || coalesce(with_check, '') like '%auth.uid()%' and coalesce(qual, '') || coalesce(with_check, '') !~* 'select auth\.uid\(\)'
  loop
    execute format('alter policy %I on public.%I', p.policyname, p.tablename)
      || coalesce(' using (' || replace(p.qual, c_plain, c_once) || ')', '')
      || coalesce(' with check (' || replace(p.with_check, c_plain, c_once) || ')', '');
  end loop;
end $$;

-- Every function here runs as the caller, so the own-row and approval policies apply.

-- ---------------------------------------------------------------- Parts that several screens use

-- Whole entries, in the shape the app reads, with what is kept beside them.
create or replace function public.expense_rows(p_ids uuid[])
returns jsonb
language sql
stable
security invoker
set search_path = public
as $fn$
  select coalesce(jsonb_agg(to_jsonb(v) || jsonb_build_object(
    'to_confirm', e.to_confirm, 'investment_id', e.investment_id, 'investment_included', e.investment_included, 'added_by_name', e.added_by_name
  ) order by v.id), '[]'::jsonb)
  from public.expenses_v v join public.expenses e on e.id = v.id
  where v.id = any (p_ids);
$fn$;

create or replace function public.income_rows(p_ids uuid[])
returns jsonb
language sql
stable
security invoker
set search_path = public
as $fn$
  select coalesce(jsonb_agg(to_jsonb(v) || jsonb_build_object(
    'to_confirm', i.to_confirm, 'investment_id', i.investment_id, 'investment_included', i.investment_included, 'added_by_name', i.added_by_name
  ) order by v.id), '[]'::jsonb)
  from public.income_v v join public.income_entries i on i.id = v.id
  where v.id = any (p_ids);
$fn$;

-- Card purchases and payments, to work out what is owed on each bill. A payment clears the oldest bill first, so all of
-- them count, but old ones only as one total for each bill. Kept one by one are the purchases on bills due in p_month and
-- on bills that have a purchase made in p_month. Leave p_month out to get totals only.
-- A total says when its purchases were made only as closely as cardMonth and cardHealth in the app need: by day for the
-- days around the month's bill, and otherwise as before or after them.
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
      where user_id = auth.uid() and payment_method = 'credit_card' and coalesce(due_date, billing_date) between v_start and v_end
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
        where user_id = auth.uid() and payment_method = 'credit_card' and card_id is not null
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

-- Money in and out of each account, as one total for each month. The current month has one up to p_today and one after it.
-- Money from before an account's opening day is part of its opening balance, so it is left out.
create or replace function public.account_activity(p_today date)
returns jsonb
language sql
stable
security invoker
set search_path = public
as $fn$
  with moved as (
    select account_id, 'received' as kind, actual_amount as amount, actual_date as day
    from public.income_entries
    where user_id = auth.uid() and status = 'received' and account_id is not null and actual_date is not null and actual_amount is not null
    union all
    select account_id, 'received', amount, payment_date from public.receivable_repayments where user_id = auth.uid()
    union all
    select p.account_id, 'spent', p.amount, p.payment_date
    from public.expense_payments p join public.expenses e on e.id = p.expense_id
    where p.user_id = auth.uid() and e.payment_method <> 'credit_card'
    union all
    select account_id, 'spent', amount, payment_date from public.card_statement_payments where user_id = auth.uid()
    union all
    select account_id, 'spent', amount, payment_date from public.loan_installment_payments where user_id = auth.uid()
    union all
    select account_id, 'lent', amount_lent, date_lent from public.receivables where user_id = auth.uid()
  ), totals as (
    select m.account_id, m.kind, sum(m.amount) as amount, max(m.day) as day
    from moved m join public.financial_accounts a on a.id = m.account_id
    where m.day >= a.opening_on
    group by m.account_id, m.kind, date_trunc('month', m.day), m.day <= p_today
  )
  select coalesce(jsonb_agg(to_jsonb(t) order by t.day, t.account_id, t.kind), '[]'::jsonb) from totals t;
$fn$;

create or replace function public.statement_upload_rows()
returns jsonb
language sql
stable
security invoker
set search_path = public
as $fn$
  select coalesce(jsonb_agg(jsonb_build_object(
    'id', id, 'card_id', card_id, 'account_id', account_id, 'month', month, 'statement_date', statement_date, 'due_date', due_date,
    'amount_due', amount_due, 'outstanding', outstanding, 'spent', spent, 'received', received, 'updated_at', updated_at
  ) order by id), '[]'::jsonb)
  from public.statement_uploads where user_id = auth.uid();
$fn$;

create or replace function public.account_rows()
returns jsonb
language sql
stable
security invoker
set search_path = public
as $fn$
  select coalesce(jsonb_agg(jsonb_build_object(
    'id', id, 'name', name, 'kind', kind, 'opening_balance', opening_balance, 'opening_on', opening_on, 'enabled', enabled
  ) order by name), '[]'::jsonb)
  from public.financial_accounts where user_id = auth.uid();
$fn$;

-- EMIs not paid yet and due up to a date, and what the app needs to know of their loans to tell which are still owed.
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
      select coalesce(jsonb_agg(jsonb_build_object('id', l.id, 'status', l.status, 'statement_due', l.statement_due)), '[]'::jsonb)
      from public.loans l where l.user_id = auth.uid()
    )
  );
$fn$;

-- ---------------------------------------------------------------- One function for each screen

-- Everything the Ledger shows for one month. p_through is the last day that reminders look ahead to.
create or replace function public.ledger_screen(p_month date, p_today date, p_through date)
returns jsonb
language plpgsql
stable
security invoker
set search_path = public
as $fn$
declare
  v_me uuid := auth.uid();
  v_start date := date_trunc('month', p_month)::date;
  v_end date := (v_start + interval '1 month' - interval '1 day')::date;
  -- The current month also lists repeating entries that earlier months left unconfirmed.
  v_current boolean := v_start = date_trunc('month', p_today)::date;
  v_expenses uuid[];
  v_income uuid[];
begin
  if v_me is null then
    raise exception 'Not authenticated';
  end if;

  with waiting as (
    select e.id, lower(trim(e.name)) as type, e.card_id,
      case when e.payment_method = 'credit_card' then coalesce(e.purchase_date, e.billing_date) else coalesce(e.due_date, e.billing_date) end as day
    from public.expenses e
    where v_current and e.user_id = v_me and e.to_confirm and e.recurring_rule_id is not null
      and not exists (select 1 from public.expense_payments p where p.expense_id = e.id)
  ), late as (
    select * from waiting where day < v_start
  )
  select array_agg(id) into v_expenses from (
    select id from public.expenses
    where user_id = v_me and payment_method <> 'credit_card' and (billing_date between v_start and v_end or due_date between v_start and v_end)
    union
    select id from public.expenses
    where user_id = v_me and payment_method = 'credit_card'
      and (purchase_date between v_start and v_end or (purchase_date is null and billing_date between v_start and v_end))
    union
    select id from late
    union
    -- Entries typed in by hand in the same month, which may be the same money.
    select e.id from late l join public.expenses e on e.user_id = v_me and e.recurring_rule_id is null
      and e.card_id is not distinct from l.card_id and (l.card_id is not null or lower(trim(e.name)) = l.type)
      and date_trunc('month', case when e.payment_method = 'credit_card' then coalesce(e.purchase_date, e.billing_date) else coalesce(e.due_date, e.billing_date) end) = date_trunc('month', l.day)
  ) found;

  with late as (
    select id, lower(trim(source)) as type, expected_date as day from public.income_entries
    where v_current and user_id = v_me and to_confirm and recurring_rule_id is not null and status <> 'received' and expected_date < v_start
  )
  select array_agg(id) into v_income from (
    select id from public.income_entries
    where user_id = v_me and (expected_date between v_start and v_end or actual_date between v_start and v_end)
    union
    select id from late
    union
    select i.id from late l join public.income_entries i on i.user_id = v_me and i.recurring_rule_id is null
      and lower(trim(i.source)) = l.type and date_trunc('month', i.expected_date) = date_trunc('month', l.day)
  ) found;

  return jsonb_build_object(
    'report', public.month_report(v_start),
    'expenses', public.expense_rows(v_expenses),
    'income', public.income_rows(v_income),
    'card_activity', public.card_activity(v_start, p_today),
    'account_activity', public.account_activity(p_today),
    'uploads', public.statement_upload_rows(),
    'emis', public.emi_tracker(v_start),
    'cards', public.card_overview(),
    'loans', public.loan_overview(),
    'accounts', public.account_rows(),
    'unpaid', public.unpaid_emi_rows(p_through),
    'card_payments', (
      select coalesce(jsonb_agg(jsonb_build_object(
        'id', p.id, 'card_id', s.card_id, 'account_id', p.account_id, 'amount', p.amount, 'payment_date', p.payment_date, 'updated_at', p.updated_at,
        'statement_date', s.statement_date, 'due_date', s.due_date
      ) order by p.id), '[]'::jsonb)
      from public.card_statement_payments p join public.card_statements s on s.id = p.statement_id
      where p.user_id = v_me and p.payment_date between v_start and v_end
    ),
    -- Those of the month, and every one that is not fully repaid.
    'receivables', (
      select coalesce(jsonb_agg(to_jsonb(r) order by r.id), '[]'::jsonb) from public.receivables_v r
      where r.user_id = v_me and (r.outstanding > 0 or r.date_lent between v_start and v_end or r.expected_repayment_date between v_start and v_end)
    ),
    'receivable_names', (select coalesce(jsonb_agg(distinct person_name), '[]'::jsonb) from public.receivables where user_id = v_me),
    'categories', (
      select coalesce(jsonb_agg(jsonb_build_object('id', id, 'name', name, 'kind', kind, 'enabled', enabled, 'is_system', is_system) order by kind, name), '[]'::jsonb)
      from public.categories where user_id = v_me
    ),
    'people', (select coalesce(jsonb_agg(jsonb_build_object('id', id, 'name', name) order by name), '[]'::jsonb) from public.people where user_id = v_me),
    'opening', (select opening_balance from public.month_opening_balances where user_id = v_me and month_start = v_start),
    'widgets', (select widgets from public.dashboard_preferences where user_id = v_me),
    'investments', (select coalesce(jsonb_agg(to_jsonb(i) order by i.name), '[]'::jsonb) from public.investments i where i.user_id = v_me)
  );
end;
$fn$;

-- What is due soon, for the bell on every other screen.
create or replace function public.reminder_activity(p_today date, p_through date)
returns jsonb
language sql
stable
security invoker
set search_path = public
as $fn$
  select jsonb_build_object(
    'widgets', (select widgets from public.dashboard_preferences where user_id = auth.uid()),
    'cards', (select coalesce(jsonb_agg(jsonb_build_object('id', id, 'name', name)), '[]'::jsonb) from public.credit_cards where user_id = auth.uid()),
    'card_activity', public.card_activity(null, p_today),
    'uploads', public.statement_upload_rows(),
    'unpaid', public.unpaid_emi_rows(p_through)
  );
$fn$;

-- What each account holds today, for savings pots.
create or replace function public.balance_activity(p_today date)
returns jsonb
language sql
stable
security invoker
set search_path = public
as $fn$
  select jsonb_build_object('accounts', public.account_rows(), 'account_activity', public.account_activity(p_today), 'uploads', public.statement_upload_rows());
$fn$;

-- Entries about investments, with their payments. The app gives the entry names that count, in small letters.
create or replace function public.investment_activity(p_paid_in text[], p_returns text[])
returns jsonb
language plpgsql
stable
security invoker
set search_path = public
as $fn$
declare
  v_expenses uuid[];
  v_income uuid[];
begin
  select array_agg(e.id) into v_expenses
  from public.expenses e left join public.categories c on c.id = e.category_id
  where e.user_id = auth.uid() and e.payment_method <> 'credit_card'
    and (e.investment_id is not null or lower(trim(e.name)) = any (p_paid_in) or lower(trim(c.name)) = any (p_paid_in));
  select array_agg(i.id) into v_income
  from public.income_entries i left join public.categories c on c.id = i.category_id
  where i.user_id = auth.uid()
    and (i.investment_id is not null or lower(trim(i.source)) = any (p_returns) or lower(trim(c.name)) = any (p_returns));
  return jsonb_build_object(
    'accounts', public.account_rows(),
    'expenses', public.expense_rows(v_expenses),
    'income', public.income_rows(v_income),
    'payments', (
      select coalesce(jsonb_agg(jsonb_build_object('id', id, 'expense_id', expense_id, 'account_id', account_id, 'amount', amount, 'payment_date', payment_date, 'created_at', created_at) order by id), '[]'::jsonb)
      from public.expense_payments where expense_id = any (v_expenses)
    )
  );
end;
$fn$;

-- The Insights breakdowns for a range of days. Money invested is given payment by payment for every month the range
-- touches, because the chart splits each whole month.
create or replace function public.insights_activity(p_start date, p_end date, p_paid_in text[])
returns jsonb
language plpgsql
stable
security invoker
set search_path = public
as $fn$
declare
  v_me uuid := auth.uid();
  v_from date := date_trunc('month', p_start)::date;
  v_to date := (date_trunc('month', p_end) + interval '1 month' - interval '1 day')::date;
  v_investing uuid[];
  v_paid uuid[];
begin
  select coalesce(array_agg(e.id), '{}') into v_investing
  from public.expenses e left join public.categories c on c.id = e.category_id
  where e.user_id = v_me and e.payment_method <> 'credit_card'
    and (e.investment_id is not null or lower(trim(e.name)) = any (p_paid_in) or lower(trim(c.name)) = any (p_paid_in));
  select coalesce(array_agg(distinct expense_id), '{}') into v_paid
  from public.expense_payments where expense_id = any (v_investing) and payment_date between v_from and v_to;
  return jsonb_build_object(
    'expenses', public.expense_rows(v_paid),
    'payments', (
      select coalesce(jsonb_agg(jsonb_build_object('id', id, 'expense_id', expense_id, 'account_id', account_id, 'amount', amount, 'payment_date', payment_date, 'created_at', created_at) order by id), '[]'::jsonb)
      from public.expense_payments where expense_id = any (v_paid) and payment_date between v_from and v_to
    ),
    'investments', (select coalesce(jsonb_agg(to_jsonb(i) order by i.name), '[]'::jsonb) from public.investments i where i.user_id = v_me),
    'cards', (
      select coalesce(jsonb_agg(jsonb_build_object('name', c.name, 'amount', t.amount)), '[]'::jsonb)
      from (
        select card_id, sum(amount) as amount from public.expenses
        where user_id = v_me and payment_method = 'credit_card' and coalesce(purchase_date, billing_date) between p_start and p_end
        group by card_id
      ) t join public.credit_cards c on c.id = t.card_id
    ),
    'accounts', (
      select coalesce(jsonb_agg(jsonb_build_object('name', a.name, 'amount', t.amount)), '[]'::jsonb)
      from (
        select account_id, sum(amount) as amount from public.expense_payments
        where user_id = v_me and payment_date between p_start and p_end and expense_id <> all (v_investing)
        group by account_id
      ) t join public.financial_accounts a on a.id = t.account_id
    ),
    'people', (
      select coalesce(jsonb_agg(to_jsonb(t)), '[]'::jsonb)
      from (
        select trim(e.person_name) as name, sum(e.amount) as amount from public.expenses e
        where e.user_id = v_me and trim(e.person_name) <> ''
          and case when e.payment_method = 'credit_card' then coalesce(e.purchase_date, e.billing_date) else e.billing_date end between p_start and p_end
          -- An investment counts as one once some of it is paid.
          and not (e.id = any (v_investing) and exists (select 1 from public.expense_payments p where p.expense_id = e.id))
        group by trim(e.person_name)
      ) t
    )
  );
end;
$fn$;

do $$
declare
  f text;
begin
  foreach f in array array[
    'expense_rows(uuid[])', 'income_rows(uuid[])', 'card_activity(date, date)', 'account_activity(date)', 'statement_upload_rows()', 'account_rows()', 'unpaid_emi_rows(date)',
    'ledger_screen(date, date, date)', 'reminder_activity(date, date)', 'balance_activity(date)', 'investment_activity(text[], text[])', 'insights_activity(date, date, text[])'
  ] loop
    execute format('revoke all on function public.%s from public, anon', f);
    execute format('grant execute on function public.%s to authenticated', f);
  end loop;
end $$;

notify pgrst, 'reload schema';

-- Insights by account, card, person and loan.
-- The publish workflow runs this. By hand, paste it into the Supabase SQL editor after every earlier file. Running it twice
-- is harmless. It only adds a function that reads, so no entry is changed.

do $$
begin
  if to_regprocedure('public.card_purchase_balances(date, boolean)') is null then
    raise exception using message = 'Run this file before this one: 20270113090000_confirmed_card_bills.sql';
  end if;
end $$;

-- Every entry from p_start to p_end, one row for each thing that happened, and what each account, card, loan and person
-- stands at on p_end, or on p_today when that is sooner. src/domain/itemInsights.ts adds them up.
create or replace function public.item_insights(p_start date, p_end date, p_today date, p_paid_in text[])
returns jsonb
language plpgsql
stable
security invoker
set search_path = public
as $fn$
declare
  v_me uuid := auth.uid();
  v_as_of date := least(p_end, p_today);
  v_investing uuid[];
begin
  -- The same rule as insights_activity.
  select coalesce(array_agg(e.id), '{}') into v_investing
  from public.expenses e left join public.categories c on c.id = e.category_id
  where e.user_id = v_me and e.payment_method <> 'credit_card'
    and (e.investment_id is not null or lower(trim(e.name)) = any (p_paid_in) or lower(trim(c.name)) = any (p_paid_in));

  return jsonb_build_object(
    'as_of', v_as_of,
    'entries', (
      with rows as (
        select i.id, 'received' as kind, i.actual_date as day, i.actual_amount as amount, i.source as name, coalesce(i.notes, i.description) as notes, c.name as category,
          i.account_id, null::uuid as to_account_id, null::uuid as card_id, null::uuid as loan_id, null::text as person, null::numeric as principal, null::numeric as interest, false as waiting
        from public.income_entries i left join public.categories c on c.id = i.category_id
        where i.user_id = v_me and i.status = 'received' and i.actual_amount > 0 and i.actual_date between p_start and p_end
        union all
        select p.id, case when e.id = any (v_investing) then 'invested' else 'paid' end, p.payment_date, p.amount, e.name, e.notes, c.name,
          p.account_id, null, null, null, null, null, null, false
        from public.expense_payments p join public.expenses e on e.id = p.expense_id left join public.categories c on c.id = e.category_id
        where p.user_id = v_me and e.payment_method <> 'credit_card' and p.payment_date between p_start and p_end
        union all
        -- A bill with a person counts whole on its own date, as under Expenses by person / vendor. When it is paid is in the rows above.
        select e.id, 'bill', e.billing_date, e.amount, e.name, e.notes, c.name, null, null, null, null, trim(e.person_name), null, null, e.to_confirm and e.recurring_rule_id is not null
        from public.expenses e left join public.categories c on c.id = e.category_id
        where e.user_id = v_me and e.payment_method <> 'credit_card' and trim(e.person_name) <> '' and e.billing_date between p_start and p_end
          and not (e.id = any (v_investing) and exists (select 1 from public.expense_payments p where p.expense_id = e.id))
        union all
        select e.id, 'purchase', coalesce(e.purchase_date, e.billing_date), e.amount, e.name, e.notes, c.name, null, null, e.card_id, null, nullif(trim(e.person_name), ''), null, null, e.to_confirm and e.recurring_rule_id is not null
        from public.expenses e left join public.categories c on c.id = e.category_id
        where e.user_id = v_me and e.payment_method = 'credit_card' and coalesce(e.purchase_date, e.billing_date) between p_start and p_end
        union all
        select p.id, 'card-bill', p.payment_date, p.amount, null, null, null, p.account_id, null, s.card_id, null, null, null, null, false
        from public.card_statement_payments p join public.card_statements s on s.id = p.statement_id
        where p.user_id = v_me and p.payment_date between p_start and p_end
        union all
        select p.id, 'emi', p.payment_date, p.amount, null, null, null, p.account_id, null, null, p.loan_id, null, p.principal_applied, p.interest_applied, false
        from public.loan_installment_payments p
        where p.user_id = v_me and p.payment_date between p_start and p_end
        union all
        select r.id, 'lent', r.date_lent, r.amount_lent, null, r.notes, null, r.account_id, null, null, null, trim(r.person_name), null, null, false
        from public.receivables r
        where r.user_id = v_me and r.date_lent between p_start and p_end
        union all
        select p.id, 'repaid', p.payment_date, p.amount, null, p.notes, null, p.account_id, null, null, null, trim(r.person_name), null, null, false
        from public.receivable_repayments p join public.receivables r on r.id = p.receivable_id
        where p.user_id = v_me and p.payment_date between p_start and p_end
        union all
        select t.id, 'moved', t.moved_on, t.amount, null, t.notes, null, t.from_account_id, t.to_account_id, null, null, null, null, null, false
        from public.account_transfers t
        where t.user_id = v_me and t.moved_on between p_start and p_end
        union all
        -- What a statement shows beyond the entries, on the last day of its month.
        select g.account_id, 'statement-in', g.month_end, g.received_missing, null, null, null, g.account_id, null, null, null, null, null, null, false
        from public.account_statement_gaps() g where g.received_missing > 0 and g.month_end between p_start and p_end
        union all
        select g.account_id, 'statement-out', g.month_end, g.spent_missing, null, null, null, g.account_id, null, null, null, null, null, null, false
        from public.account_statement_gaps() g where g.spent_missing > 0 and g.month_end between p_start and p_end
      )
      select coalesce(jsonb_agg(to_jsonb(r) order by r.day desc, r.kind, r.id), '[]'::jsonb) from rows r
    ),
    'accounts', (
      with moved as (
        select i.account_id, i.actual_amount as amount, i.actual_date as day from public.income_entries i where i.user_id = v_me and i.status = 'received'
        union all select r.account_id, r.amount, r.payment_date from public.receivable_repayments r where r.user_id = v_me
        union all select p.account_id, -p.amount, p.payment_date from public.expense_payments p join public.expenses e on e.id = p.expense_id where p.user_id = v_me and e.payment_method <> 'credit_card'
        union all select p.account_id, -p.amount, p.payment_date from public.card_statement_payments p where p.user_id = v_me
        union all select p.account_id, -p.amount, p.payment_date from public.loan_installment_payments p where p.user_id = v_me
        union all select r.account_id, -r.amount_lent, r.date_lent from public.receivables r where r.user_id = v_me
        union all select t.from_account_id, -t.amount, t.moved_on from public.account_transfers t where t.user_id = v_me
        union all select t.to_account_id, t.amount, t.moved_on from public.account_transfers t where t.user_id = v_me
        union all select g.account_id, g.received_missing - g.spent_missing, g.month_end from public.account_statement_gaps() g
      )
      select coalesce(jsonb_agg(jsonb_build_object(
        'id', a.id, 'name', a.name, 'last_four', a.last_four, 'enabled', a.enabled, 'opening_on', a.opening_on,
        'balance', case when v_as_of >= a.opening_on - 1 then a.opening_balance + coalesce((
          select sum(m.amount) from moved m where m.account_id = a.id and m.day between a.opening_on and v_as_of
        ), 0) end
      ) order by a.name, a.id), '[]'::jsonb)
      from public.financial_accounts a where a.user_id = v_me
    ),
    'cards', (
      with owed as (
        select b.card_id, sum(b.balance) as amount
        from public.card_purchase_balances(v_as_of) b
        left join public.expenses e on e.id = b.expense_id
        left join public.statement_uploads u on u.id = b.expense_id
        where coalesce(e.purchase_date, e.billing_date, least(u.statement_date, (u.entered_at at time zone 'Asia/Kolkata')::date)) <= v_as_of
        group by b.card_id
      )
      select coalesce(jsonb_agg(jsonb_build_object('id', c.id, 'name', c.name, 'last_four', c.last_four, 'enabled', c.enabled, 'owed', coalesce(o.amount, 0)) order by c.name, c.id), '[]'::jsonb)
      from public.credit_cards c left join owed o on o.card_id = c.id where c.user_id = v_me
    ),
    'loans', (
      select coalesce(jsonb_agg(jsonb_build_object(
        'id', l.id, 'name', l.name, 'last_four', l.last_four, 'enabled', l.removed_on is null and l.status = 'active', 'owed', coalesce(public.loan_owed(l.id, v_as_of), 0),
        'emis_left', case when l.removed_on is not null then 0 else (
          -- The same count as loan_overview.
          select count(*) from public.loan_installments i
          where i.loan_id = l.id and i.status not in ('paid', 'foreclosed') and (l.statement_due is null or i.due_date >= date_trunc('month', l.statement_due))
        ) end
      ) order by l.name, l.id), '[]'::jsonb)
      from public.loans l where l.user_id = v_me
    ),
    'people', (
      select coalesce(jsonb_agg(jsonb_build_object('name', t.name, 'owed', t.owed) order by t.name), '[]'::jsonb)
      from (
        select trim(r.person_name) as name, sum(r.amount_lent - coalesce((
          select sum(p.amount) from public.receivable_repayments p where p.receivable_id = r.id and p.payment_date <= v_as_of
        ), 0)) as owed
        from public.receivables r where r.user_id = v_me and r.date_lent <= v_as_of
        group by trim(r.person_name)
      ) t
    )
  );
end;
$fn$;

revoke all on function public.item_insights(date, date, date, text[]) from public, anon;
grant execute on function public.item_insights(date, date, date, text[]) to authenticated;

notify pgrst, 'reload schema';

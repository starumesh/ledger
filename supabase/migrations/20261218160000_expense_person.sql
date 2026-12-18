alter table public.expenses
  add column if not exists ledger_kind text,
  add column if not exists person_name text;

drop view if exists public.expenses_v;
create view public.expenses_v with (security_invoker = true) as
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
  e.person_name
from public.expenses e
left join public.categories c on c.id = e.category_id and c.user_id = e.user_id
left join lateral (
  select sum(p.amount) as amount_paid, max(p.payment_date) as payment_date
  from public.expense_payments p
  where p.expense_id = e.id
) paid on true;

grant select on public.expenses_v to authenticated;

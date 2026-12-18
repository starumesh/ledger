-- Own-row policies. Authenticated users only. Owners cannot bypass RLS.

do $rls$
declare
  t text;
begin
  foreach t in array array[
    'categories',
    'financial_accounts',
    'credit_cards',
    'recurring_rules',
    'expenses',
    'expense_payments',
    'income_entries',
    'loans',
    'loan_installments',
    'loan_installment_payments',
    'receivables',
    'receivable_repayments',
    'card_statements',
    'card_statement_payments'
  ]
  loop
    execute format('alter table public.%I enable row level security', t);
    execute format('alter table public.%I force row level security', t);
    execute format('drop policy if exists %I on public.%I', t || '_select', t);
    execute format('drop policy if exists %I on public.%I', t || '_insert', t);
    execute format('drop policy if exists %I on public.%I', t || '_update', t);
    execute format('drop policy if exists %I on public.%I', t || '_delete', t);
    execute format(
      'create policy %I on public.%I for select to authenticated using (user_id = auth.uid())',
      t || '_select', t
    );
    execute format(
      'create policy %I on public.%I for insert to authenticated with check (user_id = auth.uid())',
      t || '_insert', t
    );
    execute format(
      'create policy %I on public.%I for update to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid())',
      t || '_update', t
    );
    execute format(
      'create policy %I on public.%I for delete to authenticated using (user_id = auth.uid())',
      t || '_delete', t
    );
  end loop;
end
$rls$;

drop policy if exists categories_delete on public.categories;
create policy categories_delete on public.categories
for delete to authenticated
using (user_id = auth.uid() and is_system = false);

alter table public.profiles enable row level security;
alter table public.profiles force row level security;
drop policy if exists profiles_select on public.profiles;
drop policy if exists profiles_update on public.profiles;
create policy profiles_select on public.profiles
for select to authenticated using (id = auth.uid());
create policy profiles_update on public.profiles
for update to authenticated using (id = auth.uid()) with check (id = auth.uid());

alter table public.dashboard_preferences enable row level security;
alter table public.dashboard_preferences force row level security;
drop policy if exists preferences_select on public.dashboard_preferences;
drop policy if exists preferences_update on public.dashboard_preferences;
create policy preferences_select on public.dashboard_preferences
for select to authenticated using (user_id = auth.uid());
create policy preferences_update on public.dashboard_preferences
for update to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());

grant usage on schema public to anon, authenticated;
revoke all on all tables in schema public from public, anon;
grant select, insert, update, delete on all tables in schema public to authenticated;
grant select on public.expenses_v, public.income_v, public.receivables_v, public.loan_installments_v to authenticated;

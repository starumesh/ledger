alter table public.recurring_rules
  add column if not exists person_name text;

alter table public.card_statement_payments
  add column if not exists updated_at timestamptz;

update public.card_statement_payments
set updated_at = created_at
where updated_at is null;

alter table public.card_statement_payments
  alter column updated_at set default now(),
  alter column updated_at set not null;

drop trigger if exists card_statement_payments_touch on public.card_statement_payments;
create trigger card_statement_payments_touch before update on public.card_statement_payments
for each row execute function public.touch_updated_at();

create or replace function public.materialize_recurring(p_through date)
returns integer
language plpgsql
security invoker
set search_path = public
as $fn$
declare
  v_rule public.recurring_rules%rowtype;
  v_date date;
  v_count integer := 0;
  v_guard integer;
begin
  for v_rule in
    select * from public.recurring_rules
    where user_id = auth.uid() and enabled = true and start_date <= p_through
  loop
    v_date := v_rule.start_date;
    v_guard := 0;
    while v_date <= least(p_through, coalesce(v_rule.end_date, p_through)) and v_guard < 500 loop
      if v_rule.kind = 'expense' and v_rule.payment_method is not null then
        insert into public.expenses (
          category_id, account_id, card_id, recurring_rule_id, name, amount, payment_method,
          billing_date, due_date, notes, person_name
        )
        select v_rule.category_id, v_rule.account_id, v_rule.card_id, v_rule.id, v_rule.name,
          v_rule.amount, v_rule.payment_method, v_date, v_date, v_rule.notes, v_rule.person_name
        where not exists (
          select 1 from public.expenses e where e.recurring_rule_id = v_rule.id and e.due_date = v_date
        );
        v_count := v_count + 1;
      elsif v_rule.kind = 'income' then
        insert into public.income_entries (
          category_id, account_id, recurring_rule_id, source, expected_amount, expected_date, notes, status
        )
        select v_rule.category_id, v_rule.account_id, v_rule.id, v_rule.name, v_rule.amount, v_date, v_rule.notes, 'expected'
        where not exists (
          select 1 from public.income_entries i where i.recurring_rule_id = v_rule.id and i.expected_date = v_date
        );
        v_count := v_count + 1;
      end if;
      v_date := case v_rule.cadence
        when 'weekly' then v_date + 7
        when 'monthly' then (v_date + interval '1 month')::date
        else (v_date + interval '1 year')::date
      end;
      v_guard := v_guard + 1;
    end loop;
  end loop;
  return v_count;
end;
$fn$;

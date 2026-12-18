-- Ledger schema. Money is numeric. Dates are civil dates.
-- Supabase already provides the auth schema, anon, and authenticated.
-- A local test database creates those objects before running this file.
-- gen_random_uuid() is available on Supabase without a separate extension statement.

do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'anon') then
    create role anon nologin;
  end if;
  if not exists (select 1 from pg_roles where rolname = 'authenticated') then
    create role authenticated nologin;
  end if;
end $$;

create or replace function public.touch_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

create or replace function public.set_user_id()
returns trigger
language plpgsql
as $$
begin
  if auth.uid() is not null then
    new.user_id := auth.uid();
  elsif new.user_id is null then
    raise exception 'Not authenticated';
  end if;
  return new;
end;
$$;

create table public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  username text not null,
  email text not null,
  display_name text,
  preferred_currency text not null default 'INR' check (preferred_currency ~ '^[A-Z]{3}$'),
  timezone text not null default 'Asia/Kolkata',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint username_format check (username ~ '^[A-Za-z0-9_]{3,30}$')
);

create unique index profiles_username_lower_idx on public.profiles (lower(username));
create index profiles_email_idx on public.profiles (email);

create table public.categories (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade,
  name text not null check (char_length(trim(name)) > 0),
  kind text not null check (kind in ('income', 'expense')),
  enabled boolean not null default true,
  is_system boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (user_id, kind, name),
  unique (id, user_id)
);

create table public.financial_accounts (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade,
  name text not null check (char_length(trim(name)) > 0),
  kind text not null check (kind in ('cash', 'bank', 'upi')),
  opening_balance numeric(14,2) not null default 0,
  opening_on date not null,
  enabled boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (id, user_id)
);

create table public.credit_cards (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade,
  name text not null,
  bank text not null,
  credit_limit numeric(14,2) not null check (credit_limit >= 0),
  billing_day integer not null check (billing_day between 1 and 28),
  due_day integer not null check (due_day between 1 and 28),
  enabled boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (id, user_id)
);

create table public.recurring_rules (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade,
  kind text not null check (kind in ('expense', 'income')),
  cadence text not null check (cadence in ('weekly', 'monthly', 'yearly')),
  start_date date not null,
  end_date date,
  name text not null,
  category_id uuid,
  account_id uuid,
  card_id uuid,
  payment_method text check (payment_method in ('cash', 'upi', 'bank', 'credit_card')),
  amount numeric(14,2) not null check (amount > 0),
  notes text,
  enabled boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (id, user_id),
  constraint recurring_method_target check (
    (payment_method = 'credit_card' and card_id is not null and account_id is null)
    or (payment_method is distinct from 'credit_card' and card_id is null)
    or kind = 'income'
  )
);

create table public.expenses (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade,
  category_id uuid,
  account_id uuid,
  card_id uuid,
  recurring_rule_id uuid,
  name text not null check (char_length(trim(name)) > 0),
  amount numeric(14,2) not null check (amount > 0),
  payment_method text not null check (payment_method in ('cash', 'upi', 'bank', 'credit_card')),
  billing_date date not null,
  due_date date,
  notes text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (id, user_id),
  unique (recurring_rule_id, due_date),
  constraint expenses_card_method check (
    (payment_method = 'credit_card' and card_id is not null and account_id is null)
    or (payment_method <> 'credit_card' and card_id is null)
  )
);

create table public.expense_payments (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade,
  expense_id uuid not null,
  account_id uuid not null,
  amount numeric(14,2) not null check (amount > 0),
  payment_date date not null,
  created_at timestamptz not null default now(),
  unique (id, user_id)
);

create table public.income_entries (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade,
  category_id uuid,
  account_id uuid,
  recurring_rule_id uuid,
  source text not null check (char_length(trim(source)) > 0),
  description text,
  expected_amount numeric(14,2) not null check (expected_amount > 0),
  actual_amount numeric(14,2) check (actual_amount is null or actual_amount >= 0),
  expected_date date not null,
  actual_date date,
  status text not null default 'expected' check (status in ('expected', 'received', 'delayed')),
  notes text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (id, user_id),
  unique (recurring_rule_id, expected_date),
  constraint income_received_ok check (
    status <> 'received' or (actual_date is not null and actual_amount is not null and account_id is not null)
  )
);

create table public.loans (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade,
  name text not null,
  lender text not null,
  loan_account text,
  loan_type text not null check (loan_type in ('home', 'personal', 'car', 'education', 'consumer', 'business', 'other')),
  original_amount numeric(14,2) not null check (original_amount > 0),
  annual_interest_rate numeric(7,4) not null check (annual_interest_rate >= 0 and annual_interest_rate <= 100),
  start_date date not null,
  end_date date not null,
  tenure_months integer not null check (tenure_months > 0 and tenure_months <= 600),
  emi_amount numeric(14,2) not null check (emi_amount > 0),
  emi_start_date date not null,
  emi_due_day integer not null check (emi_due_day between 1 and 28),
  status text not null default 'active' check (status in ('active', 'completed', 'foreclosed')),
  foreclosure_amount numeric(14,2) check (foreclosure_amount is null or foreclosure_amount >= 0),
  foreclosure_date date,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (id, user_id)
);

create table public.loan_installments (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade,
  loan_id uuid not null,
  installment_number integer not null check (installment_number > 0),
  due_date date not null,
  opening_principal numeric(14,2) not null check (opening_principal >= 0),
  principal_component numeric(14,2) not null check (principal_component >= 0),
  interest_component numeric(14,2) not null check (interest_component >= 0),
  emi_amount numeric(14,2) not null check (emi_amount >= 0),
  closing_principal numeric(14,2) not null check (closing_principal >= 0),
  amount_paid numeric(14,2) not null default 0 check (amount_paid >= 0),
  payment_date date,
  status text not null default 'upcoming' check (status in ('upcoming', 'paid', 'partial', 'overdue', 'foreclosed')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (loan_id, installment_number),
  unique (id, user_id)
);

create table public.loan_installment_payments (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade,
  loan_id uuid not null,
  installment_id uuid,
  account_id uuid not null,
  amount numeric(14,2) not null check (amount > 0),
  interest_applied numeric(14,2) not null check (interest_applied >= 0),
  principal_applied numeric(14,2) not null check (principal_applied >= 0),
  payment_date date not null,
  kind text not null check (kind in ('emi', 'partial', 'prepayment', 'foreclosure')),
  created_at timestamptz not null default now(),
  unique (id, user_id),
  constraint loan_pay_split check (round(interest_applied + principal_applied, 2) = round(amount, 2))
);

create table public.receivables (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade,
  account_id uuid not null,
  person_name text not null check (char_length(trim(person_name)) > 0),
  amount_lent numeric(14,2) not null check (amount_lent > 0),
  date_lent date not null,
  expected_repayment_date date,
  notes text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (id, user_id)
);

create table public.receivable_repayments (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade,
  receivable_id uuid not null,
  account_id uuid not null,
  amount numeric(14,2) not null check (amount > 0),
  payment_date date not null,
  notes text,
  created_at timestamptz not null default now(),
  unique (id, user_id)
);

create table public.card_statements (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade,
  card_id uuid not null,
  statement_date date not null,
  due_date date not null,
  total_due numeric(14,2) not null check (total_due >= 0),
  minimum_due numeric(14,2) not null check (minimum_due >= 0 and minimum_due <= total_due),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (id, user_id)
);

create table public.card_statement_payments (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade,
  statement_id uuid not null,
  account_id uuid not null,
  amount numeric(14,2) not null check (amount > 0),
  payment_date date not null,
  created_at timestamptz not null default now(),
  unique (id, user_id)
);

create table public.dashboard_preferences (
  user_id uuid primary key references public.profiles (id) on delete cascade,
  widgets jsonb not null default jsonb_build_object(
    'expectedIncome', true,
    'expenses', true,
    'upcomingDues', true,
    'outstandingDebt', true,
    'receivables', true,
    'projected', true,
    'available', true,
    'chart', true,
    'upcoming', true,
    'emi', true
  ),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- Same-user foreign keys. Match simple: a null optional id skips the check.
alter table public.recurring_rules
  add constraint recurring_category_user_fk foreign key (category_id, user_id) references public.categories (id, user_id),
  add constraint recurring_account_user_fk foreign key (account_id, user_id) references public.financial_accounts (id, user_id),
  add constraint recurring_card_user_fk foreign key (card_id, user_id) references public.credit_cards (id, user_id);

alter table public.expenses
  add constraint expenses_category_user_fk foreign key (category_id, user_id) references public.categories (id, user_id),
  add constraint expenses_account_user_fk foreign key (account_id, user_id) references public.financial_accounts (id, user_id),
  add constraint expenses_card_user_fk foreign key (card_id, user_id) references public.credit_cards (id, user_id),
  add constraint expenses_rule_user_fk foreign key (recurring_rule_id, user_id) references public.recurring_rules (id, user_id);

alter table public.expense_payments
  add constraint expense_payments_expense_user_fk foreign key (expense_id, user_id) references public.expenses (id, user_id) on delete cascade,
  add constraint expense_payments_account_user_fk foreign key (account_id, user_id) references public.financial_accounts (id, user_id);

alter table public.income_entries
  add constraint income_category_user_fk foreign key (category_id, user_id) references public.categories (id, user_id),
  add constraint income_account_user_fk foreign key (account_id, user_id) references public.financial_accounts (id, user_id),
  add constraint income_rule_user_fk foreign key (recurring_rule_id, user_id) references public.recurring_rules (id, user_id);

alter table public.loan_installments
  add constraint installments_loan_user_fk foreign key (loan_id, user_id) references public.loans (id, user_id) on delete cascade;

alter table public.loan_installment_payments
  add constraint loan_payments_loan_user_fk foreign key (loan_id, user_id) references public.loans (id, user_id) on delete cascade,
  add constraint loan_payments_installment_user_fk foreign key (installment_id, user_id) references public.loan_installments (id, user_id) on delete cascade,
  add constraint loan_payments_account_user_fk foreign key (account_id, user_id) references public.financial_accounts (id, user_id);

alter table public.receivables
  add constraint receivables_account_user_fk foreign key (account_id, user_id) references public.financial_accounts (id, user_id);

alter table public.receivable_repayments
  add constraint repayment_receivable_user_fk foreign key (receivable_id, user_id) references public.receivables (id, user_id) on delete cascade,
  add constraint repayment_account_user_fk foreign key (account_id, user_id) references public.financial_accounts (id, user_id);

alter table public.card_statements
  add constraint statements_card_user_fk foreign key (card_id, user_id) references public.credit_cards (id, user_id) on delete cascade;

alter table public.card_statement_payments
  add constraint card_pay_statement_user_fk foreign key (statement_id, user_id) references public.card_statements (id, user_id) on delete cascade,
  add constraint card_pay_account_user_fk foreign key (account_id, user_id) references public.financial_accounts (id, user_id);

create index categories_user_kind_idx on public.categories (user_id, kind);
create index accounts_user_idx on public.financial_accounts (user_id);
create index cards_user_idx on public.credit_cards (user_id);
create index expenses_user_due_idx on public.expenses (user_id, due_date);
create index expenses_user_billing_idx on public.expenses (user_id, billing_date);
create index expenses_card_idx on public.expenses (card_id);
create index expense_payments_user_date_idx on public.expense_payments (user_id, payment_date);
create index expense_payments_expense_idx on public.expense_payments (expense_id);
create index income_user_expected_idx on public.income_entries (user_id, expected_date);
create index income_user_actual_idx on public.income_entries (user_id, actual_date);
create index loans_user_idx on public.loans (user_id, status);
create index installments_loan_due_idx on public.loan_installments (loan_id, due_date);
create index installments_user_due_idx on public.loan_installments (user_id, due_date);
create index loan_payments_loan_date_idx on public.loan_installment_payments (loan_id, payment_date);
create index loan_payments_user_date_idx on public.loan_installment_payments (user_id, payment_date);
create index receivables_user_expected_idx on public.receivables (user_id, expected_repayment_date);
create index receivable_repayments_parent_idx on public.receivable_repayments (receivable_id);
create index card_statements_user_due_idx on public.card_statements (user_id, due_date);
create index card_payments_user_date_idx on public.card_statement_payments (user_id, payment_date);

create trigger profiles_touch before update on public.profiles
for each row execute function public.touch_updated_at();

create trigger categories_user before insert on public.categories
for each row execute function public.set_user_id();
create trigger categories_touch before update on public.categories
for each row execute function public.touch_updated_at();

create trigger accounts_user before insert on public.financial_accounts
for each row execute function public.set_user_id();
create trigger accounts_touch before update on public.financial_accounts
for each row execute function public.touch_updated_at();

create trigger cards_user before insert on public.credit_cards
for each row execute function public.set_user_id();
create trigger cards_touch before update on public.credit_cards
for each row execute function public.touch_updated_at();

create trigger rules_user before insert on public.recurring_rules
for each row execute function public.set_user_id();
create trigger rules_touch before update on public.recurring_rules
for each row execute function public.touch_updated_at();

create trigger expenses_user before insert on public.expenses
for each row execute function public.set_user_id();
create trigger expenses_touch before update on public.expenses
for each row execute function public.touch_updated_at();

create trigger expense_payments_user before insert on public.expense_payments
for each row execute function public.set_user_id();

create trigger income_user before insert on public.income_entries
for each row execute function public.set_user_id();
create trigger income_touch before update on public.income_entries
for each row execute function public.touch_updated_at();

create trigger loans_user before insert on public.loans
for each row execute function public.set_user_id();
create trigger loans_touch before update on public.loans
for each row execute function public.touch_updated_at();

create trigger installments_user before insert on public.loan_installments
for each row execute function public.set_user_id();
create trigger installments_touch before update on public.loan_installments
for each row execute function public.touch_updated_at();

create trigger loan_payments_user before insert on public.loan_installment_payments
for each row execute function public.set_user_id();

create trigger receivables_user before insert on public.receivables
for each row execute function public.set_user_id();
create trigger receivables_touch before update on public.receivables
for each row execute function public.touch_updated_at();

create trigger receivable_repayments_user before insert on public.receivable_repayments
for each row execute function public.set_user_id();

create trigger statements_user before insert on public.card_statements
for each row execute function public.set_user_id();
create trigger statements_touch before update on public.card_statements
for each row execute function public.touch_updated_at();

create trigger card_payments_user before insert on public.card_statement_payments
for each row execute function public.set_user_id();

create trigger preferences_touch before update on public.dashboard_preferences
for each row execute function public.touch_updated_at();

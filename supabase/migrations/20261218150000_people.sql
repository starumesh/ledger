-- Paste this into the Supabase SQL editor. It stores people you can pick on a ledger row.

create table if not exists public.people (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade,
  name text not null check (char_length(trim(name)) > 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

drop trigger if exists people_user on public.people;
create trigger people_user before insert on public.people
for each row execute function public.set_user_id();

drop trigger if exists people_touch on public.people;
create trigger people_touch before update on public.people
for each row execute function public.touch_updated_at();

alter table public.people enable row level security;
alter table public.people force row level security;

drop policy if exists people_select on public.people;
drop policy if exists people_insert on public.people;
drop policy if exists people_update on public.people;
drop policy if exists people_delete on public.people;

create policy people_select on public.people for select to authenticated using (user_id = auth.uid());
create policy people_insert on public.people for insert to authenticated with check (user_id = auth.uid());
create policy people_update on public.people for update to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());
create policy people_delete on public.people for delete to authenticated using (user_id = auth.uid());

grant select, insert, update, delete on public.people to authenticated;

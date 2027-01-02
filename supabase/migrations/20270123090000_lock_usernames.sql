-- A username stays as it was chosen at sign-up. People can still change their display name, currency and timezone.
-- Paste this into the Supabase SQL editor after 20270121090000_expense_tags.sql. Running it twice is harmless.
-- It works with the app from before and after this change, so it can be run at any time.
--
-- That no two accounts share a username, whatever the capitals, is kept by the unique index profiles_username_lower_idx.
--
-- To correct someone's username yourself, run this in the SQL editor:
--   update profiles set username = 'new_username' where username = 'old_username';

-- It runs as whoever makes the change, so that it can tell the app from the SQL editor.
create or replace function public.keep_username()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if current_user in ('anon', 'authenticated') then
    raise exception 'A username cannot be changed';
  end if;
  return new;
end;
$$;
revoke all on function public.keep_username() from public, anon, authenticated;

-- An app that was opened before this still sends the username along with the other settings, so the same one is let through.
drop trigger if exists profiles_keep_username on public.profiles;
create trigger profiles_keep_username
before update of username on public.profiles
for each row when (new.username is distinct from old.username)
execute function public.keep_username();

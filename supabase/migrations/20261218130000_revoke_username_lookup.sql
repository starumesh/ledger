-- Signup reports a taken username from the server function. Anonymous and
-- signed-in clients must not probe whether a username exists.
revoke all on function public.username_available(text) from public;
revoke execute on function public.username_available(text) from anon, authenticated;

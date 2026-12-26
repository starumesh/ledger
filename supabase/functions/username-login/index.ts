// Username sign-in stays on the server so the browser never reads a username-to-email map.
// The stored address is the internal Auth identifier from signup, not a mailbox.
//
// The same request can carry one more thing, because each needs the password checked first:
// - email: saves the person's contact email. The password must be their own, not a temporary one.
// - new_password: the password is a temporary one, and this replaces the account's password.
// A temporary password alone never gives a session. The reply only says that a new password must be chosen.
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'

function json(body: unknown, status: number): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json',
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
    },
  })
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return json({ ok: true }, 200)
  if (req.method !== 'POST') return json({ error: 'Method not allowed' }, 405)

  let payload: { username?: unknown; password?: unknown; email?: unknown; new_password?: unknown }
  try {
    payload = await req.json()
  } catch {
    return json({ error: 'Username or password is incorrect.' }, 400)
  }
  if (typeof payload.username !== 'string' || typeof payload.password !== 'string') {
    return json({ error: 'Username or password is incorrect.' }, 400)
  }

  const username = payload.username.trim().toLowerCase()
  const password = payload.password
  const url = Deno.env.get('SUPABASE_URL') ?? ''
  const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? ''
  const anonKey = Deno.env.get('SUPABASE_ANON_KEY') ?? ''
  if (!url || !serviceKey || !anonKey) return json({ error: 'Username sign-in is not configured.' }, 500)
  if (!/^[a-z0-9_]{3,30}$/.test(username) || !password) {
    return json({ error: 'Username or password is incorrect.' }, 401)
  }

  const admin = createClient(url, serviceKey, { auth: { autoRefreshToken: false, persistSession: false } })
  const { data: profile, error } = await admin.from('profiles').select('id, email').eq('username', username).maybeSingle()
  if (error) return json({ error: 'Username sign-in is not configured.' }, 500)
  if (!profile?.email || !profile.email.endsWith('@users.ledger.invalid')) {
    return json({ error: 'No account uses this username with the current sign-in. Create the account again.', code: 'legacy_account' }, 404)
  }

  const anon = createClient(url, anonKey, { auth: { autoRefreshToken: false, persistSession: false } })

  if (typeof payload.new_password === 'string') {
    const next = payload.new_password
    if (next.length < 8 || !/[A-Za-z]/.test(next) || !/\d/.test(next)) {
      return json({ error: 'Password must be at least 8 characters and include a letter and a number.' }, 400)
    }
    const plain = (value: string) => value.toLowerCase().replace(/[^a-z0-9]/g, '')
    if (plain(next) === plain(password)) return json({ error: 'Choose a password that is different from the temporary one.' }, 400)
    const { data: accepted, error: useError } = await admin.rpc('use_temporary_password', { p_user: profile.id, p_password: password })
    if (useError) return json({ error: 'Username sign-in is not configured.' }, 500)
    if (!accepted) return json({ error: 'This temporary password no longer works.', code: 'temporary_expired' }, 401)
    // Supabase Auth ends every session of the account when its password is replaced this way.
    const { error: changeError } = await admin.auth.admin.updateUserById(profile.id, { password: next })
    const { error: finishError } = await admin.rpc('finish_temporary_password', { p_user: profile.id, p_changed: !changeError })
    if (finishError) console.error('Finishing the temporary password failed:', finishError)
    if (changeError) {
      if (changeError.code === 'weak_password') return json({ error: 'That password is too easy to guess. Choose another one.' }, 400)
      console.error('Changing the password failed:', changeError)
      return json({ error: 'Could not change the password.' }, 500)
    }
    const { data, error: signError } = await anon.auth.signInWithPassword({ email: profile.email, password: next })
    if (signError || !data.session) return json({ error: 'The password was changed.', code: 'password_changed' }, 500)
    const { error: othersError } = await admin.auth.admin.signOut(data.session.access_token, 'others')
    if (othersError) console.error('Signing out other devices failed:', othersError)
    return json({ access_token: data.session.access_token, refresh_token: data.session.refresh_token }, 200)
  }

  const { data, error: signError } = await anon.auth.signInWithPassword({ email: profile.email, password })
  if (signError || !data.session) {
    if (signError && /email not confirmed/i.test(signError.message)) return json({ error: 'Email not confirmed' }, 401)
    if (payload.email === undefined) {
      const { data: temporary } = await admin.rpc('temporary_password_works', { p_user: profile.id, p_password: password })
      if (temporary === true) return json({ code: 'choose_password' }, 200)
    }
    return json({ error: 'Username or password is incorrect.' }, 401)
  }
  if (payload.email !== undefined) {
    // This sign-in was only to check the password.
    await admin.auth.admin.signOut(data.session.access_token, 'local')
    const contact = typeof payload.email === 'string' ? payload.email.trim().toLowerCase() : ''
    if (contact.length > 254 || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(contact)) return json({ error: 'Enter a valid email address.' }, 400)
    const { error: contactError } = await admin.rpc('save_account_email', { p_user: profile.id, p_email: contact })
    if (contactError) {
      console.error('Saving the contact email failed:', contactError)
      return json({ error: 'Could not save the email.' }, 500)
    }
    return json({ code: 'email_saved' }, 200)
  }
  return json({ access_token: data.session.access_token, refresh_token: data.session.refresh_token }, 200)
})

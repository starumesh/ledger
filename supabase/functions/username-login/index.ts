// Username sign-in stays on the server so the browser never reads a username-to-email map.
// The stored address is the internal Auth identifier from signup, not a mailbox.
//
// The same request can carry one more thing, because each needs the password checked first:
// - email: saves the person's contact email. The password must be their own, not a temporary one.
// - new_password: the password is a temporary one, and this replaces the account's password.
// - delete_account: deletes the account and everything in it. Not for an account that runs this ledger.
// - help_request: from someone who runs this ledger. Gives them a temporary password for the person who asked for help.
// A temporary password alone never gives a session. The reply only says that a new password must be chosen.
//
// Wrong passwords are limited for each username and each network address. See 20261231160000_sign_in_limits.sql.
import { createClient } from 'npm:@supabase/supabase-js@2.120.1'

const DOMAIN = '@users.ledger.invalid'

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

/** Where the request came from, or '' when that is not known. One home or phone can use a whole IPv6 /64, so only that part is kept. */
function addressOf(req: Request): string {
  const address = (req.headers.get('cf-connecting-ip') ?? req.headers.get('x-forwarded-for')?.split(',')[0] ?? '').trim().toLowerCase()
  if (!address.includes(':')) return address
  if (address.includes('.')) return address.slice(address.lastIndexOf(':') + 1)
  return [...address.split('::')[0].split(':'), '0', '0', '0', '0'].slice(0, 4).map((part) => part || '0').join(':')
}

/** True until the database file that adds the function has been run. */
const notThereYet = (error: { code?: string } | null) => ['PGRST202', '42883'].includes(error?.code ?? '')

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return json({ ok: true }, 200)
  if (req.method !== 'POST') return json({ error: 'Method not allowed' }, 405)

  let payload: { username?: unknown; password?: unknown; email?: unknown; new_password?: unknown; delete_account?: unknown; help_request?: unknown }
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
  const { data: found, error } = await admin.from('profiles').select('id, email').eq('username', username).maybeSingle()
  if (error) return json({ error: 'Username sign-in is not configured.' }, 500)
  // An unknown username gets the same replies as a wrong password.
  const profile = found?.email?.endsWith(DOMAIN) ? found : null
  const anon = createClient(url, anonKey, { auth: { autoRefreshToken: false, persistSession: false } })

  // Not limited, because a temporary password is far too long to guess. It is how someone gets back in while others guess.
  if (typeof payload.new_password === 'string') {
    const next = payload.new_password
    if (next.length < 8 || !/[A-Za-z]/.test(next) || !/\d/.test(next)) {
      return json({ error: 'Password must be at least 8 characters and include a letter and a number.' }, 400)
    }
    const plain = (value: string) => value.toLowerCase().replace(/[^a-z0-9]/g, '')
    if (plain(next) === plain(password)) return json({ error: 'Choose a password that is different from the temporary one.' }, 400)
    if (!profile) return json({ error: 'This temporary password no longer works.', code: 'temporary_expired' }, 401)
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

  /** Only the password is wanted here, so no session is given, and a temporary password is not enough. */
  const checking = payload.email !== undefined || payload.delete_account !== undefined || payload.help_request !== undefined
  const address = addressOf(req)
  const { data: allowed, error: limitError } = await admin.rpc('start_sign_in', { p_username: username, p_address: address })
  if (limitError) {
    console.error('Counting the try failed:', limitError)
    if (!notThereYet(limitError)) return json({ error: 'Username sign-in is not configured.' }, 500)
  }
  const refused = allowed === false
  const { data, error: signError } = profile && !refused ? await anon.auth.signInWithPassword({ email: profile.email, password }) : { data: null, error: null }
  if (!profile || !data?.session) {
    if (signError && /email not confirmed/i.test(signError.message)) return json({ error: 'Email not confirmed' }, 401)
    if (profile && !checking) {
      const { data: temporary } = await admin.rpc('temporary_password_works', { p_user: profile.id, p_password: password })
      if (temporary === true) return json({ code: 'choose_password' }, 200)
    }
    if (refused) return json({ error: 'Too many tries.', code: 'too_many_tries' }, 429)
    // Supabase Auth has limits of its own.
    if (signError?.status === 429) return json({ error: 'Too many tries.', code: 'too_many_tries' }, 429)
    return json({ error: 'Username or password is incorrect.' }, 401)
  }
  const { error: workedError } = await admin.rpc('sign_in_worked', { p_username: username, p_address: address })
  if (workedError && !notThereYet(workedError)) console.error('Clearing the tries failed:', workedError)
  if (profile.email === `${username}${DOMAIN}`) {
    // Older accounts have an address anyone can work out, which lets passwords be guessed at Supabase Auth directly, past
    // the limit above. A random one closes that. Open sessions are kept.
    const { error: moveError } = await admin.auth.admin.updateUserById(profile.id, { email: `${crypto.randomUUID()}${DOMAIN}`, email_confirm: true })
    if (moveError) console.error('Changing the internal address failed:', moveError)
  }
  // This sign-in was only to check the password.
  if (checking) await admin.auth.admin.signOut(data.session.access_token, 'local')
  if (payload.delete_account !== undefined) {
    if (payload.delete_account !== true) return json({ error: 'Could not delete the account.' }, 400)
    const { data: runs, error: runsError } = await admin.rpc('runs_ledger', { p_user: profile.id })
    if (runsError && !notThereYet(runsError)) {
      console.error('Checking the account failed:', runsError)
      return json({ error: 'Could not delete the account.' }, 500)
    }
    if (runs === true) return json({ error: 'This account runs the ledger.', code: 'runs_ledger' }, 409)
    const { error: deleteError } = await admin.auth.admin.deleteUser(profile.id)
    if (deleteError) {
      console.error('Deleting the account failed:', deleteError)
      return json({ error: 'Could not delete the account.' }, 500)
    }
    return json({ code: 'account_deleted' }, 200)
  }
  if (payload.help_request !== undefined) {
    const { data: made, error: helpError } = await admin.rpc('help_with_password', { p_admin: profile.id, p_request: String(payload.help_request) })
    if (helpError) {
      console.error('Making a temporary password failed:', helpError)
      return json({ error: 'Could not make a temporary password.' }, 409)
    }
    return json({ code: 'password_made', made }, 200)
  }
  if (payload.email !== undefined) {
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

// Server-only account creation. The service role never ships to the browser.
// The email is an internal Auth identifier, not a mailbox. See src/domain/authIdentity.ts.
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'

const DOMAIN = 'users.ledger.invalid'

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

function normalizeUsername(value: string): string {
  return value.trim().toLowerCase()
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return json({ ok: true }, 200)
  if (req.method !== 'POST') return json({ error: 'Method not allowed' }, 405)

  let payload: { username?: unknown; password?: unknown; email?: unknown }
  try {
    payload = await req.json()
  } catch {
    return json({ error: 'Enter a username and password.' }, 400)
  }
  if (typeof payload.username !== 'string' || typeof payload.password !== 'string') {
    return json({ error: 'Enter a username and password.' }, 400)
  }

  const username = normalizeUsername(payload.username)
  const password = payload.password
  if (!/^[a-z0-9_]{3,30}$/.test(username)) {
    return json({ error: 'Username must be 3–30 letters, numbers, or underscores.' }, 400)
  }
  if (password.length < 8 || !/[A-Za-z]/.test(password) || !/\d/.test(password)) {
    return json({ error: 'Password must be at least 8 characters and include a letter and a number.' }, 400)
  }
  // Where the person can be reached if they cannot sign in. It is never used to sign in.
  const contact = typeof payload.email === 'string' ? payload.email.trim().toLowerCase() : ''
  if (contact.length > 254 || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(contact)) {
    return json({ error: 'Enter a valid email address.' }, 400)
  }

  const url = Deno.env.get('SUPABASE_URL') ?? ''
  const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? ''
  const anonKey = Deno.env.get('SUPABASE_ANON_KEY') ?? ''
  if (!url || !serviceKey || !anonKey) return json({ error: 'Account creation is not configured.' }, 500)

  const email = `${username}@${DOMAIN}`
  const admin = createClient(url, serviceKey, { auth: { autoRefreshToken: false, persistSession: false } })
  const { data: created, error: createError } = await admin.auth.admin.createUser({
    email,
    password,
    email_confirm: true,
    user_metadata: { username, display_name: username },
  })
  if (createError) {
    const message = createError.message ?? ''
    if (/already registered|already been registered|already exists|duplicate key|unique constraint|email_exists/i.test(message)) {
      return json({ error: 'That username is already taken.' }, 409)
    }
    return json({ error: 'Could not create the account.' }, 400)
  }
  // The account is good without it, and the app asks again for an email that is missing.
  const { error: contactError } = await admin.rpc('save_account_email', { p_user: created.user.id, p_email: contact })
  if (contactError) console.error('Saving the contact email failed:', contactError)

  const anon = createClient(url, anonKey, { auth: { autoRefreshToken: false, persistSession: false } })
  const { data, error: signError } = await anon.auth.signInWithPassword({ email, password })
  if (signError || !data.session) {
    const message = signError?.message ?? ''
    if (/email not confirmed/i.test(message)) return json({ error: 'Email not confirmed' }, 409)
    return json({ error: 'Account was created but sign-in did not start a session.' }, 500)
  }
  return json({ access_token: data.session.access_token, refresh_token: data.session.refresh_token }, 200)
})

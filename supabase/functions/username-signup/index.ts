// Server-only account creation. The service role never ships to the browser.
// The email is an internal Auth identifier, not a mailbox. It is random, so that nobody can work out the address of a
// username and guess passwords at Supabase Auth directly.
// How many accounts can be created in an hour is limited. See 20261231160000_sign_in_limits.sql.
// With a TURNSTILE_SECRET_KEY, each one also needs proof from Cloudflare's "not a robot" check.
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

function normalizeUsername(value: string): string {
  return value.trim().toLowerCase()
}

/** Where the request came from, or '' when that is not known. One home or phone can use a whole IPv6 /64, so only that part is kept. */
function addressOf(req: Request): string {
  const address = (req.headers.get('cf-connecting-ip') ?? req.headers.get('x-forwarded-for')?.split(',')[0] ?? '').trim().toLowerCase()
  if (!address.includes(':')) return address
  if (address.includes('.')) return address.slice(address.lastIndexOf(':') + 1)
  return [...address.split('::')[0].split(':'), '0', '0', '0', '0'].slice(0, 4).map((part) => part || '0').join(':')
}

/** True until the database file that adds the limits has been run. */
const lacksLimits = (error: { code?: string } | null) => ['PGRST202', '42883'].includes(error?.code ?? '')

/** Whether Cloudflare says this proof is good. It counts as not good when Cloudflare cannot be asked. */
async function notRobot(secret: string, proof: unknown): Promise<boolean> {
  if (typeof proof !== 'string' || !proof || proof.length > 2048) return false
  try {
    const reply = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ secret, response: proof }),
      signal: AbortSignal.timeout(8000),
    })
    const result = await reply.json()
    if (result.success !== true) console.error('The robot check was refused:', result['error-codes'])
    return result.success === true
  } catch (error) {
    console.error('The robot check could not be asked:', error)
    return false
  }
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return json({ ok: true }, 200)
  if (req.method !== 'POST') return json({ error: 'Method not allowed' }, 405)

  let payload: { username?: unknown; password?: unknown; email?: unknown; robot?: unknown }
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

  // Before the try is counted, so that robots cannot use up the new accounts allowed in an hour.
  const robotSecret = Deno.env.get('TURNSTILE_SECRET_KEY')
  if (robotSecret && !await notRobot(robotSecret, payload.robot)) return json({ error: 'The robot check failed.', code: 'robot_check' }, 400)

  const admin = createClient(url, serviceKey, { auth: { autoRefreshToken: false, persistSession: false } })
  const { data: allowed, error: limitError } = await admin.rpc('start_sign_up', { p_address: addressOf(req) })
  if (limitError) {
    console.error('Counting the try failed:', limitError)
    if (!lacksLimits(limitError)) return json({ error: 'Account creation is not configured.' }, 500)
  }
  if (allowed === false) return json({ error: 'Too many tries.', code: 'too_many_tries' }, 429)

  const taken = async () => Boolean((await admin.from('profiles').select('id').eq('username', username).maybeSingle()).data)
  if (await taken()) return json({ error: 'That username is already taken.' }, 409)
  const email = `${crypto.randomUUID()}${DOMAIN}`
  const { data: created, error: createError } = await admin.auth.admin.createUser({
    email,
    password,
    email_confirm: true,
    user_metadata: { username, display_name: username },
  })
  if (createError) {
    // Someone else can take the username in between.
    if (await taken()) return json({ error: 'That username is already taken.' }, 409)
    if (createError.code === 'weak_password') return json({ error: 'That password is too easy to guess. Choose another one.' }, 400)
    console.error('Creating the account failed:', createError)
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

// Username sign-in stays on the server so the browser never reads a username-to-email map.
// The stored address is the internal Auth identifier from signup, not a mailbox.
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

  let payload: { username?: unknown; password?: unknown }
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
  const { data: profile, error } = await admin.from('profiles').select('email').eq('username', username).maybeSingle()
  if (error) return json({ error: 'Username sign-in is not configured.' }, 500)
  if (!profile?.email || !profile.email.endsWith('@users.ledger.invalid')) {
    return json({ error: 'No account uses this username with the current sign-in. Create the account again.', code: 'legacy_account' }, 404)
  }

  const anon = createClient(url, anonKey, { auth: { autoRefreshToken: false, persistSession: false } })
  const { data, error: signError } = await anon.auth.signInWithPassword({ email: profile.email, password })
  if (signError || !data.session) {
    if (signError && /email not confirmed/i.test(signError.message)) return json({ error: 'Email not confirmed' }, 401)
    return json({ error: 'Username or password is incorrect.' }, 401)
  }
  return json({ access_token: data.session.access_token, refresh_token: data.session.refresh_token }, 200)
})

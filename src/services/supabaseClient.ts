import { createClient, type SupabaseClient } from '@supabase/supabase-js'

let client: SupabaseClient | null = null

export function supabaseEnv(): { url: string; key: string } | null {
  const url = import.meta.env.VITE_SUPABASE_URL?.trim()
  const key = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY?.trim()
  if (!url || !key) return null
  return { url, key }
}

export function isSupabaseConfigured(): boolean {
  return supabaseEnv() !== null
}

/** A client that acts for one sign-in without keeping it, so that nobody is signed in by it. */
export function supabaseWithToken(token: string): SupabaseClient | null {
  const env = supabaseEnv()
  return env && createClient(env.url, env.key, { accessToken: async () => token })
}

let signedOut: SupabaseClient | null = null

/** A client that is never signed in, for requests that must look the same whoever is using the app. */
export function supabaseSignedOut(): SupabaseClient | null {
  const env = supabaseEnv()
  if (!env) return null
  signedOut ??= createClient(env.url, env.key, { auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false, storageKey: 'ledger-signed-out' } })
  return signedOut
}

export function getSupabase(): SupabaseClient | null {
  const env = supabaseEnv()
  if (!env) return null
  if (!client) {
    client = createClient(env.url, env.key, {
      auth: {
        persistSession: true,
        autoRefreshToken: true,
        detectSessionInUrl: true,
      },
    })
  }
  return client
}

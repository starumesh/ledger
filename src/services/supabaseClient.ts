import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { checkReach, reachingFetch, type Reach } from './reach'

let client: SupabaseClient | null = null

export function supabaseEnv(): { url: string; key: string } | null {
  const url = import.meta.env.VITE_SUPABASE_URL?.trim().replace(/\/+$/, '')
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
  return env && createClient(env.url, env.key, { accessToken: async () => token, global: { fetch: reachingFetch(env.url, env.key) } })
}

let signedOut: SupabaseClient | null = null

/** A client that is never signed in, for requests that must look the same whoever is using the app. */
export function supabaseSignedOut(): SupabaseClient | null {
  const env = supabaseEnv()
  if (!env) return null
  signedOut ??= createClient(env.url, env.key, { auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false, storageKey: 'ledger-signed-out' }, global: { fetch: reachingFetch(env.url, env.key) } })
  return signedOut
}

/** Looks again whether Ledger can be reached. */
export async function checkAgain(): Promise<Reach> {
  const env = supabaseEnv()
  return env ? checkReach(env.url, env.key) : 'ok'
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
      global: { fetch: reachingFetch(env.url, env.key) },
    })
  }
  return client
}

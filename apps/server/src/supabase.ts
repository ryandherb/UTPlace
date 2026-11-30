import { createClient } from '@supabase/supabase-js'
import { env } from './env.ts'

/**
 * Server-side Supabase client. Only used to verify access tokens that the browser
 * sends to POST /auth/exchange; sessions themselves live in Redis.
 */
export const supabase = createClient(env.SUPABASE_URL, env.SUPABASE_PUBLISHABLE_KEY, {
  auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
})

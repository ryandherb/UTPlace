import { createClient } from '@supabase/supabase-js'

/**
 * Browser Supabase client, used only for the auth screens (sign up, sign in, reset).
 * Nothing is persisted: once the server has swapped the Supabase token for its own
 * httpOnly session cookie (POST /auth/exchange), that cookie is the only credential.
 */

// Email links (confirm signup, reset password) land on APP_URL with the session in the
// URL hash. Read it before the client consumes and clears it, so the app knows why we're here.
const hash = new URLSearchParams(window.location.hash.slice(1))
/** 'signup' | 'recovery' | … when the page was opened from a Supabase email link. */
export const urlAuthType = hash.get('type')
/** Set when an email link was expired or invalid. */
export const urlAuthError = hash.get('error_description')

export const supabase = createClient(
  import.meta.env.VITE_SUPABASE_URL,
  import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY,
  {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: true,
      flowType: 'implicit',
    },
  },
)

/** Remove leftover auth tokens/errors from the address bar. */
export function clearAuthHash() {
  if (window.location.hash) {
    history.replaceState(null, '', window.location.pathname + window.location.search)
  }
}

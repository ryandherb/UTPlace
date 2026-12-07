import { useState } from 'react'
import { exchange } from '../lib/api'
import { supabase } from '../lib/supabase'
import { Link } from 'react-router'
import { isPlusAddressed, PLUS_ADDRESS_ERROR } from '@utplace/shared'

/**
 * Email + password via Supabase. The email is confirmed once at sign-up; after that,
 * signing in sends no email. A successful sign-in is swapped for the server's session
 * cookie (POST /auth/exchange).
 *
 * If Supabase's "Confirm email" setting is off, signUp() returns a session right away and
 * we log straight in. Set VITE_EMAIL_CONFIRMATION=off at the same time to hide password
 * reset, which needs email too.
 */

const emailsEnabled = import.meta.env.VITE_EMAIL_CONFIRMATION !== 'off'

type Mode = 'signin' | 'signup' | 'forgot'

/**
 * @eid.utexas.edu and @my.utexas.edu aren't mailboxes: UT forwards them to whatever inbox the
 * student chose. That forwarding is currently unreliable (mail shows as delivered in Resend but
 * often never arrives, or lands in spam). @utexas.edu addresses don't have this problem.
 * TEMPORARY: remove the warning once UT forwarding is fixed.
 */
const FORWARDED_DOMAINS = ['@eid.utexas.edu', '@my.utexas.edu']

function isForwardedAddress(email: string): boolean {
  const e = email.trim().toLowerCase()
  return FORWARDED_DOMAINS.some((d) => e.endsWith(d))
}

const FORWARDED_SPAM_TIP = "If it's not there, check the spam folder of the inbox your UT email forwards to."

type Status =
  | { kind: 'idle' }
  | { kind: 'sending' }
  | { kind: 'sent'; message: string }
  | { kind: 'error'; message: string }

/** Turn Supabase / server errors into something a student can act on. */
function describeError(err: unknown): string {
  const e = err as { code?: string; status?: number; message?: string }
  if (e.code === 'email_not_confirmed') return 'Confirm your email first. Check your inbox.'
  if (e.code === 'invalid_credentials') return 'Wrong email or password.'
  if (e.code === 'over_email_send_rate_limit' || e.status === 429)
    return 'Too many attempts. Wait a bit and try again.'
  return e.message || 'Something went wrong. Please try again.'
}

/** Sign in to the server using the current Supabase session. */
async function exchangeCurrentSession(): Promise<void> {
  const { data } = await supabase.auth.getSession()
  if (!data.session) throw new Error('Sign-in failed. Please try again.')
  await exchange(data.session.access_token)
}

interface LoginFormProps {
  onLoggedIn: () => void
  /** Message to show on load, e.g. an expired confirmation link. */
  notice?: string | null
}

export function LoginForm({ onLoggedIn, notice }: LoginFormProps) {
  const [mode, setMode] = useState<Mode>('signin')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [status, setStatus] = useState<Status>(
    notice ? { kind: 'error', message: notice } : { kind: 'idle' },
  )

  function switchMode(next: Mode) {
    setMode(next)
    setStatus({ kind: 'idle' })
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault()
    setStatus({ kind: 'sending' })
    try {
      if (mode === 'signin') {
        const { error } = await supabase.auth.signInWithPassword({ email, password })
        if (error) throw error
        await exchangeCurrentSession()
        onLoggedIn()
        return
      }
      if (mode === 'signup') {
        // The server refuses these anyway; stop here so no confirmation email goes out.
        if (isPlusAddressed(email)) throw new Error(PLUS_ADDRESS_ERROR)
        const { data, error } = await supabase.auth.signUp({
          email,
          password,
          options: { emailRedirectTo: window.location.origin },
        })
        if (error) throw error
        // "Confirm email" is off in Supabase: the account is already confirmed, log in.
        if (data.session) {
          await exchange(data.session.access_token)
          onLoggedIn()
          return
        }
        setStatus({
          kind: 'sent',
          message: `Check ${email} for a link to confirm your account.${isForwardedAddress(email) ? ` ${FORWARDED_SPAM_TIP}` : ''}`,
        })
        return
      }
      const { error } = await supabase.auth.resetPasswordForEmail(email, {
        redirectTo: window.location.origin,
      })
      if (error) throw error
      setStatus({
        kind: 'sent',
        message: `If ${email} has an account, a reset link is on its way.${isForwardedAddress(email) ? ` ${FORWARDED_SPAM_TIP}` : ''}`,
      })
    } catch (err) {
      setStatus({ kind: 'error', message: describeError(err) })
    }
  }

  if (status.kind === 'sent') {
    return (
      <p className="login-message login-message--success" role="status">
        {status.message}{' '}
        <button type="button" className="link-button" onClick={() => switchMode('signin')}>
          Back to sign in
        </button>
      </p>
    )
  }

  const sending = status.kind === 'sending'
  const submitLabel = {
    signin: sending ? 'Signing in…' : 'Sign in',
    signup: sending ? 'Creating…' : 'Create account',
    forgot: sending ? 'Sending…' : 'Send reset link',
  }[mode]

  return (
    <form className="login" onSubmit={handleSubmit}>
      <input
        type="email"
        placeholder="you@college.edu"
        autoComplete="email"
        value={email}
        onChange={(e) => {
          setEmail(e.target.value)
          if (status.kind === 'error') setStatus({ kind: 'idle' })
        }}
        disabled={sending}
        required
      />
      {mode !== 'forgot' && (
        <input
          type="password"
          placeholder="Password"
          autoComplete={mode === 'signup' ? 'new-password' : 'current-password'}
          minLength={mode === 'signup' ? 8 : undefined}
          value={password}
          onChange={(e) => {
            setPassword(e.target.value)
            if (status.kind === 'error') setStatus({ kind: 'idle' })
          }}
          disabled={sending}
          required
        />
      )}
      <button type="submit" disabled={sending}>
        {submitLabel}
      </button>
      <span className="login-links">
        {mode !== 'signin' && (
          <button type="button" className="link-button" onClick={() => switchMode('signin')}>
            Sign in
          </button>
        )}
        {mode !== 'signup' && (
          <button type="button" className="link-button" onClick={() => switchMode('signup')}>
            Create account
          </button>
        )}
        {mode !== 'forgot' && emailsEnabled && (
          <button type="button" className="link-button" onClick={() => switchMode('forgot')}>
            Forgot password?
          </button>
        )}
      </span>
      {mode !== 'signin' && emailsEnabled && isForwardedAddress(email) && (
        <p className="login-hint" role="status">
          Heads up: emails to @eid.utexas.edu and @my.utexas.edu addresses may not arrive right
          now. Please use your @utexas.edu address instead.
        </p>
      )}
      {mode === 'signup' && !emailsEnabled && (
        <p className="login-legal">
          Password reset isn't available yet, so pick a password you'll remember.
        </p>
      )}
      {mode === 'signup' && (
        <p className="login-legal">
          By creating an account you agree to the{' '}
          <Link to="/terms" target="_blank" rel="noopener">Terms of Service</Link> and{' '}
          <Link to="/privacy" target="_blank" rel="noopener">Privacy Policy</Link>.
        </p>
      )}
      {status.kind === 'error' && (
        <p className="login-message login-message--error" role="alert">
          {status.message}
        </p>
      )}
    </form>
  )
}

/** Shown after opening a password-reset link: set a new password, then sign in. */
export function NewPasswordForm({ onLoggedIn }: { onLoggedIn: () => void }) {
  const [password, setPassword] = useState('')
  const [status, setStatus] = useState<Status>({ kind: 'idle' })

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault()
    setStatus({ kind: 'sending' })
    try {
      const { error } = await supabase.auth.updateUser({ password })
      if (error) throw error
      await exchangeCurrentSession()
      onLoggedIn()
    } catch (err) {
      setStatus({ kind: 'error', message: describeError(err) })
    }
  }

  const sending = status.kind === 'sending'

  return (
    <form className="login" onSubmit={handleSubmit}>
      <input
        type="password"
        placeholder="New password"
        autoComplete="new-password"
        minLength={8}
        value={password}
        onChange={(e) => setPassword(e.target.value)}
        disabled={sending}
        required
      />
      <button type="submit" disabled={sending}>
        {sending ? 'Saving…' : 'Set new password'}
      </button>
      {status.kind === 'error' && (
        <p className="login-message login-message--error" role="alert">
          {status.message}
        </p>
      )}
    </form>
  )
}

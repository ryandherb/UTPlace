import { useState } from 'react'
import { requestLink } from '../lib/api'

/**
 * Email → magic link.
 * In dev, the link is printed in the server terminal instead of emailed.
 */

type Status =
  | { kind: 'idle' }
  | { kind: 'sending' }
  | { kind: 'sent' }
  | { kind: 'error'; message: string }

export function LoginForm() {
  const [email, setEmail] = useState('')
  const [status, setStatus] = useState<Status>({ kind: 'idle' })

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault()
    setStatus({ kind: 'sending' })
    try {
      await requestLink(email)
      setStatus({ kind: 'sent' })
    } catch (err) {
      const { status, message } = err as Error & { status?: number }
      setStatus({
        kind: 'error',
        message:
          status === 403
            ? 'That email domain isn’t allowed. Use your college email.'
            : message || 'Failed to send link, please try again later.',
      })
    }
  }

  if (status.kind === 'sent') {
    return (
      <p className="login-message login-message--success" role="status">
        Link sent to {email}! Check your inbox.
      </p>
    )
  }

  const sending = status.kind === 'sending'

  return (
    <form className="login" onSubmit={handleSubmit}>
      <input
        type="email"
        placeholder="you@college.edu"
        value={email}
        onChange={(e) => {
          setEmail(e.target.value)
          if (status.kind === 'error') setStatus({ kind: 'idle' })
        }}
        disabled={sending}
        required
      />
      <button type="submit" disabled={sending}>
        {sending ? 'Sending…' : 'Send login link'}
      </button>
      {status.kind === 'error' && (
        <p className="login-message login-message--error" role="alert">
          {status.message}
        </p>
      )}
    </form>
  )
}

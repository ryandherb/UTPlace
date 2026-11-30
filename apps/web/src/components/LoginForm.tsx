import { useState } from 'react'

/**
 * Email → magic link.
 *
 * TODO:
 *  1. On submit call requestLink(email) from ../lib/api.ts
 *  2. Show "Check your inbox" on success, the error message on failure (e.g. 403 = wrong domain).
 *  In dev, the link is printed in the server terminal instead of emailed.
 */
export function LoginForm() {
  const [email, setEmail] = useState('')

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault()
    console.log('TODO: requestLink', email)
  }

  return (
    <form className="login" onSubmit={handleSubmit}>
      <input
        type="email"
        placeholder="you@college.edu"
        value={email}
        onChange={(e) => setEmail(e.target.value)}
        required
      />
      <button type="submit">Send login link</button>
    </form>
  )
}

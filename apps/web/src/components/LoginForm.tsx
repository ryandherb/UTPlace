import { useState } from 'react'
import { requestLink } from '../lib/api'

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

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault()
    const res = await requestLink(email);

    if(res){
      alert("Link sent! Check your inbox.");
      console.log(res);
    } else {
      alert("Failed to send link, please try again later!");
    }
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

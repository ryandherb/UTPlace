import { useState } from 'react'
import { DISPLAY_NAME_MAX_LENGTH, publicName, randomDisplayName } from '@utplace/shared'
import { setDisplayName } from '../lib/api.ts'
import { Profanity } from '@2toad/profanity'

interface Props {
  email: string
  displayName: string | null
  onChange: (displayName: string | null) => void
}

const profanity = new Profanity({ wholeWord: false })

/**
 * The signed-in user's name in the header; click it to rename yourself. This is the name
 * everyone sees in the online list and chat. Everyone starts with a random name; the
 * dice button rolls a new one, and saving an empty name asks the server for one.
 */
export function DisplayNameEditor({ email, displayName, onChange }: Props) {
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  function startEditing() {
    setDraft(displayName ?? '')
    setError(null)
    setEditing(true)
  }

  async function handleSubmit(e: React.SubmitEvent<HTMLFormElement>) {
    e.preventDefault()
    setError(null)

    if (draft && profanity.exists(draft)) {
      setError('Please pick a name without inappropriate language.')
      return
    }

    setSaving(true)
    try {
      const res = await setDisplayName({ displayName: draft })
      onChange(res.displayName)
      setEditing(false)
    } catch (err) {
      const e = err as Error & { status?: number }
      setError(e.status === 401 ? 'Your session expired. Log in again.' : e.message || 'Could not save.')
    } finally {
      setSaving(false)
    }
  }

  if (!editing) {
    return (
      <button
        type="button"
        className="display-name"
        title={`${email}: click to change the name others see`}
        onClick={startEditing}
      >
        {publicName(displayName)} <span aria-hidden="true">✎</span>
      </button>
    )
  }

  return (
    <form className="display-name-form" onSubmit={handleSubmit}>
      <input
        aria-label="Display name"
        value={draft}
        placeholder="Random name"
        maxLength={DISPLAY_NAME_MAX_LENGTH + 10 /* room for edge spaces the server trims */}
        onChange={(e) => setDraft(e.target.value)}
        onKeyDown={(e) => { if (e.key === 'Escape') setEditing(false) }}
        disabled={saving}
        autoFocus
      />
      <button
        type="button"
        title="Roll a random name"
        aria-label="Roll a random name"
        onClick={() => { setDraft(randomDisplayName()); setError(null) }}
        disabled={saving}
      >
        🎲
      </button>
      <button type="submit" disabled={saving}>{saving ? 'Saving…' : 'Save'}</button>
      <button type="button" className="link-button" onClick={() => setEditing(false)} disabled={saving}>
        Cancel
      </button>
      {error && <p className="login-message login-message--error" role="alert">{error}</p>}
      {!error && <p className="display-name-hint">Shown to everyone. Letters A–Z, numbers and _. Leave empty for a random name.</p>}
    </form>
  )
}

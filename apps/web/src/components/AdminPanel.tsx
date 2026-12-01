import { useState } from 'react'
import { ANNOUNCEMENT_MAX_LENGTH, ANNOUNCEMENT_TTL_SECONDS, CANVAS_HEIGHT, CANVAS_WIDTH } from '@utplace/shared'
import { announce, clearAnnouncement, fillRegion } from '../lib/api.ts'
import { Palette } from './Palette.tsx'

/**
 * Admin-only tools: fill a rectangle of the canvas with one color
 * (POST /api/admin/region) and broadcast a banner to every user
 * (POST/DELETE /api/admin/announce). The server re-checks the role, so hiding
 * this component is only cosmetic.
 */

type Status =
  | { kind: 'idle' }
  | { kind: 'sending' }
  | { kind: 'done'; message: string }
  | { kind: 'error'; message: string }

type Corners = { x1: number; y1: number; x2: number; y2: number }

const FULL_CANVAS: Corners = { x1: 0, y1: 0, x2: CANVAS_WIDTH - 1, y2: CANVAS_HEIGHT - 1 }

function errorMessage(err: unknown, fallback: string): string {
  const e = err as Error & { status?: number }
  return e.status === 401 ? 'Your session expired. Log in again.'
    : e.status === 403 ? 'You no longer have admin access.'
    : e.message || fallback
}

function clamp(n: number, max: number): number {
  if (!Number.isFinite(n)) return 0
  return Math.min(Math.max(Math.trunc(n), 0), max)
}

export default function AdminPanel() {
  const [open, setOpen] = useState(false)
  const [corners, setCorners] = useState<Corners>({ x1: 0, y1: 0, x2: 9, y2: 9 })
  const [color, setColor] = useState(0)
  const [status, setStatus] = useState<Status>({ kind: 'idle' })

  const width = Math.abs(corners.x2 - corners.x1) + 1
  const height = Math.abs(corners.y2 - corners.y1) + 1
  const sending = status.kind === 'sending'

  function update(key: keyof Corners, value: string) {
    const max = key.startsWith('x') ? CANVAS_WIDTH - 1 : CANVAS_HEIGHT - 1
    setCorners((c) => ({ ...c, [key]: clamp(Number(value), max) }))
    if (status.kind !== 'sending') setStatus({ kind: 'idle' })
  }

  async function handleSubmit(e: React.SubmitEvent<HTMLFormElement>) {
    e.preventDefault()
    const pixels = width * height
    if (pixels > 10_000 && !window.confirm(`Overwrite ${pixels.toLocaleString()} pixels?`)) return

    setStatus({ kind: 'sending' })
    try {
      await fillRegion({ ...corners, color })
      setStatus({ kind: 'done', message: `Filled ${width}×${height} region.` })
    } catch (err) {
      setStatus({ kind: 'error', message: errorMessage(err, 'Fill failed.') })
    }
  }

  return (
    <div className="admin">
      <button
        type="button"
        className="admin-toggle"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
      >
        Admin {open ? '▴' : '▾'}
      </button>

      {open && (
        <div className="admin-panel">
          <form className="admin-section" onSubmit={handleSubmit}>
            <h2>Fill region</h2>

            <div className="admin-corners">
              {(['x1', 'y1', 'x2', 'y2'] as const).map((key) => (
                <label key={key}>
                  {key}
                  <input
                    type="number"
                    min={0}
                    max={key.startsWith('x') ? CANVAS_WIDTH - 1 : CANVAS_HEIGHT - 1}
                    value={corners[key]}
                    onChange={(e) => update(key, e.target.value)}
                    disabled={sending}
                    required
                  />
                </label>
              ))}
            </div>

            <button
              type="button"
              className="link-button"
              onClick={() => setCorners(FULL_CANVAS)}
              disabled={sending}
            >
              Select whole canvas
            </button>

            <Palette selected={color} onSelect={setColor} />

            <div className="admin-actions">
              <span className="admin-size">
                {width}×{height} = {(width * height).toLocaleString()} px
              </span>
              <button type="submit" disabled={sending}>
                {sending ? 'Filling…' : 'Fill'}
              </button>
            </div>

            {status.kind === 'done' && (
              <p className="login-message login-message--success" role="status">{status.message}</p>
            )}
            {status.kind === 'error' && (
              <p className="login-message login-message--error" role="alert">{status.message}</p>
            )}
          </form>
          <AnnounceForm />
        </div>
      )}
    </div>
  )
}

const TTL_MINUTES = Math.round(ANNOUNCEMENT_TTL_SECONDS / 60)

function AnnounceForm() {
  const [message, setMessage] = useState('')
  const [status, setStatus] = useState<Status>({ kind: 'idle' })
  const sending = status.kind === 'sending'

  async function handleSubmit(e: React.SubmitEvent<HTMLFormElement>) {
    e.preventDefault()
    setStatus({ kind: 'sending' })
    try {
      await announce({ message })
      setMessage('')
      setStatus({ kind: 'done', message: `Sent. It stays up for ${TTL_MINUTES} minutes.` })
    } catch (err) {
      setStatus({ kind: 'error', message: errorMessage(err, 'Send failed.') })
    }
  }

  async function handleClear() {
    setStatus({ kind: 'sending' })
    try {
      await clearAnnouncement()
      setStatus({ kind: 'done', message: 'Announcement cleared.' })
    } catch (err) {
      setStatus({ kind: 'error', message: errorMessage(err, 'Clear failed.') })
    }
  }

  return (
    <form className="admin-section" onSubmit={handleSubmit}>
      <h2>Broadcast message</h2>

      <textarea
        className="admin-message"
        rows={3}
        maxLength={ANNOUNCEMENT_MAX_LENGTH}
        placeholder="Shown as a banner to everyone online"
        value={message}
        onChange={(e) => {
          setMessage(e.target.value)
          if (!sending) setStatus({ kind: 'idle' })
        }}
        disabled={sending}
        required
      />

      <div className="admin-actions">
        <button type="button" className="link-button" onClick={handleClear} disabled={sending}>
          Clear current
        </button>
        <button type="submit" disabled={sending || !message.trim()}>
          {sending ? 'Sending…' : 'Send'}
        </button>
      </div>

      {status.kind === 'done' && (
        <p className="login-message login-message--success" role="status">{status.message}</p>
      )}
      {status.kind === 'error' && (
        <p className="login-message login-message--error" role="alert">{status.message}</p>
      )}
    </form>
  )
}

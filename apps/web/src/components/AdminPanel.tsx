import { useState } from 'react'
import { CANVAS_HEIGHT, CANVAS_WIDTH } from '@utplace/shared'
import { fillRegion } from '../lib/api.ts'
import { Palette } from './Palette.tsx'

/**
 * Admin-only tools. Currently: fill a rectangle of the canvas with one color
 * (POST /api/admin/region). The server re-checks the role, so hiding this
 * component is only cosmetic.
 */

type Status =
  | { kind: 'idle' }
  | { kind: 'sending' }
  | { kind: 'done'; message: string }
  | { kind: 'error'; message: string }

type Corners = { x1: number; y1: number; x2: number; y2: number }

const FULL_CANVAS: Corners = { x1: 0, y1: 0, x2: CANVAS_WIDTH - 1, y2: CANVAS_HEIGHT - 1 }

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
      const e = err as Error & { status?: number }
      const message =
        e.status === 401 ? 'Your session expired. Log in again.'
        : e.status === 403 ? 'You no longer have admin access.'
        : e.message || 'Fill failed.'
      setStatus({ kind: 'error', message })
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
        <form className="admin-panel" onSubmit={handleSubmit}>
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
      )}
    </div>
  )
}

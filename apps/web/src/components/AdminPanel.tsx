import { useEffect, useState } from 'react'
import {
  ANNOUNCEMENT_MAX_LENGTH,
  ANNOUNCEMENT_TTL_SECONDS,
  MAX_CANVAS_DIMENSION,
  type CanvasSize,
  SUSPICIOUS_DEFAULT_DAYS,
  type OnlineResponse,
  type SuspectAccount,
  type SuspiciousResponse,
} from '@utplace/shared'
import { announce, clearAnnouncement, fillRegion, getOnline, getSuspicious, resizeCanvas } from '../lib/api.ts'
import { Palette } from './Palette.tsx'
import { HeaderButton } from './HeaderButton.tsx'

/**
 * Admin-only tools: fill a rectangle of the canvas with one color
 * (POST /api/admin/region), resize the canvas (POST /api/admin/resize), see who's
 * online (GET /api/admin/online) and broadcast a banner to every user (POST/DELETE /api/admin/announce). The server re-checks the role, so hiding
 * this component is only cosmetic.
 */

type Status =
  | { kind: 'idle' }
  | { kind: 'sending' }
  | { kind: 'done'; message: string }
  | { kind: 'error'; message: string }

type Corners = { x1: number; y1: number; x2: number; y2: number }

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

/** Current canvas size; null until the canvas has loaded. */
export default function AdminPanel({ size }: { size: CanvasSize | null }) {
  const [open, setOpen] = useState(false)
  const [rawCorners, setCorners] = useState<Corners>({ x1: 0, y1: 0, x2: 9, y2: 9 })
  const [color, setColor] = useState(0)
  const [status, setStatus] = useState<Status>({ kind: 'idle' })

  const maxX = (size?.width ?? 1) - 1
  const maxY = (size?.height ?? 1) - 1
  // Clamped at render time, so the selection stays on the board if the canvas shrinks.
  const corners: Corners = {
    x1: Math.min(rawCorners.x1, maxX), y1: Math.min(rawCorners.y1, maxY),
    x2: Math.min(rawCorners.x2, maxX), y2: Math.min(rawCorners.y2, maxY),
  }
  const width = Math.abs(corners.x2 - corners.x1) + 1
  const height = Math.abs(corners.y2 - corners.y1) + 1
  const sending = status.kind === 'sending'

  useEffect(() => {
    if (!open) return
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === 'Escape') setOpen(false)
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [open])

  function update(key: keyof Corners, value: string) {
    const max = key.startsWith('x') ? maxX : maxY
    setCorners({ ...corners, [key]: clamp(Number(value), max) })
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
      <HeaderButton aria-expanded={open} aria-haspopup="dialog" onClick={() => setOpen(true)}>
        Admin
      </HeaderButton>

      {open && (
        <div
          className="admin-backdrop"
          role="presentation"
          onMouseDown={(e) => { if (e.target === e.currentTarget) setOpen(false) }}
        >
          <section className="admin-console" role="dialog" aria-modal="true" aria-labelledby="admin-title">
            <header className="admin-console-header">
              <h2 id="admin-title">Admin console</h2>
              <button type="button" className="admin-close" onClick={() => setOpen(false)} aria-label="Close admin console">
                ×
              </button>
            </header>
            <div className="admin-grid">
              <form className="admin-section admin-tile" onSubmit={handleSubmit}>
                <h2>Fill region</h2>

                <div className="admin-corners">
                  {(['x1', 'y1', 'x2', 'y2'] as const).map((key) => (
                    <label key={key}>
                      {key}
                      <input
                        type="number"
                        min={0}
                        max={key.startsWith('x') ? maxX : maxY}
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
                  onClick={() => setCorners({ x1: 0, y1: 0, x2: maxX, y2: maxY })}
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
              <OnlineList />
              {size && <ResizeForm key={`${size.width}x${size.height}`} size={size} />}
              <AnnounceForm />
              <SuspiciousList />
            </div>
          </section>
        </div>
      )}
    </div>
  )
}

const ONLINE_REFRESH_MS = 10_000

/** Who's connected, refreshed while the panel is open. */
function OnlineList() {
  const [data, setData] = useState<OnlineResponse | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let cancelled = false
    async function load() {
      try {
        const next = await getOnline()
        if (cancelled) return
        setData(next)
        setError(null)
      } catch (err) {
        if (!cancelled) setError(errorMessage(err, 'Could not load who is online.'))
      }
    }
    void load()
    const timer = setInterval(load, ONLINE_REFRESH_MS)
    return () => {
      cancelled = true
      clearInterval(timer)
    }
  }, [])

  return (
    <section className="admin-section admin-tile">
      <h2>Online now</h2>
      {error && <p className="login-message login-message--error" role="alert">{error}</p>}
      {!data && !error && <span className="admin-size">Loading…</span>}
      {data && (
        <>
          <span className="admin-size">
            {data.users.length} logged in · {data.anonymous} logged out · {data.connections} tabs
          </span>
          {data.users.length > 0 && (
            <ul className="online-list">
              {data.users.map((u) => (
                <li key={u.userId}>
                  <span className="online-name">{u.displayName ?? u.email ?? u.userId}</span>
                  {u.displayName && u.email && <span className="online-email">{u.email}</span>}
                  {u.connections > 1 && <span className="online-tabs">{u.connections} tabs</span>}
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </section>
  )
}

function AccountLabel({ account }: { account: SuspectAccount }) {
  return (
    <>
      <span className="online-name">{account.displayName ?? account.email ?? account.userId}</span>
      {account.displayName && account.email && <span className="online-email">{account.email}</span>}
      {account.banned && <span className="suspect-tag">banned</span>}
    </>
  )
}

/**
 * Leads for the botting and alternate-account rules. Loaded on demand, since the timing
 * check scans a week of pixel history. Nothing here is proof: check before banning.
 */
function SuspiciousList() {
  const [days, setDays] = useState(SUSPICIOUS_DEFAULT_DAYS)
  const [data, setData] = useState<SuspiciousResponse | null>(null)
  const [status, setStatus] = useState<Status>({ kind: 'idle' })
  const loading = status.kind === 'sending'

  async function load() {
    setStatus({ kind: 'sending' })
    try {
      setData(await getSuspicious(days))
      setStatus({ kind: 'idle' })
    } catch (err) {
      setStatus({ kind: 'error', message: errorMessage(err, 'Could not load suspicious accounts.') })
    }
  }

  return (
    <section className="admin-section admin-tile admin-tile--wide">
      <h2>Suspicious accounts</h2>
      <div className="admin-actions">
        <label className="admin-size">
          Last{' '}
          <input type="number" className="suspect-days" min={1} max={90} value={days}
            onChange={(e) => setDays(Math.min(90, Math.max(1, clamp(Number(e.target.value), 90))))}
            disabled={loading} />{' '}
          days
        </label>
        <button type="button" onClick={load} disabled={loading}>
          {loading ? 'Checking…' : data ? 'Refresh' : 'Check'}
        </button>
      </div>
      {status.kind === 'error' && (
        <p className="login-message login-message--error" role="alert">{status.message}</p>
      )}

      {data && (
        <div className="suspect-columns">
          <div className="suspect-column">
            <h3 className="suspect-heading">Bot-like timing</h3>
            <span className="admin-size">
              Long runs placed right as the cooldown ends, or placing through most of a day.
            </span>
            {data.timing.length === 0 ? (
              <span className="admin-size">None found.</span>
            ) : (
              <ul className="online-list">
                {data.timing.map((t) => (
                  <li key={t.userId}>
                    <AccountLabel account={t} />
                    <span className="online-tabs">
                      {t.longestStreak} in a row · {t.maxHoursInDay}h in a day · {t.placements} px
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </div>

          <div className="suspect-column">
            <h3 className="suspect-heading">Shared networks</h3>
            <span className="admin-size">
              Accounts seen on the same IP. Busy IPs (campus Wi-Fi) are left out. "Same browser"
              means two accounts also had an identical user agent there.
            </span>
            {data.sharedNetworks.length === 0 ? (
              <span className="admin-size">None found.</span>
            ) : (
              <ul className="online-list">
                {data.sharedNetworks.map((n) => (
                  <li key={n.ip} className="suspect-network">
                    <span className="online-name">{n.ip}</span>
                    {n.sameBrowser && <span className="suspect-tag">same browser</span>}
                    <span className="online-tabs">{new Date(n.lastSeen).toLocaleString()}</span>
                    <ul className="suspect-accounts">
                      {n.accounts.map((a) => (
                        <li key={a.userId}><AccountLabel account={a} /></li>
                      ))}
                    </ul>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      )}
    </section>
  )
}

/** Keyed on the current size, so the inputs reset when anyone resizes the canvas. */
function ResizeForm({ size }: { size: CanvasSize }) {
  const [width, setWidth] = useState(size.width)
  const [height, setHeight] = useState(size.height)
  const [status, setStatus] = useState<Status>({ kind: 'idle' })
  const sending = status.kind === 'sending'
  const unchanged = width === size.width && height === size.height
  const crops = width < size.width || height < size.height

  function update(set: (n: number) => void, value: string) {
    set(Math.max(1, clamp(Number(value), MAX_CANVAS_DIMENSION)))
    if (!sending) setStatus({ kind: 'idle' })
  }

  async function handleSubmit(e: React.SubmitEvent<HTMLFormElement>) {
    e.preventDefault()
    if (crops && !window.confirm(
      `Shrinking to ${width}×${height} permanently deletes everything outside it. Continue?`,
    )) return

    setStatus({ kind: 'sending' })
    try {
      await resizeCanvas({ width, height })
      // On success this form remounts with the new size (via the WS 'resize' message).
      setStatus({ kind: 'done', message: `Resized to ${width}×${height}.` })
    } catch (err) {
      setStatus({ kind: 'error', message: errorMessage(err, 'Resize failed.') })
    }
  }

  return (
    <form className="admin-section admin-tile" onSubmit={handleSubmit}>
      <h2>Resize canvas</h2>

      <div className="admin-corners">
        <label>
          width
          <input type="number" min={1} max={MAX_CANVAS_DIMENSION} value={width}
            onChange={(e) => update(setWidth, e.target.value)} disabled={sending} required />
        </label>
        <label>
          height
          <input type="number" min={1} max={MAX_CANVAS_DIMENSION} value={height}
            onChange={(e) => update(setHeight, e.target.value)} disabled={sending} required />
        </label>
      </div>

      <div className="admin-actions">
        <span className="admin-size">
          Now {size.width}×{size.height}.
        </span>
        <button type="submit" disabled={sending || unchanged}>
          {sending ? 'Resizing…' : 'Resize'}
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
    <form className="admin-section admin-tile" onSubmit={handleSubmit}>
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

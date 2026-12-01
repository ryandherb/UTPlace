import { useEffect, useState } from 'react'
import { PALETTE, type PixelHistoryEntry, type PixelInfoResponse } from '@utplace/shared'
import type { HoverPixel } from './CanvasView.tsx'
import { cachedPixelInfo, fetchPixelInfo, onPixelInfoInvalidated, pixelKey } from '../lib/pixelInfo.ts'

/** How long the cursor must rest on a pixel before an admin lookup is sent. */
const LOOKUP_DELAY_MS = 250
const OFFSET_PX = 14
const FLIP_MARGIN_X = 280
const FLIP_MARGIN_Y = 160

type Lookup =
  | { kind: 'loading' }
  | { kind: 'done'; info: PixelInfoResponse }
  | { kind: 'error'; message: string }

interface Props {
  hover: HoverPixel | null
  /** Admins also see who placed the pixel. The server re-checks the role. */
  isAdmin: boolean
}

/** Follows the cursor over the board: coordinates for everyone, placement history for admins. */
export function PixelTooltip({ hover, isAdmin }: Props) {
  const x = hover?.x
  const y = hover?.y
  const key = isAdmin && x !== undefined && y !== undefined ? pixelKey(x, y) : null
  // A failed lookup, remembered for the pixel it was for. Successes live in the shared cache.
  const [failure, setFailure] = useState<{ key: string; message: string } | null>(null)
  // Bumped when the cache changes (a lookup lands, or a live update invalidates entries) so we re-read it.
  const [, setGeneration] = useState(0)

  useEffect(() => onPixelInfoInvalidated(() => setGeneration((g) => g + 1)), [])

  const cached = x !== undefined && y !== undefined ? cachedPixelInfo(x, y) : undefined
  const needsFetch = key !== null && !cached && failure?.key !== key

  useEffect(() => {
    if (!needsFetch || x === undefined || y === undefined) return
    let cancelled = false
    const timer = setTimeout(() => {
      fetchPixelInfo(x, y)
        .then(() => !cancelled && setGeneration((g) => g + 1))
        .catch((err: Error & { status?: number }) => {
          if (cancelled) return
          const message = err.status === 401 || err.status === 403 ? 'Not allowed' : 'Lookup failed'
          setFailure({ key: pixelKey(x, y), message })
        })
    }, LOOKUP_DELAY_MS)
    return () => {
      cancelled = true
      clearTimeout(timer)
    }
  }, [needsFetch, x, y])

  if (!hover) return null

  const lookup: Lookup = cached
    ? { kind: 'done', info: cached }
    : failure && failure.key === key
      ? { kind: 'error', message: failure.message }
      : { kind: 'loading' }

  // Flip to the other side of the cursor near the right/bottom edges so it stays on screen.
  const flipX = hover.clientX > window.innerWidth - FLIP_MARGIN_X
  const flipY = hover.clientY > window.innerHeight - FLIP_MARGIN_Y

  return (
    <div
      className="pixel-tooltip"
      style={{
        left: hover.clientX + (flipX ? -OFFSET_PX : OFFSET_PX),
        top: hover.clientY + (flipY ? -OFFSET_PX : OFFSET_PX),
        transform: `translate(${flipX ? '-100%' : '0'}, ${flipY ? '-100%' : '0'})`,
      }}
      role="tooltip"
    >
      <div className="pixel-tooltip-coords">({hover.x}, {hover.y})</div>
      {isAdmin && <AdminDetails lookup={lookup} />}
    </div>
  )
}

function AdminDetails({ lookup }: { lookup: Lookup }) {
  if (lookup.kind === 'loading') return <div className="pixel-tooltip-muted">Loading…</div>
  if (lookup.kind === 'error') return <div className="pixel-tooltip-error">{lookup.message}</div>

  const [latest, ...older] = lookup.info.history
  if (!latest) return <div className="pixel-tooltip-muted">Never placed</div>

  return (
    <>
      <div className="pixel-tooltip-latest">
        <Swatch color={latest.color} />
        <span>
          {latest.kind === 'region' ? 'Admin fill by ' : 'Placed by '}
          <strong>{who(latest)}</strong>
          <span className="pixel-tooltip-muted"> · {timeAgo(latest.placedAt)}</span>
        </span>
      </div>
      {older.length > 0 && (
        <ul className="pixel-tooltip-history">
          {older.map((entry, i) => (
            <li key={i}>
              <Swatch color={entry.color} />
              <span>
                {entry.kind === 'region' && 'fill · '}
                {who(entry)}
                <span className="pixel-tooltip-muted"> · {timeAgo(entry.placedAt)}</span>
              </span>
            </li>
          ))}
        </ul>
      )}
    </>
  )
}

function Swatch({ color }: { color: number }) {
  return <span className="pixel-tooltip-swatch" style={{ background: PALETTE[color] ?? 'transparent' }} />
}

function who(entry: PixelHistoryEntry): string {
  return entry.displayName ?? entry.email ?? 'deleted user'
}

function timeAgo(iso: string): string {
  const seconds = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 1000))
  if (seconds < 10) return 'just now'
  if (seconds < 60) return `${seconds}s ago`
  const minutes = Math.round(seconds / 60)
  if (minutes < 60) return `${minutes}m ago`
  const hours = Math.round(minutes / 60)
  if (hours < 24) return `${hours}h ago`
  return new Date(iso).toLocaleDateString()
}

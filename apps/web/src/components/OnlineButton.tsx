import { useEffect, useRef, useState } from 'react'
import type { PublicOnlineResponse } from '@utplace/shared'
import { getPublicOnline } from '../lib/api.ts'

const REFRESH_MS = 10_000

/**
 * "N online" in the header; click to see who. The count comes live over the socket;
 * the list (GET /api/online) is fetched when opened and refreshed while open.
 */
export function OnlineButton({ online }: { online: number }) {
  const [open, setOpen] = useState(false)
  const [data, setData] = useState<PublicOnlineResponse | null>(null)
  const [error, setError] = useState(false)
  const rootRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!open) return
    let cancelled = false
    async function load() {
      try {
        const next = await getPublicOnline()
        if (cancelled) return
        setData(next)
        setError(false)
      } catch {
        if (!cancelled) setError(true)
      }
    }
    void load()
    const timer = setInterval(load, REFRESH_MS)

    // Close on a click outside or Escape.
    function onPointerDown(e: PointerEvent) {
      if (!rootRef.current?.contains(e.target as Node)) setOpen(false)
    }
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === 'Escape') setOpen(false)
    }
    document.addEventListener('pointerdown', onPointerDown)
    document.addEventListener('keydown', onKeyDown)

    return () => {
      cancelled = true
      clearInterval(timer)
      document.removeEventListener('pointerdown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [open])

  return (
    <div className="online" ref={rootRef}>
      <button
        type="button"
        className="online-count"
        aria-expanded={open}
        aria-haspopup="dialog"
        onClick={() => setOpen((o) => !o)}
      >
        {online.toLocaleString()} online
      </button>

      {open && (
        <div className="online-popover" role="dialog" aria-label="Who's online">
          <h2>Online now</h2>
          {error && !data && <p className="online-note">Couldn't load the list.</p>}
          {!data && !error && <p className="online-note">Loading…</p>}
          {data && (
            <>
              {data.names.length > 0 ? (
                <ul className="online-list">
                  {data.names.map((name, i) => <li key={`${i}:${name}`}>{name}</li>)}
                </ul>
              ) : (
                <p className="online-note">Nobody logged in right now.</p>
              )}
              {data.anonymous > 0 && (
                <p className="online-note">
                  + {data.anonymous.toLocaleString()} logged-out {data.anonymous === 1 ? 'viewer' : 'viewers'}
                </p>
              )}
            </>
          )}
        </div>
      )}
    </div>
  )
}

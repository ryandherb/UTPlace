import { useEffect, useRef, useState } from 'react'
import type { LeaderboardResponse, LeaderboardWindow } from '@utplace/shared'
import { getLeaderboard } from '../lib/api.ts'
import { HeaderButton } from './HeaderButton.tsx'

const REFRESH_MS = 15_000

const TABS: { window: LeaderboardWindow; label: string; empty: string }[] = [
  { window: 'day', label: 'Today', empty: 'No pixels placed yet today.' },
  { window: 'week', label: 'This week', empty: 'No pixels placed yet this week.' },
  { window: 'all', label: 'All time', empty: 'No pixels placed yet.' },
]

function pixels(n: number): string {
  return `${n.toLocaleString()} ${n === 1 ? 'pixel' : 'pixels'}`
}

/**
 * "Leaderboard" in the header; click to see who has placed the most pixels today, this
 * week or all time (GET /api/leaderboard). Fetched when opened or when the tab changes,
 * and refreshed while open.
 */
export function LeaderboardButton({ signedIn }: { signedIn: boolean }) {
  const [open, setOpen] = useState(false)
  const [range, setRange] = useState<LeaderboardWindow>('day')
  const [data, setData] = useState<LeaderboardResponse | null>(null)
  const [error, setError] = useState(false)
  const rootRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!open) return
    let cancelled = false
    async function load() {
      try {
        const next = await getLeaderboard(range)
        if (cancelled) return
        setData(next)
        setError(false)
      } catch {
        if (!cancelled) setError(true)
      }
    }
    void load()
    const timer = setInterval(load, REFRESH_MS)
    return () => {
      cancelled = true
      clearInterval(timer)
    }
  }, [open, range, signedIn])

  useEffect(() => {
    if (!open) return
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
      document.removeEventListener('pointerdown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [open])

  const tab = TABS.find((t) => t.window === range)!
  // Don't show the previous tab's list under the new tab's heading.
  const shown = data?.window === range ? data : null

  return (
    <div className="leaderboard" ref={rootRef}>
      <HeaderButton aria-expanded={open} aria-haspopup="dialog" onClick={() => setOpen((o) => !o)}>
        Leaderboard
      </HeaderButton>

      {open && (
        <div className="leaderboard-popover" role="dialog" aria-label="Leaderboard">
          <h2>Leaderboard</h2>
          <div className="leaderboard-tabs" role="tablist">
            {TABS.map((t) => (
              <button
                key={t.window}
                type="button"
                role="tab"
                aria-selected={t.window === range}
                className="leaderboard-tab"
                onClick={() => setRange(t.window)}
              >
                {t.label}
              </button>
            ))}
          </div>

          {error && !shown && <p className="online-note">Couldn't load the leaderboard.</p>}
          {!shown && !error && <p className="online-note">Loading…</p>}
          {shown && (
            <>
              {shown.entries.length > 0 ? (
                <ol className="leaderboard-list">
                  {shown.entries.map((e, i) => (
                    <li key={`${i}:${e.name}`}>
                      <span className="leaderboard-rank">{e.rank}.</span>
                      <span className="leaderboard-name">{e.name}</span>
                      <span className="leaderboard-count">{e.count.toLocaleString()}</span>
                    </li>
                  ))}
                </ol>
              ) : (
                <p className="online-note">{tab.empty}</p>
              )}
              {signedIn && (
                <p className="leaderboard-me">
                  {shown.me
                    ? <>You: #{shown.me.rank.toLocaleString()} · {pixels(shown.me.count)}</>
                    : <>Place a pixel to get on the board.</>}
                </p>
              )}
            </>
          )}
        </div>
      )}
    </div>
  )
}

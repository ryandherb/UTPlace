import { useCallback, useEffect, useState, type ReactNode } from 'react'
import {
  PALETTE,
  ROLES,
  type AdminUser,
  type AdminUserRef,
  type ModAction,
  type Report,
  type ReportStatus,
  type Role,
} from '@utplace/shared'
import {
  banUser,
  getModActions,
  getReports,
  muteUser,
  resolveReport,
  revertUserPixels,
  searchUsers,
  setUserRole,
  unbanUser,
  unmuteUser,
} from '../lib/api.ts'
import { errorMessage, type Status } from '../lib/adminStatus.ts'
import { ConfirmDialog } from './ConfirmDialog.tsx'

/**
 * Moderation tiles for the admin console: the report queue, user lookup (ban, unban, mute,
 * roles, pixel revert) and the read-only moderation log. The server checks every action
 * (only the owner can grant admin or ban an admin), so these only show the choices.
 */

const MUTE_CHOICES = [
  { minutes: 10, label: '10 min' },
  { minutes: 60, label: '1 hour' },
  { minutes: 24 * 60, label: '24 hours' },
] as const

function nameOf(user: AdminUserRef | null): string {
  if (!user) return 'deleted user'
  return user.displayName ?? user.email ?? user.userId
}

function Who({ user }: { user: AdminUserRef | null }) {
  return (
    <>
      <span className="online-name">{nameOf(user)}</span>
      {user?.displayName && user.email && <span className="online-email">{user.email}</span>}
    </>
  )
}

function StatusLine({ status }: { status: Status }) {
  if (status.kind === 'done') {
    return <p className="login-message login-message--success" role="status">{status.message}</p>
  }
  if (status.kind === 'error') {
    return <p className="login-message login-message--error" role="alert">{status.message}</p>
  }
  return null
}

function timeAgo(iso: string): string {
  return new Date(iso).toLocaleString(undefined, { dateStyle: 'short', timeStyle: 'short' })
}

/** Ban confirmation, with the option to also put back what was under their pixels. */
function BanDialog({ name, onConfirm, onCancel }: {
  name: string
  onConfirm: (revertPixels: boolean) => void
  onCancel: () => void
}) {
  const [revert, setRevert] = useState(false)
  return (
    <ConfirmDialog
      title={`Ban ${name}?`}
      confirmLabel={revert ? 'Ban and revert' : 'Ban'}
      typeToConfirm={revert ? 'REVERT' : undefined}
      onConfirm={() => onConfirm(revert)}
      onCancel={onCancel}
    >
      <p>
        They're signed out on every device right away, their open pages are disconnected, and
        they can't sign in, place pixels or chat until unbanned.
      </p>
      <label className="mod-check">
        <input type="checkbox" checked={revert} onChange={(e) => setRevert(e.target.checked)} />
        Also revert their pixels that are still showing to what was there before
      </label>
      {revert && (
        <p>Reverting changes the canvas for everyone and can't be undone.</p>
      )}
    </ConfirmDialog>
  )
}

function MuteSelect({ disabled, onMute }: { disabled: boolean; onMute: (minutes: number) => void }) {
  return (
    <select
      aria-label="Mute in chat"
      value=""
      disabled={disabled}
      onChange={(e) => {
        const minutes = Number(e.target.value)
        if (minutes > 0) onMute(minutes)
      }}
    >
      <option value="">Mute…</option>
      {MUTE_CHOICES.map((c) => (
        <option key={c.minutes} value={c.minutes}>{c.label}</option>
      ))}
    </select>
  )
}

// ---------------------------------------------------------------------------
// Report queue
// ---------------------------------------------------------------------------

const REPORT_TABS: { status: ReportStatus; label: string }[] = [
  { status: 'open', label: 'Open' },
  { status: 'actioned', label: 'Actioned' },
  { status: 'dismissed', label: 'Dismissed' },
]

export function ReportQueue() {
  const [tab, setTab] = useState<ReportStatus>('open')
  const [reports, setReports] = useState<Report[] | null>(null)
  const [nextBefore, setNextBefore] = useState<string | null>(null)
  const [status, setStatus] = useState<Status>({ kind: 'idle' })
  const [busyId, setBusyId] = useState<string | null>(null)
  const [banning, setBanning] = useState<Report | null>(null)

  const load = useCallback(async (status: ReportStatus, before?: string) => {
    setStatus({ kind: 'sending' })
    try {
      const page = await getReports(status, before)
      setReports((prev) => (before && prev ? [...prev, ...page.reports] : page.reports))
      setNextBefore(page.nextBefore)
      setStatus({ kind: 'idle' })
    } catch (err) {
      setStatus({ kind: 'error', message: errorMessage(err, 'Could not load reports.') })
    }
  }, [])

  // First page of each tab on open/switch; Refresh and "Load older" go through load().
  useEffect(() => {
    let cancelled = false
    getReports(tab)
      .then((page) => {
        if (cancelled) return
        setReports(page.reports)
        setNextBefore(page.nextBefore)
      })
      .catch((err) => {
        if (!cancelled) setStatus({ kind: 'error', message: errorMessage(err, 'Could not load reports.') })
      })
    return () => {
      cancelled = true
    }
  }, [tab])

  async function resolve(report: Report, action: () => Promise<{ revertedPixels?: number }>, done: string) {
    setBusyId(report.id)
    try {
      const result = await action()
      const reverted = result.revertedPixels !== undefined ? ` Reverted ${result.revertedPixels} pixels.` : ''
      // A ban closes every open report against that user, so reload rather than drop one row.
      await load(tab)
      setStatus({ kind: 'done', message: done + reverted })
    } catch (err) {
      setStatus({ kind: 'error', message: errorMessage(err, 'Could not resolve the report.') })
    } finally {
      setBusyId(null)
    }
  }

  const loading = status.kind === 'sending'

  return (
    <section className="admin-section admin-tile admin-tile--wide">
      <h2>Reports</h2>
      <div className="admin-actions mod-tabs" role="tablist">
        {REPORT_TABS.map((t) => (
          <button
            key={t.status}
            type="button"
            role="tab"
            aria-selected={tab === t.status}
            className={tab === t.status ? 'mod-tab mod-tab--active' : 'mod-tab'}
            onClick={() => {
              if (t.status === tab) return
              setReports(null)
              setNextBefore(null)
              setStatus({ kind: 'idle' })
              setTab(t.status)
            }}
          >
            {t.label}
          </button>
        ))}
        <button type="button" className="link-button" onClick={() => load(tab)} disabled={loading}>
          {loading ? 'Loading…' : 'Refresh'}
        </button>
      </div>
      <StatusLine status={status} />

      {!reports && status.kind !== 'error' && <span className="admin-size">Loading…</span>}
      {reports && reports.length === 0 && <span className="admin-size">No {tab} reports.</span>}
      {reports && reports.length > 0 && (
        <ul className="online-list mod-list">
          {reports.map((r) => (
            <li key={r.id} className="mod-item">
              <div className="mod-item-head">
                <Who user={r.user} />
                {r.user.banned && <span className="suspect-tag">banned</span>}
                {r.user.role && r.user.role !== 'user' && <span className="mod-tag">{r.user.role}</span>}
                <span className="online-tabs">
                  {r.automatic ? 'auto' : <>by {nameOf(r.reporter)}</>} · {timeAgo(r.createdAt)}
                </span>
              </div>
              <span className="mod-description">{r.description}</span>
              {r.messageText && <blockquote className="mod-quote">{r.messageText}</blockquote>}
              {r.status === 'open' ? (
                <div className="mod-buttons">
                  <button
                    type="button"
                    disabled={busyId !== null}
                    onClick={() => resolve(r, () => resolveReport(r.id, { action: 'dismiss' }), 'Report dismissed.')}
                  >
                    Dismiss
                  </button>
                  <MuteSelect
                    disabled={busyId !== null}
                    onMute={(minutes) =>
                      resolve(r, () => resolveReport(r.id, { action: 'mute', minutes }), `Muted ${nameOf(r.user)}.`)
                    }
                  />
                  <button
                    type="button"
                    className="admin-confirm-danger"
                    disabled={busyId !== null || r.user.banned}
                    onClick={() => setBanning(r)}
                  >
                    Ban…
                  </button>
                </div>
              ) : (
                <span className="admin-size">
                  {r.status === 'dismissed' ? 'Dismissed' : 'Actioned'} by {nameOf(r.resolvedBy)}
                  {r.resolvedAt && <> · {timeAgo(r.resolvedAt)}</>}
                </span>
              )}
            </li>
          ))}
        </ul>
      )}
      {nextBefore && (
        <button type="button" className="link-button" onClick={() => load(tab, nextBefore)} disabled={loading}>
          Load older
        </button>
      )}

      {banning && (
        <BanDialog
          name={nameOf(banning.user)}
          onCancel={() => setBanning(null)}
          onConfirm={(revertPixels) => {
            const report = banning
            setBanning(null)
            void resolve(
              report,
              () => resolveReport(report.id, { action: 'ban', revertPixels }),
              `Banned ${nameOf(report.user)}.`,
            )
          }}
        />
      )}
    </section>
  )
}

// ---------------------------------------------------------------------------
// Users
// ---------------------------------------------------------------------------

export function UserTools() {
  const [query, setQuery] = useState('')
  const [users, setUsers] = useState<AdminUser[] | null>(null)
  const [status, setStatus] = useState<Status>({ kind: 'idle' })
  const [busyId, setBusyId] = useState<string | null>(null)
  const [confirm, setConfirm] = useState<{ kind: 'ban' | 'revert'; user: AdminUser } | null>(null)
  const searching = status.kind === 'sending' && busyId === null

  async function search(e: React.SubmitEvent<HTMLFormElement>) {
    e.preventDefault()
    setStatus({ kind: 'sending' })
    try {
      setUsers((await searchUsers(query.trim())).users)
      setStatus({ kind: 'idle' })
    } catch (err) {
      setStatus({ kind: 'error', message: errorMessage(err, 'Search failed.') })
    }
  }

  /** Run an action on one user and swap in their updated row. */
  async function act(
    user: AdminUser,
    action: () => Promise<{ user?: AdminUser; revertedPixels?: number }>,
    done: string,
  ) {
    setBusyId(user.userId)
    setStatus({ kind: 'sending' })
    try {
      const result = await action()
      if (result.user) {
        const next = result.user
        setUsers((prev) => prev?.map((u) => (u.userId === next.userId ? next : u)) ?? null)
      }
      const reverted = result.revertedPixels !== undefined ? ` Reverted ${result.revertedPixels} pixels.` : ''
      setStatus({ kind: 'done', message: done + reverted })
    } catch (err) {
      setStatus({ kind: 'error', message: errorMessage(err, 'That didn’t work.') })
    } finally {
      setBusyId(null)
    }
  }

  return (
    <section className="admin-section admin-tile">
      <h2>Users</h2>
      <form className="mod-search" onSubmit={search}>
        <input
          type="search"
          placeholder="Email or display name"
          aria-label="Find a user by email or display name"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          minLength={2}
          required
        />
        <button type="submit" disabled={searching || query.trim().length < 2}>
          {searching ? 'Searching…' : 'Find'}
        </button>
      </form>
      <StatusLine status={status} />

      {users && users.length === 0 && <span className="admin-size">Nobody matches.</span>}
      {users && users.length > 0 && (
        <ul className="online-list mod-list">
          {users.map((u) => {
            const busy = busyId !== null
            // Null unless they were muted when this row was fetched.
            const muted = u.mutedUntil !== null
            return (
              <li key={u.userId} className="mod-item">
                <div className="mod-item-head">
                  <Who user={u} />
                  {u.isOwner && <span className="mod-tag">owner</span>}
                  {u.banned && <span className="suspect-tag">banned</span>}
                  {muted && (
                    <span className="suspect-tag">
                      muted until {new Date(u.mutedUntil!).toLocaleTimeString(undefined, { timeStyle: 'short' })}
                    </span>
                  )}
                  {u.openReports > 0 && (
                    <span className="online-tabs">{u.openReports} open report{u.openReports === 1 ? '' : 's'}</span>
                  )}
                </div>
                {!u.isOwner && (
                  <div className="mod-buttons">
                    <select
                      aria-label={`Role for ${nameOf(u)}`}
                      value={u.role}
                      disabled={busy}
                      onChange={(e) => {
                        const role = e.target.value as Role
                        void act(u, () => setUserRole(u.userId, role), `${nameOf(u)} is now ${role}.`)
                      }}
                    >
                      {ROLES.map((r) => <option key={r} value={r}>{r}</option>)}
                    </select>
                    {muted ? (
                      <button type="button" disabled={busy}
                        onClick={() => act(u, () => unmuteUser(u.userId), `Unmuted ${nameOf(u)}.`)}>
                        Unmute
                      </button>
                    ) : (
                      <MuteSelect disabled={busy}
                        onMute={(minutes) => act(u, () => muteUser(u.userId, minutes), `Muted ${nameOf(u)}.`)} />
                    )}
                    <button type="button" disabled={busy} onClick={() => setConfirm({ kind: 'revert', user: u })}>
                      Revert pixels…
                    </button>
                    {u.banned ? (
                      <button type="button" disabled={busy}
                        onClick={() => act(u, () => unbanUser(u.userId), `Unbanned ${nameOf(u)}.`)}>
                        Unban
                      </button>
                    ) : (
                      <button type="button" className="admin-confirm-danger" disabled={busy}
                        onClick={() => setConfirm({ kind: 'ban', user: u })}>
                        Ban…
                      </button>
                    )}
                  </div>
                )}
              </li>
            )
          })}
        </ul>
      )}

      {confirm?.kind === 'ban' && (
        <BanDialog
          name={nameOf(confirm.user)}
          onCancel={() => setConfirm(null)}
          onConfirm={(revertPixels) => {
            const user = confirm.user
            setConfirm(null)
            void act(user, () => banUser(user.userId, { revertPixels }), `Banned ${nameOf(user)}.`)
          }}
        />
      )}
      {confirm?.kind === 'revert' && (
        <ConfirmDialog
          title={`Revert ${nameOf(confirm.user)}'s pixels?`}
          confirmLabel="Revert pixels"
          typeToConfirm="REVERT"
          onCancel={() => setConfirm(null)}
          onConfirm={() => {
            const user = confirm.user
            setConfirm(null)
            void act(user, () => revertUserPixels(user.userId), 'Done.')
          }}
        >
          <p>
            Every pixel of theirs that is still showing goes back to what was there before they
            placed it (white if nothing was). Pixels others have since painted over are left alone.
          </p>
          <p>This changes the canvas for everyone and can't be undone.</p>
        </ConfirmDialog>
      )}
    </section>
  )
}

// ---------------------------------------------------------------------------
// Moderation log
// ---------------------------------------------------------------------------

function num(details: Record<string, unknown>, key: string): number | undefined {
  const v = details[key]
  return typeof v === 'number' ? v : undefined
}

function describe(a: ModAction): ReactNode {
  const d = a.details
  const target = <strong>{nameOf(a.target)}</strong>
  switch (a.action) {
    case 'mute': return <>muted {target} for {num(d, 'minutes')} min</>
    case 'unmute': return <>unmuted {target}</>
    case 'delete-message': return a.target ? <>deleted a message by {target}</> : <>deleted a chat message</>
    case 'ban': return <>banned {target}{d.revertPixels ? ' (reverting pixels)' : ''}</>
    case 'unban': return <>unbanned {target}</>
    case 'revert-pixels': return <>reverted {num(d, 'pixels') ?? 0} pixels by {target}</>
    case 'role': return <>changed {target} from {String(d.from)} to {String(d.to)}</>
    case 'fill': {
      const color = num(d, 'color') ?? 0
      return (
        <>
          filled ({num(d, 'x1')}, {num(d, 'y1')})–({num(d, 'x2')}, {num(d, 'y2')}) with{' '}
          <span className="admin-confirm-swatch" style={{ background: PALETTE[color] }} />
        </>
      )
    }
    case 'resize': return <>resized the canvas to {num(d, 'width')}×{num(d, 'height')}</>
    case 'announce': return <>announced “{String(d.message ?? '')}”</>
    case 'clear-announcement': return <>cleared the announcement</>
    case 'resolve-report': {
      const how = d.resolution === 'dismiss' ? 'dismissed' : d.resolution === 'mute' ? 'muted for' : 'banned for'
      const extra = num(d, 'closedReports')
      return <>{how} a report about {target}{extra ? ` (closed ${extra} reports)` : ''}</>
    }
    case 'wipe-leaderboard': return <>wiped the leaderboard</>
  }
}

export function ModLog() {
  const [actions, setActions] = useState<ModAction[] | null>(null)
  const [nextBefore, setNextBefore] = useState<string | null>(null)
  const [status, setStatus] = useState<Status>({ kind: 'idle' })
  const loading = status.kind === 'sending'

  async function load(before?: string) {
    setStatus({ kind: 'sending' })
    try {
      const page = await getModActions(before)
      setActions((prev) => (before && prev ? [...prev, ...page.actions] : page.actions))
      setNextBefore(page.nextBefore)
      setStatus({ kind: 'idle' })
    } catch (err) {
      setStatus({ kind: 'error', message: errorMessage(err, 'Could not load the moderation log.') })
    }
  }

  return (
    <section className="admin-section admin-tile admin-tile--wide">
      <h2>Moderation log</h2>
      <div className="admin-actions">
        <span className="admin-size">Every staff action: mutes, deletes, bans, roles, fills, resizes.</span>
        <button type="button" onClick={() => load()} disabled={loading}>
          {loading ? 'Loading…' : actions ? 'Refresh' : 'Show'}
        </button>
      </div>
      <StatusLine status={status} />
      {actions && actions.length === 0 && <span className="admin-size">Nothing yet.</span>}
      {actions && actions.length > 0 && (
        <ul className="online-list mod-list">
          {actions.map((a) => (
            <li key={a.id}>
              <span>
                <strong>{nameOf(a.actor)}</strong> {describe(a)}
              </span>
              <span className="online-tabs">{timeAgo(a.createdAt)}</span>
            </li>
          ))}
        </ul>
      )}
      {nextBefore && (
        <button type="button" className="link-button" onClick={() => load(nextBefore)} disabled={loading}>
          Load older
        </button>
      )}
    </section>
  )
}

import type { FastifyBaseLogger } from 'fastify'
import {
  MOD_ACTIONS_PAGE_SIZE,
  REPORTS_PAGE_SIZE,
  USER_SEARCH_LIMIT,
  type AdminUser,
  type AdminUserRef,
  type ModAction,
  type ModActionType,
  type ModActionsResponse,
  type Report,
  type ReportStatus,
  type ReportsResponse,
  type ResolveReportBody,
  type Role,
} from '@utplace/shared'
import type { z } from 'zod'
import { destroyAllSessions, type User } from './auth.ts'
import { getCanvasSize, setPixels, type PixelWrite } from './canvas.ts'
import { canMute, muteUser, mutedUntil } from './chat.ts'
import { recordPixels, sql } from './db.ts'
import { env } from './env.ts'
import { keys, redis } from './redis.ts'
import { publishPixels, publishResize } from './ws.ts'

/**
 * Staff tools behind the admin panel: the moderation log, user lookup, bans, roles,
 * pixel reverts and the report queue. Routes live in routes/admin.ts; every function
 * here trusts that its caller already checked the actor is an admin.
 */

/** A refusal to hand back to the client as `reply.code(status).send({ error })`. */
export class ModerationError extends Error {
  status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

export function isOwner(userId: string): boolean {
  return !!env.OWNER_USER_ID && userId === env.OWNER_USER_ID
}

// ---------------------------------------------------------------------------
// Moderation log
// ---------------------------------------------------------------------------

/**
 * Record a staff action. Best-effort, like recordPixel: the action has already happened,
 * so a failed insert is logged rather than failing the request.
 */
export function logModAction(
  log: FastifyBaseLogger,
  actorId: string,
  action: ModActionType,
  targetUserId: string | null,
  details: Record<string, unknown> = {},
): void {
  sql`
    insert into public.mod_actions (actor_id, action, target_user_id, details)
    values (${actorId}, ${action}, ${targetUserId}, ${sql.json(details as Parameters<typeof sql.json>[0])})
  `.catch((err) => log.error({ err, actorId, action, targetUserId, details }, 'failed to record mod action'))
}

function ref(id: string | null, email: string | null, displayName: string | null): AdminUserRef | null {
  return id ? { userId: id, email, displayName } : null
}

export async function listModActions(before?: string): Promise<ModActionsResponse> {
  const rows = await sql<{
    id: string
    created_at: Date
    action: ModActionType
    details: Record<string, unknown>
    actor_id: string | null
    actor_email: string | null
    actor_name: string | null
    target_user_id: string | null
    target_email: string | null
    target_name: string | null
  }[]>`
    select m.id::text as id, m.created_at, m.action, m.details,
      m.actor_id, a.email as actor_email, a.display_name as actor_name,
      m.target_user_id, t.email as target_email, t.display_name as target_name
    from public.mod_actions m
    left join public.profiles a on a.id = m.actor_id
    left join public.profiles t on t.id = m.target_user_id
    ${before ? sql`where m.id < ${before}` : sql``}
    order by m.id desc
    limit ${MOD_ACTIONS_PAGE_SIZE + 1}
  `
  const page = rows.slice(0, MOD_ACTIONS_PAGE_SIZE)
  const actions = page.map((r): ModAction => ({
    id: r.id,
    createdAt: new Date(r.created_at).toISOString(),
    action: r.action,
    actor: ref(r.actor_id, r.actor_email, r.actor_name),
    target: ref(r.target_user_id, r.target_email, r.target_name),
    details: r.details ?? {},
  }))
  return { actions, nextBefore: rows.length > MOD_ACTIONS_PAGE_SIZE ? page.at(-1)!.id : null }
}

// ---------------------------------------------------------------------------
// Users
// ---------------------------------------------------------------------------

type UserRow = {
  id: string
  email: string
  display_name: string | null
  role: Role
  banned: boolean
  open_reports: number
}

async function toAdminUsers(rows: UserRow[]): Promise<AdminUser[]> {
  const mutes = await Promise.all(rows.map((r) => mutedUntil(r.id)))
  return rows.map((r, i) => ({
    userId: r.id,
    email: r.email,
    displayName: r.display_name,
    role: r.role,
    banned: r.banned,
    isOwner: isOwner(r.id),
    mutedUntil: mutes[i] ?? null,
    openReports: r.open_reports,
  }))
}

const USER_COLUMNS = sql`
  p.id, p.email, p.display_name, p.role, p.banned,
  (select count(*)::int from public.reports r where r.user_id = p.id and r.status = 'open') as open_reports
`

/** `%` and `_` typed into the search box are matched literally. */
function escapeLike(s: string): string {
  return s.replace(/[\\%_]/g, '\\$&')
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** Profiles whose email or display name contains `q` (or whose id is `q`), exact matches first. */
export async function searchUsers(q: string): Promise<AdminUser[]> {
  const pattern = `%${escapeLike(q)}%`
  const rows = await sql<UserRow[]>`
    select ${USER_COLUMNS}
    from public.profiles p
    where p.email ilike ${pattern}
      or p.display_name ilike ${pattern}
      ${UUID_PATTERN.test(q) ? sql`or p.id = ${q}` : sql``}
    order by (lower(p.email) = lower(${q}) or lower(p.display_name) = lower(${q})) desc, p.email
    limit ${USER_SEARCH_LIMIT}
  `
  return toAdminUsers(rows)
}

export async function getAdminUser(userId: string): Promise<AdminUser | null> {
  const rows = await sql<UserRow[]>`select ${USER_COLUMNS} from public.profiles p where p.id = ${userId}`
  return (await toAdminUsers(rows))[0] ?? null
}

/** The target's profile, or a 404. Also refuses acting on yourself or on the owner. */
async function targetOf(actor: User, userId: string, verb: string): Promise<AdminUser> {
  const target = await getAdminUser(userId)
  if (!target) throw new ModerationError(404, 'No such user.')
  if (target.userId === actor.id) throw new ModerationError(400, `You can't ${verb} yourself.`)
  if (target.isOwner) throw new ModerationError(403, `Nobody can ${verb} the owner.`)
  return target
}

/** Close every socket the user has open, on every server instance. */
export async function kickUser(userId: string): Promise<void> {
  await redis.publish(keys.kickChannel, userId)
}

/**
 * Ban a user: they can't sign in, place pixels or chat; every session is logged out and
 * every open socket closed. Only the owner can ban an admin.
 */
export async function banUser(
  log: FastifyBaseLogger, actor: User, userId: string, { revertPixels = false } = {},
): Promise<{ revertedPixels?: number }> {
  const target = await targetOf(actor, userId, 'ban')
  if (target.role === 'admin' && !isOwner(actor.id)) {
    throw new ModerationError(403, 'Only the owner can ban an admin.')
  }

  await sql`update public.profiles set banned = true where id = ${userId}`
  await destroyAllSessions(userId)
  await kickUser(userId)
  logModAction(log, actor.id, 'ban', userId, { revertPixels })

  if (!revertPixels) return {}
  return { revertedPixels: await revertUserPixels(log, actor, userId) }
}

export async function unbanUser(log: FastifyBaseLogger, actor: User, userId: string): Promise<void> {
  const target = await targetOf(actor, userId, 'unban')
  if (!target.banned) throw new ModerationError(409, "That user isn't banned.")
  await sql`update public.profiles set banned = false where id = ${userId}`
  logModAction(log, actor.id, 'unban', userId)
}

/** Admins can make mods and users; only the owner can grant or take away admin. */
export async function setUserRole(log: FastifyBaseLogger, actor: User, userId: string, role: Role): Promise<void> {
  const target = await targetOf(actor, userId, 'change the role of')
  if (target.role === role) return
  if ((role === 'admin' || target.role === 'admin') && !isOwner(actor.id)) {
    throw new ModerationError(403, 'Only the owner can grant or remove admin.')
  }
  await sql`update public.profiles set role = ${role} where id = ${userId}`
  logModAction(log, actor.id, 'role', userId, { from: target.role, to: role })
}

export async function muteUserAs(
  log: FastifyBaseLogger, actor: User, userId: string, minutes: number, details: Record<string, unknown> = {},
): Promise<void> {
  await targetOf(actor, userId, 'mute')
  if (!(await canMute(userId, actor.role))) throw new ModerationError(403, "You can't mute that user.")
  await muteUser(userId, minutes)
  logModAction(log, actor.id, 'mute', userId, { minutes, ...details })
}

// ---------------------------------------------------------------------------
// Pixel revert
// ---------------------------------------------------------------------------

/** Above this many pixels, clients are told to re-download the canvas instead of getting each one. */
const LIVE_REVERT_MAX = 500

/**
 * Put back what was under every pixel of this user's that is still showing: for each spot
 * where their placement is the latest thing there, restore the latest earlier placement or
 * fill by anyone else (white if none). The restored pixels are recorded in pixel_events
 * under the admin, so replays and the pixel hover show what happened.
 *
 * Not atomic with live placements: a pixel placed on one of these spots in the moment
 * between the query and the write is overwritten. Returns how many pixels changed.
 */
export async function revertUserPixels(log: FastifyBaseLogger, actor: User, userId: string): Promise<number> {
  const restore = await sql<PixelWrite[]>`
    with mine as (
      select distinct on (x, y) x, y, placed_at
      from public.pixel_events
      where user_id = ${userId}
      order by x, y, placed_at desc
    )
    select m.x, m.y, coalesce(prev.color, 0) as color
    from mine m
    left join lateral (
      select p.color from (
        (select e.color, e.placed_at from public.pixel_events e
          where e.x = m.x and e.y = m.y and e.placed_at < m.placed_at
            and e.user_id is distinct from ${userId}
          order by e.placed_at desc limit 1)
        union all
        (select r.color, r.placed_at from public.region_events r
          where m.x between r.x1 and r.x2 and m.y between r.y1 and r.y2 and r.placed_at < m.placed_at
            and r.admin_id is distinct from ${userId}
          order by r.placed_at desc limit 1)
      ) p
      order by p.placed_at desc
      limit 1
    ) prev on true
    -- Still theirs: nothing painted over it, and no resize cropped it away since.
    where not exists (
      select 1 from public.pixel_events e
      where e.x = m.x and e.y = m.y and e.placed_at > m.placed_at
    ) and not exists (
      select 1 from public.region_events r
      where m.x between r.x1 and r.x2 and m.y between r.y1 and r.y2 and r.placed_at > m.placed_at
    ) and not exists (
      select 1 from public.canvas_resize_events c
      where c.created_at > m.placed_at and (m.x >= c.width or m.y >= c.height)
    )
  `
  if (restore.length === 0) {
    logModAction(log, actor.id, 'revert-pixels', userId, { pixels: 0 })
    return 0
  }

  const placedAt = new Date()
  const written = await setPixels(restore.map(({ x, y, color }) => ({ x, y, color })))
  if (written.length > LIVE_REVERT_MAX) {
    // Same message a resize sends: every client re-fetches GET /api/canvas.
    const { width, height } = await getCanvasSize()
    await publishResize(width, height)
  } else {
    await publishPixels(written)
  }

  recordPixels(actor.id, written, placedAt).catch((err) =>
    log.error({ err, actorId: actor.id, userId, pixels: written.length }, 'failed to record reverted pixels'),
  )
  logModAction(log, actor.id, 'revert-pixels', userId, { pixels: written.length })
  return written.length
}

// ---------------------------------------------------------------------------
// Report queue
// ---------------------------------------------------------------------------

export async function listReports(status: ReportStatus, before?: string): Promise<ReportsResponse> {
  const rows = await sql<{
    id: string
    created_at: Date
    automatic: boolean
    description: string | null
    message_text: string | null
    status: ReportStatus
    user_id: string
    user_email: string | null
    user_name: string | null
    user_role: Role | null
    user_banned: boolean | null
    reporter_id: string | null
    reporter_email: string | null
    reporter_name: string | null
    resolved_by: string | null
    resolver_email: string | null
    resolver_name: string | null
    resolved_at: Date | null
  }[]>`
    select r.id::text as id, r.created_at, r.automatic, r.description, r.message_text, r.status,
      r.user_id, u.email as user_email, u.display_name as user_name, u.role as user_role, u.banned as user_banned,
      r.reporter_id, rp.email as reporter_email, rp.display_name as reporter_name,
      r.resolved_by, rb.email as resolver_email, rb.display_name as resolver_name, r.resolved_at
    from public.reports r
    left join public.profiles u on u.id = r.user_id
    left join public.profiles rp on rp.id = r.reporter_id
    left join public.profiles rb on rb.id = r.resolved_by
    where r.status = ${status}
      ${before ? sql`and r.id < ${before}` : sql``}
    order by r.id desc
    limit ${REPORTS_PAGE_SIZE + 1}
  `
  const page = rows.slice(0, REPORTS_PAGE_SIZE)
  const reports = page.map((r): Report => ({
    id: r.id,
    createdAt: new Date(r.created_at).toISOString(),
    automatic: r.automatic,
    description: r.description ?? '',
    messageText: r.message_text,
    status: r.status,
    user: {
      userId: r.user_id,
      email: r.user_email,
      displayName: r.user_name,
      role: r.user_role,
      banned: r.user_banned ?? false,
    },
    reporter: ref(r.reporter_id, r.reporter_email, r.reporter_name),
    resolvedBy: ref(r.resolved_by, r.resolver_email, r.resolver_name),
    resolvedAt: r.resolved_at ? new Date(r.resolved_at).toISOString() : null,
  }))
  return { reports, nextBefore: rows.length > REPORTS_PAGE_SIZE ? page.at(-1)!.id : null }
}

/**
 * Close a report: dismiss it, or mute or ban the reported user first. A ban also closes
 * every other open report against them, since there's nothing left to decide.
 */
export async function resolveReport(
  log: FastifyBaseLogger, actor: User, reportId: string, body: z.output<typeof ResolveReportBody>,
): Promise<{ revertedPixels?: number }> {
  const [report] = await sql<{ user_id: string; status: ReportStatus }[]>`
    select user_id, status from public.reports where id = ${reportId}
  `
  if (!report) throw new ModerationError(404, 'No such report.')
  if (report.status !== 'open') throw new ModerationError(409, 'That report was already resolved.')

  let result: { revertedPixels?: number } = {}
  if (body.action === 'mute') {
    await muteUserAs(log, actor, report.user_id, body.minutes, { reportId })
  } else if (body.action === 'ban') {
    result = await banUser(log, actor, report.user_id, { revertPixels: body.revertPixels })
  }

  const status: ReportStatus = body.action === 'dismiss' ? 'dismissed' : 'actioned'
  const closed = await sql<{ id: string }[]>`
    update public.reports
    set status = ${status}, resolved_by = ${actor.id}, resolved_at = now()
    where status = 'open'
      and ${body.action === 'ban' ? sql`user_id = ${report.user_id}` : sql`id = ${reportId}`}
    returning id::text as id
  `
  // Someone else resolved it while we were acting. The mute or ban still happened.
  if (body.action === 'dismiss' && closed.length === 0) {
    throw new ModerationError(409, 'That report was already resolved.')
  }
  logModAction(log, actor.id, 'resolve-report', report.user_id, {
    reportId,
    resolution: body.action,
    ...(closed.length > 1 && { closedReports: closed.length }),
  })
  return result
}

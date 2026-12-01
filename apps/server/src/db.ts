import postgres from 'postgres'
import { PIXEL_HISTORY_LIMIT, randomDisplayName, type PixelHistoryEntry, type Role } from '@utplace/shared'
import { env } from './env.ts'

/**
 * Supabase Postgres, reached through the transaction pooler. Holds what Redis shouldn't:
 * user profiles (ban flag, display name) and the full pixel history. Redis stays the
 * source of truth for the live canvas, cooldowns and sessions.
 *
 * Connects as the `postgres` role, which bypasses row level security; the tables have RLS
 * on with no policies, so the public Supabase API can't read them.
 */
export const sql = postgres(env.DATABASE_URL, {
  // The transaction pooler (port 6543) doesn't support prepared statements.
  prepare: false,
  max: 10,
  idle_timeout: 30,
  connect_timeout: 10,
})

export interface Profile {
  id: string
  email: string
  display_name: string | null
  banned: boolean
  role: Role
}

/**
 * Create the user's profile on first sign-in (or refresh the email) and return it.
 * A profile without a display name gets a random one, so nobody is shown by email.
 */
export async function upsertProfile(id: string, email: string): Promise<Profile> {
  const [profile] = await sql<Profile[]>`
    insert into public.profiles (id, email)
    values (${id}, ${email})
    on conflict (id) do update set email = excluded.email
    returning id, email, display_name, banned, role
  `
  if (!profile!.display_name) profile!.display_name = await assignRandomDisplayName(id)
  return profile!
}

/** Give the user a random display name nobody else has, and return it. */
export async function assignRandomDisplayName(userId: string): Promise<string> {
  // ~5 million names, so a clash is rare; a few tries is plenty.
  for (let attempt = 0; attempt < 10; attempt++) {
    const name = randomDisplayName()
    if (await setDisplayName(userId, name)) return name
  }
  throw new Error('Could not find a free random display name')
}

/**
 * Give every profile that has no display name a random one. Run at startup, so users
 * created before random names (whose sessions can outlive a deploy) never show by email.
 */
export async function backfillDisplayNames(): Promise<number> {
  const rows = await sql<{ id: string }[]>`
    select id from public.profiles where display_name is null or trim(display_name) = ''
  `
  for (const { id } of rows) await assignRandomDisplayName(id)
  return rows.length
}

/** True if the user is banned. A user with no profile row is not banned. */
export async function isBanned(userId: string): Promise<boolean> {
  const [row] = await sql<{ banned: boolean }[]>`
    select banned from public.profiles where id = ${userId}
  `
  return row?.banned ?? false
}

/** Current role and ban flag, read fresh (not from the session). Null if no profile row. */
export async function getAccess(userId: string): Promise<{ role: Role; banned: boolean } | null> {
  const [row] = await sql<{ role: Role; banned: boolean }[]>`
    select role, banned from public.profiles where id = ${userId}
  `
  return row ?? null
}

/** Email and display name for each id that has a profile row. */
export async function getProfiles(
  ids: string[],
): Promise<Map<string, { email: string; display_name: string | null }>> {
  if (ids.length === 0) return new Map()
  const rows = await sql<{ id: string; email: string; display_name: string | null }[]>`
    select id, email, display_name from public.profiles where id in ${sql(ids)}
  `
  return new Map(rows.map((r) => [r.id, r]))
}

/**
 * Set a user's display name. Returns false, changing nothing, if another user already
 * goes by that name: as their display name or their email username, compared
 * case-insensitively, so nobody can pose as someone else (or claim a classmate's ID).
 *
 * The check and the write are one statement, which narrows (but, without a unique index,
 * doesn't fully close) the window for two people claiming the same name at once.
 */
export async function setDisplayName(userId: string, displayName: string): Promise<boolean> {
  const rows = await sql`
    update public.profiles set display_name = ${displayName}
    where id = ${userId}
      and not exists (
        select 1 from public.profiles other
        where other.id <> ${userId}
          and (
            lower(other.display_name) = lower(${displayName})
            or lower(split_part(other.email, '@', 1)) = lower(${displayName})
          )
      )
    returning id
  `
  return rows.length > 0
}

/** Append one placement to the history (for timelapses and moderation). */
export async function recordPixel(userId: string, x: number, y: number, color: number, placedAt = new Date()): Promise<void> {
  await sql`
    insert into public.pixel_events (user_id, x, y, color, placed_at)
    values (${userId}, ${x}, ${y}, ${color}, ${placedAt})
  `
}

/** Record an admin region fill, so pixel lookups know the old placers were overwritten. */
export async function recordRegion(
  adminId: string, x1: number, y1: number, x2: number, y2: number, color: number, placedAt = new Date(),
): Promise<void> {
  await sql`
    insert into public.region_events (admin_id, x1, y1, x2, y2, color, placed_at)
    values (${adminId}, ${Math.min(x1, x2)}, ${Math.min(y1, y2)}, ${Math.max(x1, x2)}, ${Math.max(y1, y2)}, ${color}, ${placedAt})
  `
}

/** Record a canvas resize for historical reconstruction. */
export async function recordCanvasResize(width: number, height: number, resizedAt = new Date()): Promise<void> {
  await sql`
    insert into public.canvas_resize_events (width, height, created_at)
    values (${width}, ${height}, ${resizedAt})
  `
}

export interface ReplayEvent {
  type: 'pixel' | 'region' | 'resize'
  at: string
  x?: number
  y?: number
  x1?: number
  y1?: number
  x2?: number
  y2?: number
  color?: number
  width?: number
  height?: number
}

export interface ReplayData {
  width: number
  height: number
  /** Packed 4-bit-per-pixel canvas state at `start`. */
  state: string
  events: ReplayEvent[]
  earliestEventAt: string | null
  incomplete: boolean
}

/** Rebuild the canvas at a timestamp, then return the ordered events in the requested window. */
export async function getCanvasReplay(start: Date, end: Date): Promise<ReplayData> {
  const rows = await sql<{
    type: ReplayEvent['type']
    at: Date
    x: number | null
    y: number | null
    x1: number | null
    y1: number | null
    x2: number | null
    y2: number | null
    color: number | null
    width: number | null
    height: number | null
  }[]>`
    select type, at, x, y, x1, y1, x2, y2, color, width, height
    from (
      select 'pixel'::text as type, placed_at as at, x, y,
        null::integer as x1, null::integer as y1, null::integer as x2, null::integer as y2,
        color, null::integer as width, null::integer as height, 0 as ordering
      from public.pixel_events where placed_at <= ${end}
      union all
      select 'region', placed_at, null, null, x1, y1, x2, y2, color, null, null, 1
      from public.region_events where placed_at <= ${end}
      union all
      select 'resize', created_at, null, null, null, null, null, null, null, width, height, 2
      from public.canvas_resize_events where created_at <= ${end}
    ) history
    order by at, ordering
    limit ${MAX_REPLAY_EVENTS + 1}
  `

  if (rows.length > MAX_REPLAY_EVENTS) throw new ReplayTooLargeError()

  const firstAt = rows[0]?.at ?? null
  let width = 500
  let height = 500
  let state = Buffer.alloc(Math.ceil((width * height) / 2))
  const events: ReplayEvent[] = []
  for (const row of rows) {
    if (row.at >= start) {
      events.push({
        type: row.type,
        at: new Date(row.at).toISOString(),
        ...(row.x !== null && { x: row.x }),
        ...(row.y !== null && { y: row.y }),
        ...(row.x1 !== null && { x1: row.x1 }),
        ...(row.y1 !== null && { y1: row.y1 }),
        ...(row.x2 !== null && { x2: row.x2 }),
        ...(row.y2 !== null && { y2: row.y2 }),
        ...(row.color !== null && { color: row.color }),
        ...(row.width !== null && { width: row.width }),
        ...(row.height !== null && { height: row.height }),
      })
      if (events.length > MAX_REPLAY_WINDOW_EVENTS) throw new ReplayTooLargeError()
      continue
    }

    if (row.type === 'resize') {
      const next = Buffer.alloc(Math.ceil((row.width! * row.height!) / 2))
      for (let y = 0; y < Math.min(height, row.height!); y++) {
        for (let x = 0; x < Math.min(width, row.width!); x++) {
          writeColor(next, y * row.width! + x, readColor(state, y * width + x))
        }
      }
      state = next
      width = row.width!
      height = row.height!
    } else if (row.type === 'pixel') {
      if (row.x! < width && row.y! < height) writeColor(state, row.y! * width + row.x!, row.color!)
    } else {
      paintRegion(state, width, height, row.x1!, row.y1!, row.x2!, row.y2!, row.color!)
    }
  }

  return {
    width,
    height,
    state: state.toString('base64'),
    events,
    earliestEventAt: firstAt ? new Date(firstAt).toISOString() : null,
    incomplete: true,
  }
}

export class ReplayTooLargeError extends Error {}

const MAX_REPLAY_EVENTS = 100_000
const MAX_REPLAY_WINDOW_EVENTS = 20_000

function readColor(buffer: Buffer, index: number): number {
  return index & 1 ? buffer[index >> 1] & 0x0f : buffer[index >> 1] >> 4
}

function writeColor(buffer: Buffer, index: number, color: number) {
  const byteIndex = index >> 1
  buffer[byteIndex] = index & 1
    ? (buffer[byteIndex] & 0xf0) | color
    : (buffer[byteIndex] & 0x0f) | (color << 4)
}

function paintRegion(buffer: Buffer, width: number, height: number, x1: number, y1: number, x2: number, y2: number, color: number) {
  for (let y = Math.max(0, y1); y <= Math.min(height - 1, y2); y++) {
    for (let x = Math.max(0, x1); x <= Math.min(width - 1, x2); x++) {
      writeColor(buffer, y * width + x, color)
    }
  }
}

interface HistoryRow {
  color: number
  placed_at: Date
  user_id: string | null
  email: string | null
  display_name: string | null
}

/** Latest placements and region fills that touched (x, y), newest first. */
export async function getPixelHistory(
  x: number, y: number, limit = PIXEL_HISTORY_LIMIT,
): Promise<PixelHistoryEntry[]> {
  const [pixels, regions] = await Promise.all([
    sql<HistoryRow[]>`
      select e.color, e.placed_at, e.user_id, p.email, p.display_name
      from public.pixel_events e
      left join public.profiles p on p.id = e.user_id
      where e.x = ${x} and e.y = ${y}
      order by e.placed_at desc
      limit ${limit}
    `,
    sql<HistoryRow[]>`
      select r.color, r.placed_at, r.admin_id as user_id, p.email, p.display_name
      from public.region_events r
      left join public.profiles p on p.id = r.admin_id
      where ${x} between r.x1 and r.x2 and ${y} between r.y1 and r.y2
      order by r.placed_at desc
      limit ${limit}
    `,
  ])

  const toEntry = (kind: PixelHistoryEntry['kind']) => (r: HistoryRow): PixelHistoryEntry => ({
    kind,
    color: r.color,
    placedAt: new Date(r.placed_at).toISOString(),
    userId: r.user_id,
    email: r.email,
    displayName: r.display_name,
  })

  return [...pixels.map(toEntry('pixel')), ...regions.map(toEntry('region'))]
    .sort((a, b) => b.placedAt.localeCompare(a.placedAt))
    .slice(0, limit)
}

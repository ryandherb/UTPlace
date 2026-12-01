import postgres from 'postgres'
import { PIXEL_HISTORY_LIMIT, type PixelHistoryEntry, type Role } from '@utplace/shared'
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

/** Create the user's profile on first sign-in (or refresh the email) and return it. */
export async function upsertProfile(id: string, email: string): Promise<Profile> {
  const [profile] = await sql<Profile[]>`
    insert into public.profiles (id, email)
    values (${id}, ${email})
    on conflict (id) do update set email = excluded.email
    returning id, email, display_name, banned, role
  `
  return profile!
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
 * Set (or clear, with null) a user's display name. Returns false, changing nothing, if
 * another user already goes by that name: as their display name or their email username,
 * compared case-insensitively, so nobody can pose as someone else.
 *
 * The check and the write are one statement, which narrows (but, without a unique index,
 * doesn't fully close) the window for two people claiming the same name at once.
 */
export async function setDisplayName(userId: string, displayName: string | null): Promise<boolean> {
  const rows = await sql`
    update public.profiles set display_name = ${displayName}
    where id = ${userId}
      and (
        ${displayName}::text is null
        or not exists (
          select 1 from public.profiles other
          where other.id <> ${userId}
            and (
              lower(other.display_name) = lower(${displayName})
              or lower(split_part(other.email, '@', 1)) = lower(${displayName})
            )
        )
      )
    returning id
  `
  return rows.length > 0
}

/** Append one placement to the history (for timelapses and moderation). */
export async function recordPixel(userId: string, x: number, y: number, color: number): Promise<void> {
  await sql`
    insert into public.pixel_events (user_id, x, y, color)
    values (${userId}, ${x}, ${y}, ${color})
  `
}

/** Record an admin region fill, so pixel lookups know the old placers were overwritten. */
export async function recordRegion(
  adminId: string, x1: number, y1: number, x2: number, y2: number, color: number,
): Promise<void> {
  await sql`
    insert into public.region_events (admin_id, x1, y1, x2, y2, color)
    values (${adminId}, ${Math.min(x1, x2)}, ${Math.min(y1, y2)}, ${Math.max(x1, x2)}, ${Math.max(y1, y2)}, ${color})
  `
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

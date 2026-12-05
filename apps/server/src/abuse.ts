import { createHash } from 'node:crypto'
import type { FastifyRequest } from 'fastify'
import type { SharedNetwork, SuspiciousResponse, TimingSuspect } from '@utplace/shared'
import { sql } from './db.ts'
import { env } from './env.ts'
import { keys, redis } from './redis.ts'

/**
 * Cheap signals for the Terms' botting and alternate-account rules. Nothing here acts
 * on its own: it only lists leads in the admin panel for a person to review.
 */

/** Write a sighting to Postgres at most this often per (user, IP, browser). */
const SIGHTING_THROTTLE_SECONDS = 60 * 60
/** Sightings older than this are deleted (the Privacy Policy promises it). */
export const SIGHTING_RETENTION_DAYS = 90
const USER_AGENT_MAX_LENGTH = 300

/**
 * Remember that this user was seen from this IP and browser. Cheap enough to call on
 * every request: Redis drops all but one call an hour per combination. Never throws.
 */
export async function recordSighting(userId: string, req: FastifyRequest): Promise<void> {
  const ip = req.ip
  const userAgent = (req.headers['user-agent'] ?? '').slice(0, USER_AGENT_MAX_LENGTH)
  try {
    const digest = createHash('sha256').update(`${ip}\n${userAgent}`).digest('base64url').slice(0, 16)
    const fresh = await redis.set(keys.sighting(userId, digest), '1', 'EX', SIGHTING_THROTTLE_SECONDS, 'NX')
    if (fresh !== 'OK') return
    await sql`
      insert into public.client_sightings (user_id, ip, user_agent)
      values (${userId}, ${ip}, ${userAgent})
      on conflict (user_id, ip, user_agent) do update set last_seen = now()
    `
  } catch (err) {
    req.log.error({ err, userId }, 'failed to record client sighting')
  }
}

/** Delete sightings past the retention window. Returns how many were removed. */
export async function pruneSightings(): Promise<number> {
  const rows = await sql`
    delete from public.client_sightings
    where last_seen < now() - make_interval(days => ${SIGHTING_RETENTION_DAYS})
    returning 1
  `
  return rows.length
}

/** A placement counts as "on the dot" if it lands within this many seconds of the cooldown ending. */
const TIMING_SLACK_SECONDS = 10
/** Flag runs of this many on-the-dot placements in a row (30 × 5 min = 2.5 hours nonstop). */
const MIN_STREAK = 30
/** Flag anyone placing in this many distinct hours of a single day. */
const MIN_HOURS_IN_DAY = 16
/** UT Austin. Used to split placements into days and hours. */
const CAMPUS_TIME_ZONE = 'America/Chicago'
/**
 * An IP shared by more accounts than this is probably campus Wi-Fi or a dorm NAT,
 * where overlap means nothing, so it's left out.
 */
const MAX_ACCOUNTS_PER_SHARED_IP = 8
const MAX_RESULTS = 50

/** Accounts whose placements look scripted, worst first. */
async function timingSuspects(days: number): Promise<TimingSuspect[]> {
  const cooldown = env.COOLDOWN_SECONDS
  const rows = await sql<{
    user_id: string
    email: string | null
    display_name: string | null
    banned: boolean | null
    placements: number
    longest_streak: number
    max_hours_in_day: number
    last_placed_at: Date
  }[]>`
    with recent as (
      select user_id, placed_at,
        extract(epoch from placed_at - lag(placed_at) over (partition by user_id order by placed_at)) as gap
      from public.pixel_events
      where user_id is not null and placed_at > now() - make_interval(days => ${days})
    ),
    tagged as (
      select user_id, placed_at,
        coalesce(gap between ${cooldown} and ${cooldown + TIMING_SLACK_SECONDS}, false) as on_the_dot
      from recent
    ),
    -- Gaps and islands: consecutive on-the-dot placements share the same grp.
    islands as (
      select user_id, on_the_dot,
        row_number() over (partition by user_id order by placed_at)
          - row_number() over (partition by user_id, on_the_dot order by placed_at) as grp
      from tagged
    ),
    streaks as (
      select user_id, max(n)::int as longest_streak
      from (select user_id, grp, count(*) as n from islands where on_the_dot group by user_id, grp) s
      group by user_id
    ),
    hours as (
      select user_id, max(h)::int as max_hours_in_day
      from (
        select user_id,
          date_trunc('day', placed_at at time zone ${CAMPUS_TIME_ZONE}) as day,
          count(distinct date_trunc('hour', placed_at at time zone ${CAMPUS_TIME_ZONE})) as h
        from recent
        group by user_id, day
      ) d
      group by user_id
    ),
    totals as (
      select user_id, count(*)::int as placements, max(placed_at) as last_placed_at
      from recent group by user_id
    )
    select t.user_id, p.email, p.display_name, p.banned, t.placements, t.last_placed_at,
      coalesce(s.longest_streak, 0) as longest_streak, h.max_hours_in_day
    from totals t
    join hours h using (user_id)
    left join streaks s using (user_id)
    left join public.profiles p on p.id = t.user_id
    where coalesce(s.longest_streak, 0) >= ${MIN_STREAK} or h.max_hours_in_day >= ${MIN_HOURS_IN_DAY}
    order by greatest(coalesce(s.longest_streak, 0)::float / ${MIN_STREAK}, h.max_hours_in_day::float / ${MIN_HOURS_IN_DAY}) desc
    limit ${MAX_RESULTS}
  `
  return rows.map((r) => ({
    userId: r.user_id,
    email: r.email,
    displayName: r.display_name,
    banned: r.banned ?? false,
    placements: r.placements,
    longestStreak: r.longest_streak,
    maxHoursInDay: r.max_hours_in_day,
    lastPlacedAt: new Date(r.last_placed_at).toISOString(),
  }))
}

/** IPs that several accounts used, same-browser matches first. */
async function sharedNetworks(days: number): Promise<SharedNetwork[]> {
  const rows = await sql<{
    ip: string
    same_browser: boolean
    last_seen: Date
    accounts: { userId: string; email: string | null; displayName: string | null; banned: boolean | null }[]
  }[]>`
    with recent as (
      select * from public.client_sightings
      where last_seen > now() - make_interval(days => ${days})
    ),
    by_ip as (
      select ip, max(last_seen) as last_seen
      from recent
      group by ip
      having count(distinct user_id) between 2 and ${MAX_ACCOUNTS_PER_SHARED_IP}
    ),
    same_browser as (
      select distinct ip from recent
      group by ip, user_agent
      having count(distinct user_id) >= 2
    )
    select host(b.ip) as ip, b.last_seen,
      (sb.ip is not null) as same_browser,
      jsonb_agg(distinct jsonb_build_object(
        'userId', r.user_id, 'email', p.email, 'displayName', p.display_name, 'banned', p.banned
      )) as accounts
    from by_ip b
    join recent r on r.ip = b.ip
    left join public.profiles p on p.id = r.user_id
    left join same_browser sb on sb.ip = b.ip
    group by b.ip, b.last_seen, sb.ip
    order by same_browser desc, count(distinct r.user_id) desc, b.last_seen desc
    limit ${MAX_RESULTS}
  `
  return rows.map((r) => ({
    ip: r.ip,
    sameBrowser: r.same_browser,
    lastSeen: new Date(r.last_seen).toISOString(),
    accounts: r.accounts.map((a) => ({ ...a, banned: a.banned ?? false })),
  }))
}

export async function getSuspicious(days: number): Promise<SuspiciousResponse> {
  const [timing, networks] = await Promise.all([timingSuspects(days), sharedNetworks(days)])
  return { days, timing, sharedNetworks: networks }
}

/**
 * File a report against a user for a moderator to review. `isAutomatic` marks reports the
 * server raised on its own (such as the chat profanity filter) rather than ones a person sent.
 * `messageText` is the chat message it's about, copied in because Redis forgets it after an hour.
 */
export async function reportUser(
  userId: string,
  isAutomatic: boolean,
  message: string,
  { messageText = null, reporterId = null }: { messageText?: string | null; reporterId?: string | null } = {},
): Promise<void> {
  await sql`
    insert into public.reports (user_id, automatic, description, message_text, reporter_id)
    values (${userId}, ${isAutomatic}, ${message}, ${messageText}, ${reporterId})
  `
}

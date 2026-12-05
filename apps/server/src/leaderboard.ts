import {
  LEADERBOARD_SIZE,
  LEADERBOARD_TZ,
  publicName,
  type LeaderboardEntry,
  type LeaderboardResponse,
  type LeaderboardWindow,
} from '@utplace/shared'
import { getPublicProfiles } from './db.ts'
import { keys, redis } from './redis.ts'

/**
 * Leaderboard of pixels placed, kept as Redis sorted sets (member = user id, score = count).
 *
 * Only POST /api/pixel counts (recordPlacement), so admin fills and pixel reverts, which
 * write pixel_events under the admin's id, never inflate anyone's score. A wipe deletes
 * every `lb:*` key.
 */

/** Day keys outlive their day a little, so "today" just after midnight isn't racing a TTL. */
const DAY_TTL_SECONDS = 2 * 24 * 60 * 60
const WEEK_TTL_SECONDS = 9 * 24 * 60 * 60

/** Read more than we show, so hiding banned users still leaves a full list. */
const FETCH_SIZE = 100
const CACHE_MS = 10_000

const campusDate = new Intl.DateTimeFormat('en-CA', {
  timeZone: LEADERBOARD_TZ,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
})

/** The campus-time day key and the key of the week (starting Monday) containing it. */
export function windowKeys(now = new Date()): { day: string; week: string } {
  const today = campusDate.format(now) // YYYY-MM-DD
  const [y, m, d] = today.split('-').map(Number)
  const date = new Date(Date.UTC(y!, m! - 1, d!))
  // getUTCDay: Sunday = 0. Step back to Monday.
  date.setUTCDate(date.getUTCDate() - ((date.getUTCDay() + 6) % 7))
  const monday = date.toISOString().slice(0, 10)
  return { day: keys.leaderboardDay(today), week: keys.leaderboardWeek(monday) }
}

function keyFor(window: LeaderboardWindow, now = new Date()): string {
  if (window === 'all') return keys.leaderboardAll
  return windowKeys(now)[window]
}

/** Count one placement in every window. */
export async function recordPlacement(userId: string, now = new Date()): Promise<void> {
  const { day, week } = windowKeys(now)
  await redis
    .multi()
    .zincrby(keys.leaderboardAll, 1, userId)
    .zincrby(day, 1, userId)
    .expire(day, DAY_TTL_SECONDS)
    .zincrby(week, 1, userId)
    .expire(week, WEEK_TTL_SECONDS)
    .exec()
}

/** Top entries for a window, banned users left out. Ties share a rank. */
async function loadEntries(window: LeaderboardWindow): Promise<LeaderboardEntry[]> {
  const flat = await redis.zrevrange(keyFor(window), 0, FETCH_SIZE - 1, 'WITHSCORES')
  const rows: { id: string; count: number }[] = []
  for (let i = 0; i < flat.length; i += 2) rows.push({ id: flat[i]!, count: Number(flat[i + 1]) })

  const profiles = await getPublicProfiles(rows.map((r) => r.id))
  const entries: LeaderboardEntry[] = []
  for (const row of rows) {
    const profile = profiles.get(row.id)
    if (profile?.banned) continue
    const prev = entries.at(-1)
    const rank = prev && prev.count === row.count ? prev.rank : entries.length + 1
    entries.push({ rank, name: publicName(profile?.display_name ?? null), count: row.count })
    if (entries.length === LEADERBOARD_SIZE) break
  }
  return entries
}

/**
 * The public part is the same for everyone, so it's cached briefly per window: many open
 * popovers polling at once cost one Redis read and one Postgres query per window.
 */
const cache = new Map<LeaderboardWindow, { at: number; body: Promise<LeaderboardEntry[]> }>()

function cachedEntries(window: LeaderboardWindow): Promise<LeaderboardEntry[]> {
  const hit = cache.get(window)
  if (hit && Date.now() - hit.at <= CACHE_MS) return hit.body
  const body = loadEntries(window)
  cache.set(window, { at: Date.now(), body })
  // Don't keep serving a failure for the whole window.
  body.catch(() => { if (cache.get(window)?.body === body) cache.delete(window) })
  return body
}

/**
 * The caller's own standing, read live. Rank is 1 + the number of people with a higher
 * count, so it agrees with the shared ranks above. Known gap: banned users ahead of you
 * still count here (they're only filtered from the public list), so your rank can read a
 * little lower than your position in the list.
 */
async function getMyStanding(window: LeaderboardWindow, userId: string): Promise<LeaderboardResponse['me']> {
  const key = keyFor(window)
  const score = await redis.zscore(key, userId)
  if (score === null) return null
  const higher = await redis.zcount(key, `(${score}`, '+inf')
  return { rank: higher + 1, count: Number(score) }
}

export async function getLeaderboard(window: LeaderboardWindow, userId: string | null): Promise<LeaderboardResponse> {
  const [entries, me] = await Promise.all([
    cachedEntries(window),
    userId ? getMyStanding(window, userId) : null,
  ])
  return { window, entries, me }
}

/**
 * Delete every leaderboard key (all windows, including past days and weeks). Returns how
 * many keys were removed. Other server instances drop their cached copy within CACHE_MS.
 */
export async function wipeLeaderboard(): Promise<number> {
  let deleted = 0
  let cursor = '0'
  do {
    const [next, found] = await redis.scan(cursor, 'MATCH', keys.leaderboardPattern, 'COUNT', 500)
    cursor = next
    if (found.length > 0) deleted += await redis.del(...found)
  } while (cursor !== '0')
  cache.clear()
  return deleted
}

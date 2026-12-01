import { randomUUID } from 'node:crypto'
import { keys, redis } from './redis.ts'

/**
 * Who's connected, across every server instance.
 *
 * Each open WebSocket is one member of the `presence` sorted set:
 *   member = "<instanceId>|<connectionId>|<userId, or empty if logged out>"
 *   score  = last heartbeat (unix ms)
 * Every instance re-scores its own connections every HEARTBEAT_MS. A member that hasn't
 * been refreshed for STALE_MS belongs to an instance that died without cleaning up, so
 * readers ignore it and the heartbeat sweeps it away.
 */

const HEARTBEAT_MS = 30_000
const STALE_MS = 75_000

/** Identifies this server process in presence members. */
const INSTANCE_ID = randomUUID()

/** This instance's live members, so the heartbeat can refresh them. */
const local = new Set<string>()

export type Presence = {
  /** Open sockets, logged in or not (one person with 3 tabs = 3). */
  connections: number
  /** Logged-out sockets. These can't be told apart, so each counts as one person. */
  anonymous: number
  /** Logged-in user id -> number of open sockets. */
  users: Map<string, number>
}

/** Register a new connection; returns its member id, to pass to removeConnection. */
export async function addConnection(userId: string | null): Promise<string> {
  const member = `${INSTANCE_ID}|${randomUUID()}|${userId ?? ''}`
  local.add(member)
  await redis.zadd(keys.presence, Date.now(), member)
  return member
}

export async function removeConnection(member: string): Promise<void> {
  local.delete(member)
  await redis.zrem(keys.presence, member)
}

/** Everyone currently connected (stale members excluded). */
export async function getPresence(): Promise<Presence> {
  const members = await redis.zrangebyscore(keys.presence, Date.now() - STALE_MS, '+inf')
  const users = new Map<string, number>()
  let anonymous = 0
  for (const member of members) {
    const userId = member.split('|')[2]
    if (userId) users.set(userId, (users.get(userId) ?? 0) + 1)
    else anonymous++
  }
  return { connections: members.length, anonymous, users }
}

/** The public "N online" number: distinct logged-in people plus logged-out sockets. */
export function onlineCount(p: Presence): number {
  return p.users.size + p.anonymous
}

/**
 * Start refreshing this instance's members. `onSwept` runs when stale members
 * (from a crashed instance) were removed, so the caller can rebroadcast the count.
 * Returns a function that stops the heartbeat and removes this instance's members.
 */
export function startPresenceHeartbeat(onSwept: () => void, onError: (err: unknown) => void): () => Promise<void> {
  const timer = setInterval(async () => {
    try {
      const now = Date.now()
      const pipeline = redis.pipeline()
      for (const member of local) pipeline.zadd(keys.presence, now, member)
      pipeline.zremrangebyscore(keys.presence, '-inf', now - STALE_MS)
      const results = await pipeline.exec()
      const swept = Number(results?.at(-1)?.[1] ?? 0)
      if (swept > 0) onSwept()
    } catch (err) {
      onError(err)
    }
  }, HEARTBEAT_MS)
  timer.unref()

  return async () => {
    clearInterval(timer)
    if (local.size > 0) await redis.zrem(keys.presence, ...local)
    local.clear()
  }
}

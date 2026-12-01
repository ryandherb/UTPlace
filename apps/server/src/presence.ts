import { randomUUID } from 'node:crypto'
import { keys, redis } from './redis.ts'

/**
 * Who's connected, across every server instance.
 *
 * Each open WebSocket is one member of a sorted set (one set per thing being tracked:
 * the whole site, the chat channel, ...):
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

export type Presence = {
  /** Open sockets, logged in or not (one person with 3 tabs = 3). */
  connections: number
  /** Logged-out sockets. These can't be told apart, so each counts as one person. */
  anonymous: number
  /** Logged-in user id -> number of open sockets. */
  users: Map<string, number>
}

export type PresenceSet = {
  /** Register a connection; returns its member id, to pass to remove. */
  add(userId: string | null): Promise<string>
  remove(member: string): Promise<void>
  /** Everyone currently in the set (stale members excluded). */
  get(): Promise<Presence>
  /**
   * Start refreshing this instance's members. `onSwept` runs when stale members
   * (from a crashed instance) were removed, so the caller can rebroadcast.
   * Returns a function that stops the heartbeat and removes this instance's members.
   */
  startHeartbeat(onSwept: () => void, onError: (err: unknown) => void): () => Promise<void>
}

/** The user id stored in a member string, or null for a logged-out connection. */
export function memberUserId(member: string): string | null {
  return member.split('|')[2] || null
}

export function createPresenceSet(key: string): PresenceSet {
  /** This instance's live members, so the heartbeat can refresh them. */
  const local = new Set<string>()

  return {
    async add(userId) {
      const member = `${INSTANCE_ID}|${randomUUID()}|${userId ?? ''}`
      local.add(member)
      await redis.zadd(key, Date.now(), member)
      return member
    },

    async remove(member) {
      local.delete(member)
      await redis.zrem(key, member)
    },

    async get() {
      const members = await redis.zrangebyscore(key, Date.now() - STALE_MS, '+inf')
      const users = new Map<string, number>()
      let anonymous = 0
      for (const member of members) {
        const userId = memberUserId(member)
        if (userId) users.set(userId, (users.get(userId) ?? 0) + 1)
        else anonymous++
      }
      return { connections: members.length, anonymous, users }
    },

    startHeartbeat(onSwept, onError) {
      const timer = setInterval(async () => {
        try {
          const now = Date.now()
          const pipeline = redis.pipeline()
          for (const member of local) pipeline.zadd(key, now, member)
          pipeline.zremrangebyscore(key, '-inf', now - STALE_MS)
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
        if (local.size > 0) await redis.zrem(key, ...local)
        local.clear()
      }
    },
  }
}

/** Every open WebSocket on the site. */
const site = createPresenceSet(keys.presence)

export const addConnection = site.add
export const removeConnection = site.remove
export const getPresence = site.get
export const startPresenceHeartbeat = site.startHeartbeat

/** The public "N online" number: distinct logged-in people plus logged-out sockets. */
export function onlineCount(p: Presence): number {
  return p.users.size + p.anonymous
}

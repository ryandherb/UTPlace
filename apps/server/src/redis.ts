import { Redis } from 'ioredis'
import { env } from './env.ts'

/**
 * Main client for normal commands (GET, SET, BITFIELD, PUBLISH, ...).
 *
 * While Redis is unreachable, commands fail after a couple of retries / 5 s instead of
 * queueing forever, so requests (and /health) return an error rather than hang.
 */
export const redis = new Redis(env.REDIS_URL, {
  connectTimeout: 5_000,
  commandTimeout: 5_000,
  maxRetriesPerRequest: 2,
})

/**
 * A connection in SUBSCRIBE mode can't run other commands,
 * so pub/sub gets its own dedicated client. (No command timeout: it only subscribes.)
 */
export const subscriber = new Redis(env.REDIS_URL, { connectTimeout: 5_000 })

/** Redis key names, kept in one place so they're easy to find. */
export const keys = {
  canvas: 'canvas',
  /** Hash { width, height }: the current canvas size. Missing = the shared defaults. */
  canvasSize: 'canvas:size',
  /** Lock held (with a TTL) while a resize remaps the canvas; writes wait for it to clear. */
  canvasResizing: 'canvas:resizing',
  cooldown: (userId: string) => `cooldown:${userId}`,
  session: (sessionId: string) => `session:${sessionId}`,
  /** Sorted set of a user's session ids, scored by creation time (caps sessions per user). */
  userSessions: (userId: string) => `user-sessions:${userId}`,
  /** Pub/sub channel that carries pixel updates between server instances. */
  pixelChannel: 'pixels',
  /** Sorted set of open WebSocket connections, scored by last heartbeat (see presence.ts). */
  presence: 'presence',
  /** The current admin announcement (JSON ServerMessage), set with a TTL. */
  announcement: 'announcement',
  /** Pub/sub channel carrying user ids whose sockets every instance should close (bans). */
  kickChannel: 'kick',
  /** Pub/sub channel for chat; only sockets that joined chat receive it. */
  chatChannel: 'chat',
  /** Sorted set of sockets in the chat channel (same format as presence). */
  chatMembers: 'chat:members',
  /** Present (with a TTL) while a user is muted in chat. */
  chatMute: (userId: string) => `chat:mute:${userId}`,
  /** Counter of messages sent in the current rate-limit window. */
  chatRate: (userId: string) => `chat:rate:${userId}`,
  /** Present while a user may not repeat this (normalized, hashed) message. */
  chatDuplicate: (userId: string, digest: string) => `chat:dup:${userId}:${digest}`,
  /** Counter of spam strikes in the current strike window. */
  chatStrikes: (userId: string) => `chat:strikes:${userId}`,
  /** Who wrote a chat message, kept briefly so mods can mute by message. */
  chatMsgAuthor: (messageId: string) => `chat:msg:${messageId}`,
  /** What a chat message said (uncensored), kept as long as its author so a report can quote it. */
  chatMsgText: (messageId: string) => `chat:msg-text:${messageId}`,
  /** Present once a user has reported a message, so the same report isn't filed twice. */
  chatReported: (reporterId: string, messageId: string) => `chat:reported:${reporterId}:${messageId}`,
  /** Present (with a TTL) after a (user, IP, browser) sighting is written; throttles the writes. */
  sighting: (userId: string, digest: string) => `sighting:${userId}:${digest}`,
  /** Held briefly by whichever instance is writing the periodic canvas snapshot. */
  snapshotLock: 'canvas:snapshot-lock',
  /**
   * Leaderboard sorted sets (member = user id, score = pixels placed). Every key starts with
   * `lb:` so a wipe can find them all. Day and week are campus-time dates (see leaderboard.ts).
   */
  leaderboardAll: 'lb:all',
  leaderboardDay: (date: string) => `lb:day:${date}`,
  /** `monday` is the date of the Monday that starts the week. */
  leaderboardWeek: (monday: string) => `lb:week:${monday}`,
  leaderboardPattern: 'lb:*',
} as const

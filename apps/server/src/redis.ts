import { Redis } from 'ioredis'
import { env } from './env.ts'

/** Main client for normal commands (GET, SET, BITFIELD, PUBLISH, ...). */
export const redis = new Redis(env.REDIS_URL)

/**
 * A connection in SUBSCRIBE mode can't run other commands,
 * so pub/sub gets its own dedicated client.
 */
export const subscriber = new Redis(env.REDIS_URL)

/** Redis key names, kept in one place so they're easy to find. */
export const keys = {
  canvas: 'canvas',
  /** Hash { width, height }: the current canvas size. Missing = the shared defaults. */
  canvasSize: 'canvas:size',
  /** Lock held (with a TTL) while a resize remaps the canvas; writes wait for it to clear. */
  canvasResizing: 'canvas:resizing',
  cooldown: (userId: string) => `cooldown:${userId}`,
  session: (sessionId: string) => `session:${sessionId}`,
  /** Pub/sub channel that carries pixel updates between server instances. */
  pixelChannel: 'pixels',
  /** Sorted set of open WebSocket connections, scored by last heartbeat (see presence.ts). */
  presence: 'presence',
  /** The current admin announcement (JSON ServerMessage), set with a TTL. */
  announcement: 'announcement',
} as const

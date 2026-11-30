import { env } from './env.ts'
import { keys, redis } from './redis.ts'

export interface CooldownResult {
  ok: boolean
  /** Unix ms when the user may place next. */
  nextPlaceAt: number
}

/**
 * Atomically check-and-start a user's cooldown.
 *
 * TODO:
 *  1. `const set = await redis.set(keys.cooldown(userId), '1', 'EX', env.COOLDOWN_SECONDS, 'NX')`
 *     NX = only set if it doesn't exist. Returns 'OK' if set, null if the key already existed.
 *     Doing this in ONE command avoids a race where two fast clicks both pass a separate check.
 *  2. If set === 'OK' → { ok: true, nextPlaceAt: Date.now() + env.COOLDOWN_SECONDS * 1000 }
 *  3. Else → `const ttl = await redis.pttl(keys.cooldown(userId))` (ms remaining)
 *     → { ok: false, nextPlaceAt: Date.now() + ttl }
 */
export async function tryConsume(userId: string): Promise<CooldownResult> {
  void redis
  void keys.cooldown(userId)
  void env.COOLDOWN_SECONDS
  throw new Error('tryConsume not implemented')
}

/**
 * Read-only: when can this user place next? (used by GET /api/me)
 *
 * TODO: pttl the cooldown key; if <= 0 return 0, else Date.now() + ttl.
 */
export async function getNextPlaceAt(userId: string): Promise<number> {
  void keys.cooldown(userId)
  return 0
}

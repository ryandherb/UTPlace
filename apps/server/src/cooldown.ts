import { env } from './env.ts'
import { keys, redis } from './redis.ts'

export interface CooldownResult {
  ok: boolean
  /** Unix ms when the user may place next. */
  nextPlaceAt: number
}

/**
 * Atomically check-and-start a user's cooldown.
 */
export async function tryConsume(userId: string): Promise<CooldownResult> {
  const set = await redis.set(keys.cooldown(userId), '1', 'EX', env.COOLDOWN_SECONDS, 'NX');

  if (set === 'OK') {
    return { ok: true, nextPlaceAt: Date.now() + env.COOLDOWN_SECONDS * 1000 };
  } else {
    // PTTL is -2 if the key expired between SET and PTTL, or -1 if it somehow has no expiry.
    // Either way don't report a time in the past; clamp to 0 ms remaining.
    const ttl = Math.max(0, await redis.pttl(keys.cooldown(userId)));
    return { ok: false, nextPlaceAt: Date.now() + ttl };
  }
}

/**
 * Read-only: when can this user place next? (used by GET /api/me)
 */
export async function getNextPlaceAt(userId: string): Promise<number> {
  const ttl = await redis.pttl(keys.cooldown(userId));
  if (ttl <= 0) {
    return 0;
  }
  return Date.now() + ttl;
}

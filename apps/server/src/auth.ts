import { randomBytes } from 'node:crypto'
import type { FastifyReply, FastifyRequest, preHandlerAsyncHookHandler } from 'fastify'
import { hasRole, type Role } from '@utplace/shared'
import { env } from './env.ts'
import { keys, redis } from './redis.ts'
import { getAccess } from './db.ts'

declare module 'fastify' {
  interface FastifyRequest {
    /** Set by requireRole(): the signed-in user, with their role read fresh from Postgres. */
    user: User | null
  }
}

export const SESSION_COOKIE = 'utplace_session'
export const SESSION_TTL_SECONDS = 30 * 24 * 60 * 60
/** Logging in on a 6th device/browser logs out the oldest one. */
const MAX_SESSIONS_PER_USER = 5

export interface User {
  /** Supabase auth user id (UUID). */
  id: string
  email: string
  /** Role at sign-in. Fine for showing UI; requireRole() re-checks Postgres before acting. */
  role: Role
}

/** Cryptographically random URL-safe token. (Works as-is.) */
export function randomToken(bytes = 32): string {
  return randomBytes(bytes).toString('base64url')
}

/**
 * Is this an allowed college address? Subdomains count too, so with utexas.edu both
 * you@utexas.edu and you@eid.utexas.edu pass. ALLOWED_EMAIL_DOMAIN=* allows any address (testing only).
 */
export function isAllowedEmail(email: string): boolean {
  if (env.ALLOWED_EMAIL_DOMAIN === '*') return true
  const domain = email.trim().toLowerCase().split('@').pop() ?? ''
  return domain === env.ALLOWED_EMAIL_DOMAIN || domain.endsWith(`.${env.ALLOWED_EMAIL_DOMAIN}`)
}

/**
 * Create a session for a user and return its id (goes in the cookie).
 */
export async function createSession(user: User): Promise<string> {
  const sessionId = randomToken();
  const listKey = keys.userSessions(user.id);
  const now = Date.now();
  const results = await redis
    .multi()
    .set(keys.session(sessionId), JSON.stringify(user), 'EX', SESSION_TTL_SECONDS)
    .zadd(listKey, now, sessionId)
    // Forget entries whose session has expired on its own.
    .zremrangebyscore(listKey, '-inf', now - SESSION_TTL_SECONDS * 1000)
    .expire(listKey, SESSION_TTL_SECONDS)
    .zrange(listKey, 0, -(MAX_SESSIONS_PER_USER + 1))
    .exec();

  // Over the cap: the oldest sessions are logged out, so one token can't mint unlimited sessions.
  const evicted = (results?.[4]?.[1] as string[] | undefined) ?? [];
  if (evicted.length > 0) {
    await redis
      .multi()
      .del(...evicted.map((id) => keys.session(id)))
      .zrem(listKey, ...evicted)
      .exec();
  }
  return sessionId;
}

/** Log a user out everywhere (e.g. when banning them). */
export async function destroyAllSessions(userId: string): Promise<void> {
  const listKey = keys.userSessions(userId);
  const ids = await redis.zrange(listKey, 0, -1);
  const tx = redis.multi().del(listKey);
  if (ids.length > 0) tx.del(...ids.map((id) => keys.session(id)));
  await tx.exec();
}

/**
 * Look up the logged-in user from the request's signed session cookie.
 */
export async function getSessionUser(req: FastifyRequest): Promise<User | null> {
  const raw = req.cookies[SESSION_COOKIE];

  if (!raw) {
    return null;
  }

  const { valid, value } = req.unsignCookie(raw);

  if (!valid) {
    return null;
  }

  const json = await redis.get(keys.session(value));

  if (!json) {
    return null;
  }

  const user = JSON.parse(json) as Partial<User> & { id: string; email: string };
  // Sessions created before roles existed have no role field.
  return { ...user, role: user.role ?? 'user' };
}

/**
 * preHandler for moderation routes: 401 if not signed in, 403 if banned or below `min`.
 * The role is read from Postgres on every call (not trusted from the 30-day session),
 * so a demotion or ban takes effect immediately. On success sets `req.user`.
 *
 *   app.post('/api/admin/clear-region', { preHandler: requireRole('mod') }, handler)
 */
export function requireRole(min: Role): preHandlerAsyncHookHandler {
  return async function (req: FastifyRequest, reply: FastifyReply) {
    const user = await getSessionUser(req);
    if (!user) {
      return reply.code(401).send({ error: 'Not logged in' });
    }

    const access = await getAccess(user.id);
    if (!access || access.banned || !hasRole(access.role, min)) {
      return reply.code(403).send({ error: 'Not allowed' });
    }

    req.user = { ...user, role: access.role };
  }
}

export async function destroySession(sessionId: string): Promise<void> {
  const json = await redis.get(keys.session(sessionId));
  const tx = redis.multi().del(keys.session(sessionId));
  if (json) tx.zrem(keys.userSessions((JSON.parse(json) as User).id), sessionId);
  await tx.exec();
}

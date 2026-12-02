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

/** Is this an allowed college address? ALLOWED_EMAIL_DOMAIN=* allows any address (testing only). */
export function isAllowedEmail(email: string): boolean {
  if (env.ALLOWED_EMAIL_DOMAIN.trim() === '*') return true
  return email.toLowerCase().endsWith(`@${env.ALLOWED_EMAIL_DOMAIN.toLowerCase()}`)
}

/**
 * Create a session for a user and return its id (goes in the cookie).
 */
export async function createSession(user: User): Promise<string> {
  const sessionId = randomToken();
  await redis.set(keys.session(sessionId), JSON.stringify(user), 'EX', SESSION_TTL_SECONDS);
  return sessionId;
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
  await redis.del(keys.session(sessionId)); 
}

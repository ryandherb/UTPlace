import { randomBytes } from 'node:crypto'
import type { FastifyRequest } from 'fastify'
import { env } from './env.ts'
import { keys, redis } from './redis.ts'

export const SESSION_COOKIE = 'utplace_session'
export const MAGIC_LINK_TTL_SECONDS = 15 * 60
export const SESSION_TTL_SECONDS = 30 * 24 * 60 * 60

export interface User {
  /** Stable id; using the lowercased email is fine to start. */
  id: string
  email: string
}

/** Cryptographically random URL-safe token. (Works as-is.) */
export function randomToken(bytes = 32): string {
  return randomBytes(bytes).toString('base64url')
}

/** Is this an allowed college address? (Works as-is.) */
export function isAllowedEmail(email: string): boolean {
  return email.toLowerCase().endsWith(`@${env.ALLOWED_EMAIL_DOMAIN.toLowerCase()}`)
}

/**
 * Create a one-time login token for an email.
 */
export async function createMagicToken(email: string): Promise<string> {
  const token = randomToken();
  await redis.set(keys.magic(token), email.toLowerCase(), 'EX', MAGIC_LINK_TTL_SECONDS);
  return token;
}

/**
 * Exchange a magic token for its email, deleting it so it can't be reused.
 */
export async function consumeMagicToken(token: string): Promise<string | null> {
  const email = await redis.getdel(keys.magic(token));
  return email ?? null;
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

  return JSON.parse(json) as User; 
}

export async function destroySession(sessionId: string): Promise<void> {
  await redis.del(keys.session(sessionId)); 
}

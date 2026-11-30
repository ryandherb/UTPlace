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
 *
 * TODO:
 *  1. const token = randomToken()
 *  2. await redis.set(keys.magic(token), email.toLowerCase(), 'EX', MAGIC_LINK_TTL_SECONDS)
 *  3. return token
 */
export async function createMagicToken(email: string): Promise<string> {
  void email
  void redis
  throw new Error('createMagicToken not implemented')
}

/**
 * Exchange a magic token for its email, deleting it so it can't be reused.
 *
 * TODO:
 *  `const email = await redis.getdel(keys.magic(token))`; GETDEL is atomic, so a link works exactly once.
 *  return email (or null if expired/unknown)
 */
export async function consumeMagicToken(token: string): Promise<string | null> {
  void keys.magic(token)
  throw new Error('consumeMagicToken not implemented')
}

/**
 * Create a session for a user and return its id (goes in the cookie).
 *
 * TODO:
 *  1. const sessionId = randomToken()
 *  2. await redis.set(keys.session(sessionId), JSON.stringify(user), 'EX', SESSION_TTL_SECONDS)
 *  3. return sessionId
 */
export async function createSession(user: User): Promise<string> {
  void user
  throw new Error('createSession not implemented')
}

/**
 * Look up the logged-in user from the request's signed session cookie.
 *
 * TODO:
 *  1. const raw = req.cookies[SESSION_COOKIE]; if missing → null
 *  2. const { valid, value } = req.unsignCookie(raw); if !valid → null
 *  3. const json = await redis.get(keys.session(value)); if null → null
 *  4. return JSON.parse(json) as User
 */
export async function getSessionUser(req: FastifyRequest): Promise<User | null> {
  void req
  return null
}

/** TODO: delete keys.session(sessionId) on logout. */
export async function destroySession(sessionId: string): Promise<void> {
  void keys.session(sessionId)
}

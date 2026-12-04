import type { FastifyRequest } from 'fastify'
import { env } from './env.ts'
import { SESSION_COOKIE } from './auth.ts'

let warnedAboutProxy = false

/** Default rate-limit key: the client IP (real one, given TRUST_PROXY is set correctly). */
export function rateLimitKey(req: FastifyRequest): string {
  // A forwarded header we're told not to trust almost always means TRUST_PROXY is unset
  // behind a proxy, so every visitor shares the proxy's IP and one rate-limit bucket.
  if (!warnedAboutProxy && env.TRUST_PROXY === 0 && req.headers['x-forwarded-for']) {
    warnedAboutProxy = true
    req.log.warn('Got X-Forwarded-For but TRUST_PROXY=0: set TRUST_PROXY to the number of proxies in front of the server')
  }
  return req.ip
}

/**
 * For signed-in actions: one bucket per session, so students sharing a campus IP don't
 * use up each other's limit. Requests without a valid session fall back to the IP.
 */
export function sessionKey(req: FastifyRequest): string {
  const raw = req.cookies[SESSION_COOKIE]
  if (raw) {
    const { valid, value } = req.unsignCookie(raw)
    if (valid && value) return `s:${value}`
  }
  return `ip:${req.ip}`
}

/** Route-level limits, used as `{ config: { rateLimit: limits.x } }`. */
export const limits = {
  /** Each call hits Supabase, Postgres and creates a session. */
  authExchange: { max: 10, timeWindow: '1 minute' },
  displayName: { max: 5, timeWindow: '1 hour', keyGenerator: sessionKey },
  report: { max: 10, timeWindow: '10 minutes', keyGenerator: sessionKey },
  /** Replays run sizeable Postgres queries; nobody needs more than a few a minute. */
  history: { max: 6, timeWindow: '1 minute' },
} as const

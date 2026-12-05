import type { FastifyInstance } from 'fastify'
import { DisplayNameBody, ExchangeBody, isPlusAddressed, MeResponse, PLUS_ADDRESS_ERROR, type DisplayNameResponse } from '@utplace/shared'
import { createSession, destroySession, getSessionUser, isAllowedEmail, SESSION_COOKIE, SESSION_TTL_SECONDS } from '../auth'
import { isProd } from '../env'
import { limits } from '../rateLimit'
import { getNextPlaceAt } from '../cooldown'
import { supabase } from '../supabase'
import { Profanity } from '@2toad/profanity'
import { recordSighting } from '../abuse'
import { assignRandomDisplayName, getAccess, getProfiles, isBanned, setDisplayName, upsertProfile } from '../db'

const profanity = new Profanity({ wholeWord: false })

/**
 * Email/password auth is handled by Supabase in the browser (sign up, confirm email,
 * sign in, reset password). The server only swaps a Supabase access token for its own
 * session cookie, so the rest of the app keeps using Redis sessions:
 *   1. POST /auth/exchange {accessToken} → verifies with Supabase, sets session cookie
 *   2. GET  /api/me                      → who am I + cooldown
 *      PUT  /api/me/display-name         → change the name others see
 *   3. POST /auth/logout                 → clears session
 */
export async function authRoutes(app: FastifyInstance) {
  app.post('/auth/exchange', { config: { rateLimit: limits.authExchange } }, async (req, reply) => {
    const parsed = ExchangeBody.safeParse(req.body)
    if (!parsed.success) return reply.code(400).send({ error: 'Missing access token' })

    const { data, error } = await supabase.auth.getUser(parsed.data.accessToken)
    const user = data.user
    if (error || !user?.email) {
      return reply.code(401).send({ error: 'Invalid or expired login. Please sign in again.' })
    }

    if (!user.email_confirmed_at) {
      return reply.code(403).send({ error: 'Confirm your email first. Check your inbox.' })
    }

    // The Supabase signup hook should already block other domains; check again here so a
    // misconfigured hook can never hand out a UTPlace session.
    if (!isAllowedEmail(user.email)) {
      return reply.code(403).send({ error: 'Use your college email.' })
    }
    if (isPlusAddressed(user.email)) {
      return reply.code(403).send({ error: PLUS_ADDRESS_ERROR })
    }

    const email = user.email.toLowerCase()
    const profile = await upsertProfile(user.id, email)
    if (profile.banned) {
      return reply.code(403).send({ error: 'Your account is banned from UTPlace.' })
    }

    const sessionId = await createSession({ id: user.id, email, role: profile.role })
    void recordSighting(user.id, req)

    reply.setCookie(SESSION_COOKIE, sessionId, {
      path: '/', httpOnly: true, sameSite: 'lax', secure: isProd, signed: true,
      maxAge: SESSION_TTL_SECONDS,
    })

    return { ok: true }
  })

  app.get('/api/me', async (req, _reply) => {
    const session = await getSessionUser(req);
    if (!session) return { user: null, nextPlaceAt: 0 } satisfies MeResponse;
    void recordSighting(session.id, req);

    // The display name and role can change after sign-in, so they're read fresh, not from the session.
    const [nextPlaceAt, profiles, access] = await Promise.all([
      getNextPlaceAt(session.id),
      getProfiles([session.id]),
      getAccess(session.id),
    ]);
    const displayName = profiles.get(session.id)?.display_name ?? null;
    const role = access?.role ?? session.role;

    return { user: { ...session, role, displayName }, nextPlaceAt } satisfies MeResponse;
  })

  app.put('/api/me/display-name', { config: { rateLimit: limits.displayName } }, async (req, reply) => {
    const user = await getSessionUser(req);
    if (!user) return reply.code(401).send({ error: 'Not logged in' });

    const parsed = DisplayNameBody.safeParse(req.body);
    if (!parsed.success) {
      const message = parsed.error.issues[0]?.message ?? 'Invalid name.';
      return reply.code(400).send({ error: message, issues: parsed.error.issues });
    }

    if (await isBanned(user.id)) {
      return reply.code(403).send({ error: 'Your account is banned from UTPlace.' });
    }

    // Empty means "give me a new random name".
    let displayName = parsed.data.displayName;
    if (!displayName) {
      displayName = await assignRandomDisplayName(user.id);
    } else {
      if (profanity.exists(displayName)) {
        return reply.code(400).send({ error: 'Please pick a name without inappropriate language.' });
      }
      if (!(await setDisplayName(user.id, displayName))) {
        return reply.code(409).send({ error: 'Someone already goes by that name.' });
      }
    }

    req.log.info({ userId: user.id, displayName }, 'display name changed');
    return { displayName } satisfies DisplayNameResponse;
  })

  app.post('/auth/logout', async (req, reply) => {
    const raw = req.cookies[SESSION_COOKIE];

    if (raw) {
      const { valid, value } = req.unsignCookie(raw);
      if (valid && value) await destroySession(value);
    }

    reply.clearCookie(SESSION_COOKIE, { path: '/' });
    return { ok: true };
  })
}

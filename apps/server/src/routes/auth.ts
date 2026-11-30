import type { FastifyInstance } from 'fastify'
import { MeResponse, RequestLinkBody } from '@utplace/shared'
import { consumeMagicToken, createMagicToken, createSession, destroySession, getSessionUser, isAllowedEmail, SESSION_COOKIE, SESSION_TTL_SECONDS } from '../auth'
import { env, isProd } from '../env'
import { getNextPlaceAt } from '../cooldown'
import { sendMagicLink } from '../email'

/**
 * Magic-link flow:
 *   1. POST /auth/request-link {email}  → server emails  APP_URL/auth/verify?token=...
 *   2. GET  /auth/verify?token=...       → sets session cookie, redirects to APP_URL
 *   3. GET  /api/me                      → who am I + cooldown
 *   4. POST /auth/logout                 → clears session
 */
export async function authRoutes(app: FastifyInstance) {
  app.post('/auth/request-link', async (req, reply) => {
    const parsed = RequestLinkBody.safeParse(req.body)
    if (!parsed.success) return reply.code(400).send({ error: 'Invalid email' })

    //  Later: rate-limit this route per IP/email so it can't be used to spam inboxes.

    if (!isAllowedEmail(parsed.data.email)) {
      return reply.code(403).send({ error: 'Use your college email.' });
    }

    const token = await createMagicToken(parsed.data.email);
    const link = `${env.APP_URL}/auth/verify?token=${token}`

    await sendMagicLink(parsed.data.email, link, req.log); 

    return { ok: true }
  })

  app.get('/auth/verify', async (req, reply) => {
    const { token } = req.query as { token?: string }
    const email = token && await consumeMagicToken(token);

    if (!email) {
      return reply.code(400).send({ error: 'Link expired or invalid.' });
    }

    const sessionId = await createSession({ id: email, email });

    reply.setCookie(SESSION_COOKIE, sessionId, {
      path: '/', httpOnly: true, sameSite: 'lax', secure: isProd, signed: true,
      maxAge: SESSION_TTL_SECONDS,
    })

    return reply.redirect(env.APP_URL);
  })

  app.get('/api/me', async (req, _reply) => {
    const user = await getSessionUser(req);
    const nextPlaceAt = user ? await getNextPlaceAt(user.id) : 0;

    return { user, nextPlaceAt } satisfies MeResponse;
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

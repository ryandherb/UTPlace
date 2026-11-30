import type { FastifyInstance } from 'fastify'
import { RequestLinkBody } from '@utplace/shared'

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

    // TODO:
    //  1. if (!isAllowedEmail(parsed.data.email)) return reply.code(403).send({ error: 'Use your college email' })
    //  2. const token = await createMagicToken(parsed.data.email)
    //  3. const link = `${env.APP_URL}/auth/verify?token=${token}`
    //     (APP_URL is the Vite dev server; its proxy forwards /auth/* here)
    //  4. await sendMagicLink(parsed.data.email, link, req.log)
    //  5. return { ok: true }  (don't reveal whether the email "exists")
    //  Later: rate-limit this route per IP/email so it can't be used to spam inboxes.
    return reply.code(501).send({ error: 'POST /auth/request-link not implemented' })
  })

  app.get('/auth/verify', async (req, reply) => {
    const { token } = req.query as { token?: string }
    void token

    // TODO:
    //  1. const email = token && await consumeMagicToken(token); if (!email) → reply.code(400).send('Link expired or invalid')
    //  2. const sessionId = await createSession({ id: email, email })
    //  3. reply.setCookie(SESSION_COOKIE, sessionId, {
    //       path: '/', httpOnly: true, sameSite: 'lax', secure: isProd, signed: true,
    //       maxAge: SESSION_TTL_SECONDS,
    //     })
    //  4. return reply.redirect(env.APP_URL)
    return reply.code(501).send({ error: 'GET /auth/verify not implemented' })
  })

  app.get('/api/me', async (_req, reply) => {
    // TODO:
    //  const user = await getSessionUser(req)
    //  const nextPlaceAt = user ? await getNextPlaceAt(user.id) : 0
    //  return { user, nextPlaceAt } satisfies MeResponse
    return reply.code(501).send({ error: 'GET /api/me not implemented' })
  })

  app.post('/auth/logout', async (_req, reply) => {
    // TODO: unsign the cookie → destroySession(id) → reply.clearCookie(SESSION_COOKIE, { path: '/' })
    return reply.code(501).send({ error: 'POST /auth/logout not implemented' })
  })
}

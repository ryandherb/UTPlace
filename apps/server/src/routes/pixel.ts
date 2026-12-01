import type { FastifyInstance } from 'fastify'
import { PlacePixelBody, PlacePixelResponse } from '@utplace/shared'
import { setPixel } from '../canvas'
import { publishPixel } from '../ws'
import { getSessionUser } from '../auth'
import { tryConsume } from '../cooldown'
import { isBanned, recordPixel } from '../db'

/** POST /api/pixel { x, y, color }: place one pixel. */
export async function pixelRoutes(app: FastifyInstance) {
  app.post('/api/pixel', async (req, reply) => {
    // Body validation is already wired: bad input → 400.
    const parsed = PlacePixelBody.safeParse(req.body)
    if (!parsed.success) {
      return reply.code(400).send({ error: 'Invalid body', issues: parsed.error.issues })
    }
    const { x, y, color } = parsed.data

    const user = await getSessionUser(req);

    if (!user) {
      return reply.code(401).send({ error: 'Not logged in' })
    }

    // Sessions last 30 days, so a ban must be checked here too, not only at sign-in.
    if (await isBanned(user.id)) {
      return reply.code(403).send({ error: 'Your account is banned from placing pixels.' })
    }

    const cd = await tryConsume(user.id);

    if (!cd.ok) {
      return reply.code(429).send({ ok: false, nextPlaceAt: cd.nextPlaceAt });
    }

    await setPixel(x, y, color);
    await publishPixel(x, y, color);

    // History is best-effort: the pixel is already live, so don't fail or slow the request.
    recordPixel(user.id, x, y, color).catch((err) => {
      req.log.error({ err, userId: user.id, x, y, color }, 'failed to record pixel event')
    })

    return { ok: true, nextPlaceAt: cd.nextPlaceAt } satisfies PlacePixelResponse;
  })
}

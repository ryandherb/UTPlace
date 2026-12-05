import type { FastifyInstance } from 'fastify'
import { PlacePixelBody, PlacePixelResponse } from '@utplace/shared'
import { setPixel } from '../canvas'
import { publishPixel } from '../ws'
import { getSessionUser } from '../auth'
import { tryConsume } from '../cooldown'
import { isBanned, recordPixel } from '../db'
import { recordSighting } from '../abuse'
import { recordPlacement } from '../leaderboard'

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

    void recordSighting(user.id, req);

    const cd = await tryConsume(user.id);

    if (!cd.ok) {
      return reply.code(429).send({ ok: false, nextPlaceAt: cd.nextPlaceAt });
    }

    // Checked against the live size inside Redis. The cooldown is already spent, which is
    // fine: this only happens if the canvas shrank under the user's cursor.
    if (!(await setPixel(x, y, color))) {
      return reply.code(400).send({ error: 'That pixel is off the canvas.' })
    }
    const placedAt = new Date()
    // The pixel is already written, so a failed broadcast mustn't turn into a 500 (the client
    // would think the placement failed while its cooldown is spent). Others pick it up on their
    // next canvas download.
    try {
      await publishPixel(x, y, color);
    } catch (err) {
      req.log.error({ err, userId: user.id, x, y, color }, 'failed to broadcast pixel')
    }

    // History is best-effort: the pixel is already live, so don't fail or slow the request.
    recordPixel(user.id, x, y, color, placedAt).catch((err) => {
      req.log.error({ err, userId: user.id, x, y, color }, 'failed to record pixel event')
    })
    // Same for the leaderboard: a missed count isn't worth failing a placement over.
    recordPlacement(user.id, placedAt).catch((err) => {
      req.log.error({ err, userId: user.id }, 'failed to count placement for the leaderboard')
    })

    return { ok: true, nextPlaceAt: cd.nextPlaceAt } satisfies PlacePixelResponse;
  })
}

import type { FastifyInstance } from 'fastify'
import { PlacePixelBody } from '@utplace/shared'
import { setPixel } from '../canvas'
import { publishPixel } from '../ws'

/** POST /api/pixel { x, y, color }: place one pixel. */
export async function pixelRoutes(app: FastifyInstance) {
  app.post('/api/pixel', async (req, reply) => {
    // Body validation is already wired: bad input → 400.
    const parsed = PlacePixelBody.safeParse(req.body)
    if (!parsed.success) {
      return reply.code(400).send({ error: 'Invalid body', issues: parsed.error.issues })
    }
    const { x, y, color } = parsed.data
    void x, void y, void color

    // TODO (suggested order; do steps 4–5 first without auth to see pixels move, then add 1–3):
    //  1. const user = await getSessionUser(req)           (../auth.ts)
    //     if (!user) return reply.code(401).send({ error: 'Not logged in' })
    //  2. const cd = await tryConsume(user.id)            (../cooldown.ts)
    //  3. if (!cd.ok) return reply.code(429).send({ ok: false, nextPlaceAt: cd.nextPlaceAt })
    //  6. return { ok: true, nextPlaceAt: cd.nextPlaceAt } satisfies PlacePixelResponse 

    await setPixel(x, y, color); 
    await publishPixel(x, y, color); 

    return {ok: true}
  })
}

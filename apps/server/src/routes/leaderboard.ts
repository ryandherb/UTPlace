import type { FastifyInstance } from 'fastify'
import { LeaderboardQuery } from '@utplace/shared'
import { getSessionUser } from '../auth'
import { getLeaderboard } from '../leaderboard'

/** GET /api/leaderboard?window=day|week|all: public top list, plus your own rank if signed in. */
export async function leaderboardRoutes(app: FastifyInstance) {
  app.get('/api/leaderboard', async (req, reply) => {
    const parsed = LeaderboardQuery.safeParse(req.query)
    if (!parsed.success) {
      return reply.code(400).send({ error: 'Invalid query', issues: parsed.error.issues })
    }
    const user = await getSessionUser(req)
    return getLeaderboard(parsed.data.window, user?.id ?? null)
  })
}

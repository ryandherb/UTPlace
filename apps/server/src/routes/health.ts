import type { FastifyInstance } from 'fastify'
import { redis } from '../redis.ts'
import { sql } from '../db.ts'

/** GET /health: proves the server is up and can reach Redis and Postgres. */
export async function healthRoutes(app: FastifyInstance) {
  app.get('/health', async (req, reply) => {
    const [redisCheck, postgresCheck] = await Promise.allSettled([redis.ping(), sql`select 1`])
    const ok = redisCheck.status === 'fulfilled' && postgresCheck.status === 'fulfilled'
    if (!ok) {
      req.log.error(
        {
          redis: redisCheck.status === 'rejected' ? String(redisCheck.reason) : 'ok',
          postgres: postgresCheck.status === 'rejected' ? String(postgresCheck.reason) : 'ok',
        },
        'health check failed',
      )
    }
    return reply.code(ok ? 200 : 503).send({
      ok,
      redis: redisCheck.status === 'fulfilled' ? 'ok' : 'down',
      postgres: postgresCheck.status === 'fulfilled' ? 'ok' : 'down',
    })
  })
}

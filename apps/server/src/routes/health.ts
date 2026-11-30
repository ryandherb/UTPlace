import type { FastifyInstance } from 'fastify'
import { redis } from '../redis.ts'

/** GET /health: proves the server is up and can reach Redis. */
export async function healthRoutes(app: FastifyInstance) {
  app.get('/health', async () => {
    const pong = await redis.ping()
    return { ok: true, redis: pong }
  })
}

import type { FastifyInstance } from 'fastify'
import { redis } from '../redis.ts'
import { sql } from '../db.ts'

/** GET /health: proves the server is up and can reach Redis and Postgres. */
export async function healthRoutes(app: FastifyInstance) {
  app.get('/health', async () => {
    const pong = await redis.ping()
    await sql`select 1`
    return { ok: true, redis: pong, postgres: 'ok' }
  })
}

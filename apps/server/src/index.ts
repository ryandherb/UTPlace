import Fastify from 'fastify'
import cookie from '@fastify/cookie'
import websocket from '@fastify/websocket'
import rateLimit from '@fastify/rate-limit'
import { env, startupWarnings } from './env.ts'
import { redis, subscriber } from './redis.ts'
import { backfillDisplayNames, sql } from './db.ts'
import { registerWebSocket } from './ws.ts'
import { healthRoutes } from './routes/health.ts'
import { canvasRoutes } from './routes/canvas.ts'
import { pixelRoutes } from './routes/pixel.ts'
import { authRoutes } from './routes/auth.ts'
import { adminRoutes } from './routes/admin.ts'
import { onlineRoutes } from './routes/online.ts'
import { leaderboardRoutes } from './routes/leaderboard.ts'
import { chatRoutes } from './routes/chat.ts'
import { pruneSightings } from './abuse.ts'
import { reportRoutes } from './routes/report.ts'
import { rateLimitKey } from './rateLimit.ts'
import { startCanvasSnapshots } from './snapshots.ts'

const app = Fastify({
  logger: {
    level: 'info',
  },
  // Trust only the nearest TRUST_PROXY hops, so a client can't spoof X-Forwarded-For.
  trustProxy: env.TRUST_PROXY > 0 ? (_address: string, hop: number) => hop < env.TRUST_PROXY : false,
})

for (const warning of startupWarnings) app.log.warn(warning)

// Without these, ioredis prints "Unhandled error event" for every reconnect attempt.
redis.on('error', (err) => app.log.error({ err }, 'redis error'))
subscriber.on('error', (err) => app.log.error({ err }, 'redis subscriber error'))

// 5xx: log the details, tell the client nothing about our internals (Postgres/Redis messages).
// 4xx (bad JSON, too large, rate limited...): the message is meant for the client.
app.setErrorHandler((err: Error & { statusCode?: number }, req, reply) => {
  const status = err.statusCode && err.statusCode >= 400 ? err.statusCode : 500
  if (status >= 500) {
    req.log.error({ err }, 'request failed')
    return reply.code(status).send({ error: 'Something went wrong on our end. Please try again.' })
  }
  return reply.code(status).send({ error: err.message })
})

await app.register(cookie, { secret: env.SESSION_SECRET })
// Per-IP limit on every HTTP route, generous enough for normal use (campus NATs share IPs).
// Routes that are expensive or abusable set a tighter `config.rateLimit` of their own.
await app.register(rateLimit, {
  global: true,
  max: 600,
  timeWindow: '1 minute',
  redis,
  nameSpace: 'ratelimit:',
  keyGenerator: rateLimitKey,
  // If Redis is down the request fails anyway; don't add a second error on top.
  skipOnError: true,
  // Thrown into the error handler above, which sends `message` as { error }.
  errorResponseBuilder: (_req, ctx) =>
    Object.assign(new Error(`Too many requests. Try again in ${ctx.after}.`), { statusCode: ctx.statusCode }),
})
// Clients only send small chat frames; anything bigger closes the socket.
await app.register(websocket, { options: { maxPayload: 4096 } })
app.decorateRequest('user', null)

await registerWebSocket(app)
await app.register(healthRoutes)
await app.register(canvasRoutes)
await app.register(pixelRoutes)
await app.register(authRoutes)
await app.register(onlineRoutes)
await app.register(leaderboardRoutes)
await app.register(adminRoutes)
await app.register(chatRoutes)
await app.register(reportRoutes)

const stopSnapshots = startCanvasSnapshots(app.log)

let shuttingDown = false
const shutdown = async (signal: string) => {
  if (shuttingDown) return
  shuttingDown = true
  app.log.info({ signal }, 'shutting down')
  // Don't let a stuck connection keep the process (and the deploy) hanging.
  setTimeout(() => {
    app.log.error('shutdown took too long; exiting')
    process.exit(1)
  }, 10_000).unref()
  try {
    stopSnapshots()
    await app.close()
    redis.disconnect()
    subscriber.disconnect()
    await sql.end({ timeout: 5 })
    process.exit(0)
  } catch (err) {
    app.log.error({ err }, 'error during shutdown')
    process.exit(1)
  }
}
process.on('SIGINT', () => void shutdown('SIGINT'))
process.on('SIGTERM', () => void shutdown('SIGTERM'))
process.on('unhandledRejection', (err) => app.log.error({ err }, 'unhandled promise rejection'))
process.on('uncaughtException', (err) => {
  app.log.fatal({ err }, 'uncaught exception')
  process.exit(1)
})

// Users from before random names have none; give them one so nobody shows by email.
try {
  const filled = await backfillDisplayNames()
  if (filled > 0) app.log.info({ filled }, 'assigned random display names')
} catch (err) {
  app.log.error({ err }, 'display name backfill failed')
}

// Old IP/browser sightings are deleted after the retention window: at startup, then daily.
const prune = () =>
  pruneSightings()
    .then((removed) => removed > 0 && app.log.info({ removed }, 'pruned old client sightings'))
    .catch((err) => app.log.error({ err }, 'pruning client sightings failed'))
void prune()
setInterval(prune, 24 * 60 * 60 * 1000).unref()

await app.listen({ port: env.PORT, host: '0.0.0.0' })

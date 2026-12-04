import Fastify from 'fastify'
import cookie from '@fastify/cookie'
import websocket from '@fastify/websocket'
import { env } from './env.ts'
import { redis, subscriber } from './redis.ts'
import { backfillDisplayNames, sql } from './db.ts'
import { registerWebSocket } from './ws.ts'
import { healthRoutes } from './routes/health.ts'
import { canvasRoutes } from './routes/canvas.ts'
import { pixelRoutes } from './routes/pixel.ts'
import { authRoutes } from './routes/auth.ts'
import { adminRoutes } from './routes/admin.ts'
import { onlineRoutes } from './routes/online.ts'
import { chatRoutes } from './routes/chat.ts'
import { pruneSightings } from './abuse.ts'
import { reportRoutes } from './routes/report.ts'

const app = Fastify({
  logger: {
    level: 'info',
  },
  // Trust only the nearest TRUST_PROXY hops, so a client can't spoof X-Forwarded-For.
  trustProxy: env.TRUST_PROXY > 0 ? (_address: string, hop: number) => hop < env.TRUST_PROXY : false,
})

await app.register(cookie, { secret: env.SESSION_SECRET })
// Clients only send small chat frames; anything bigger closes the socket.
await app.register(websocket, { options: { maxPayload: 4096 } })
app.decorateRequest('user', null)

await registerWebSocket(app)
await app.register(healthRoutes)
await app.register(canvasRoutes)
await app.register(pixelRoutes)
await app.register(authRoutes)
await app.register(onlineRoutes)
await app.register(adminRoutes)
await app.register(chatRoutes)
await app.register(reportRoutes)

const shutdown = async () => {
  await app.close()
  redis.disconnect()
  subscriber.disconnect()
  await sql.end({ timeout: 5 })
  process.exit(0)
}
process.on('SIGINT', shutdown)
process.on('SIGTERM', shutdown)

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

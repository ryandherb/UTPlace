import type { FastifyInstance } from 'fastify'
import type { WebSocket } from 'ws'
import { ANNOUNCEMENT_TTL_SECONDS, type ServerMessage } from '@utplace/shared'
import { keys, redis, subscriber } from './redis.ts'

/**
 * Real-time fan-out.
 *
 *   POST /api/pixel ─► publishPixel() ─► Redis PUBLISH "pixels"
 *                                             │
 *        every server instance SUBSCRIBEs ◄───┘ ─► sends to each of ITS open sockets
 *
 * Going through Redis (instead of looping over sockets directly) means you can run
 * several server processes later and every client still sees every pixel.
 */

const sockets = new Set<WebSocket>()

function sendToAll(data: string) {
  for (const socket of sockets) {
    if (socket.readyState === socket.OPEN) socket.send(data)
  }
}

/** Call this after a pixel is successfully written. */
export async function publishPixel(x: number, y: number, color: number): Promise<void> {
  const msg: ServerMessage = { type: 'pixel', x, y, color }
  await redis.publish(keys.pixelChannel, JSON.stringify(msg))
}

export async function publishRegion(x1: number, y1: number, x2: number, y2: number, color: number) {
  const msg: ServerMessage = { type: 'region', x1, y1, x2, y2, color }
  await redis.publish(keys.pixelChannel, JSON.stringify(msg))
}

/** Tell every client the canvas changed size, so they re-fetch it. */
export async function publishResize(width: number, height: number): Promise<void> {
  const msg: ServerMessage = { type: 'resize', width, height }
  await redis.publish(keys.pixelChannel, JSON.stringify(msg))
}

/**
 * Show a banner to every live user. It is also kept in Redis until it expires,
 * so people who connect (or reconnect) later get it right after 'hello'.
 */
export async function publishAnnouncement(message: string): Promise<void> {
  const msg: ServerMessage = { type: 'announcement', message, sentAt: Date.now() }
  const data = JSON.stringify(msg)
  await redis.set(keys.announcement, data, 'EX', ANNOUNCEMENT_TTL_SECONDS)
  await redis.publish(keys.pixelChannel, data)
}

/** Take the current announcement down for everyone. */
export async function clearAnnouncement(): Promise<void> {
  const msg: ServerMessage = { type: 'announcement-clear' }
  await redis.del(keys.announcement)
  await redis.publish(keys.pixelChannel, JSON.stringify(msg))
}

export async function registerWebSocket(app: FastifyInstance): Promise<void> {
  await subscriber.subscribe(keys.pixelChannel)
  subscriber.on('message', (channel, message) => {
    if (channel === keys.pixelChannel) sendToAll(message)
  })

  app.get('/ws', { websocket: true }, (socket) => {
    sockets.add(socket)
    const hello: ServerMessage = { type: 'hello', online: sockets.size }
    socket.send(JSON.stringify(hello))

    // Catch this client up on an announcement it missed. (If one is published in the
    // meantime it may arrive twice; the client treats the same sentAt as the same banner.)
    redis
      .get(keys.announcement)
      .then((announcement) => {
        if (announcement && socket.readyState === socket.OPEN) socket.send(announcement)
      })
      .catch((err) => app.log.error(err, 'Failed to read current announcement'))

    socket.on('close', () => sockets.delete(socket))
    // Clients don't send anything yet; pixels go through POST /api/pixel so auth/cooldown
    // stay in normal HTTP handlers. Add socket.on('message', ...) here if that changes.
  })
}

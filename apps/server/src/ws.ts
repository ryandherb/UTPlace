import type { FastifyInstance } from 'fastify'
import type { WebSocket } from 'ws'
import type { ServerMessage } from '@utplace/shared'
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

export async function registerWebSocket(app: FastifyInstance): Promise<void> {
  await subscriber.subscribe(keys.pixelChannel)
  subscriber.on('message', (channel, message) => {
    if (channel === keys.pixelChannel) sendToAll(message)
  })

  app.get('/ws', { websocket: true }, (socket) => {
    sockets.add(socket)
    const hello: ServerMessage = { type: 'hello', online: sockets.size }
    socket.send(JSON.stringify(hello))

    socket.on('close', () => sockets.delete(socket))
    // Clients don't send anything yet; pixels go through POST /api/pixel so auth/cooldown
    // stay in normal HTTP handlers. Add socket.on('message', ...) here if that changes.
  })
}

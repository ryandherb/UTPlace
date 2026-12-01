import type { FastifyInstance } from 'fastify'
import type { WebSocket } from 'ws'
import { ANNOUNCEMENT_TTL_SECONDS, ClientMessage, type ServerMessage } from '@utplace/shared'
import { keys, redis, subscriber } from './redis.ts'
import { getSessionUser } from './auth.ts'
import { addConnection, getPresence, onlineCount, removeConnection, startPresenceHeartbeat } from './presence.ts'
import { deliverChat, joinChat, leaveChat, sendChat, startChatHeartbeat } from './chat.ts'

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

/** Joins and leaves within this window are batched into one 'online' broadcast. */
const ONLINE_BROADCAST_DELAY_MS = 2_000
let onlineBroadcastTimer: ReturnType<typeof setTimeout> | undefined

/**
 * Tell every client (on every instance) the new online count, soon. Debounced so a
 * burst of connects/disconnects costs one presence read and one message.
 */
function scheduleOnlineBroadcast(app: FastifyInstance) {
  if (onlineBroadcastTimer) return
  onlineBroadcastTimer = setTimeout(async () => {
    onlineBroadcastTimer = undefined
    try {
      const msg: ServerMessage = { type: 'online', online: onlineCount(await getPresence()) }
      await redis.publish(keys.pixelChannel, JSON.stringify(msg))
    } catch (err) {
      app.log.error(err, 'Failed to broadcast online count')
    }
  }, ONLINE_BROADCAST_DELAY_MS)
  onlineBroadcastTimer.unref()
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
  await subscriber.subscribe(keys.pixelChannel, keys.chatChannel)
  subscriber.on('message', (channel, message) => {
    if (channel === keys.pixelChannel) sendToAll(message)
    else if (channel === keys.chatChannel) deliverChat(message)
  })

  const stopHeartbeat = startPresenceHeartbeat(
    () => scheduleOnlineBroadcast(app),
    (err) => app.log.error(err, 'Presence heartbeat failed'),
  )
  const stopChatHeartbeat = startChatHeartbeat((err) => app.log.error(err, 'Chat heartbeat failed'))
  app.addHook('onClose', async () => {
    clearTimeout(onlineBroadcastTimer)
    await Promise.all([stopHeartbeat(), stopChatHeartbeat()])
  })

  app.get('/ws', { websocket: true }, (socket, req) => {
    // Added right away so no broadcast is missed while we look up who this is.
    sockets.add(socket)

    // The browser sends the session cookie with the upgrade request. Identity is fixed for
    // the life of the socket; the client reconnects when it logs in or out.
    const user = getSessionUser(req).catch((err) => {
      app.log.error(err, 'Failed to read session for WebSocket')
      return null
    })
    const presence = user.then((u) => addConnection(u?.id ?? null))
    presence
      .then(async () => {
        scheduleOnlineBroadcast(app)
        const hello: ServerMessage = { type: 'hello', online: onlineCount(await getPresence()) }
        if (socket.readyState === socket.OPEN) socket.send(JSON.stringify(hello))
      })
      .catch((err) => app.log.error(err, 'Failed to register WebSocket presence'))

    // Catch this client up on an announcement it missed. (If one is published in the
    // meantime it may arrive twice; the client treats the same sentAt as the same banner.)
    redis
      .get(keys.announcement)
      .then((announcement) => {
        if (announcement && socket.readyState === socket.OPEN) socket.send(announcement)
      })
      .catch((err) => app.log.error(err, 'Failed to read current announcement'))

    socket.on('close', () => {
      sockets.delete(socket)
      leaveChat(socket).catch((err) => app.log.error(err, 'Failed to leave chat on close'))
      presence
        .then((member) => removeConnection(member))
        .then(() => scheduleOnlineBroadcast(app))
        .catch((err) => app.log.error(err, 'Failed to remove WebSocket presence'))
    })
    // Clients only send chat over the socket. Pixels still go through POST /api/pixel so
    // auth/cooldown stay in normal HTTP handlers. Bad frames are ignored.
    socket.on('message', (raw) => {
      let parsed: ReturnType<typeof ClientMessage.safeParse>
      try {
        parsed = ClientMessage.safeParse(JSON.parse(raw.toString()))
      } catch {
        return
      }
      if (!parsed.success) return
      const msg = parsed.data
      user
        .then((u) => {
          if (msg.type === 'chat-join') return joinChat(socket, u)
          if (msg.type === 'chat-leave') return leaveChat(socket)
          return sendChat(socket, msg.text)
        })
        .catch((err) => app.log.error(err, `Failed to handle ${msg.type}`))
    })
  })
}

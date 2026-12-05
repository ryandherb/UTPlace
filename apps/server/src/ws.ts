import type { FastifyInstance } from 'fastify'
import type { WebSocket } from 'ws'
import { ANNOUNCEMENT_TTL_SECONDS, ClientMessage, type ServerMessage } from '@utplace/shared'
import { appOrigin, env, isProd } from './env.ts'
import { safeSend } from './socketSend.ts'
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
  for (const socket of sockets) safeSend(socket, data)
}

/** This instance's sockets for each logged-in user, so a ban can close them. */
const userSockets = new Map<string, Set<WebSocket>>()

/** Close code sent to a banned user's sockets (4000-4999 is for applications). */
const KICKED_CLOSE_CODE = 4001

function trackUserSocket(userId: string, socket: WebSocket) {
  let set = userSockets.get(userId)
  if (!set) userSockets.set(userId, (set = new Set()))
  set.add(socket)
}

function untrackUserSocket(userId: string, socket: WebSocket) {
  const set = userSockets.get(userId)
  if (!set) return
  set.delete(socket)
  if (set.size === 0) userSockets.delete(userId)
}

/** Called for every message on the kick channel: close that user's sockets on this instance. */
function kickLocal(userId: string) {
  const set = userSockets.get(userId)
  if (!set) return
  const kicked: ServerMessage = { type: 'kicked' }
  for (const socket of set) {
    safeSend(socket, JSON.stringify(kicked))
    socket.close(KICKED_CLOSE_CODE, 'Signed out by a moderator')
  }
}

/** Sockets are pinged this often; one that hasn't answered the previous ping is dropped. */
const PING_INTERVAL_MS = 30_000
const alive = new WeakSet<WebSocket>()

/** Frames a client may send: a burst of FRAME_BURST, refilled at FRAME_RATE per second. */
const FRAME_BURST = 20
const FRAME_RATE = 5
/** chat-join allowed per socket in JOIN_WINDOW_MS; more are ignored (stops join/part spam). */
const MAX_JOINS_PER_WINDOW = 6
const JOIN_WINDOW_MS = 60_000

/** Open sockets per client IP on this instance. */
const perIp = new Map<string, number>()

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

/** Broadcast many pixels at once (one round trip to Redis). */
export async function publishPixels(pixels: { x: number; y: number; color: number }[]): Promise<void> {
  if (pixels.length === 0) return
  const pipeline = redis.pipeline()
  for (const { x, y, color } of pixels) {
    const msg: ServerMessage = { type: 'pixel', x, y, color }
    pipeline.publish(keys.pixelChannel, JSON.stringify(msg))
  }
  await pipeline.exec()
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
  await subscriber.subscribe(keys.pixelChannel, keys.chatChannel, keys.kickChannel)
  subscriber.on('message', (channel, message) => {
    if (channel === keys.pixelChannel) sendToAll(message)
    else if (channel === keys.chatChannel) deliverChat(message)
    else if (channel === keys.kickChannel) kickLocal(message)
  })

  const stopHeartbeat = startPresenceHeartbeat(
    () => scheduleOnlineBroadcast(app),
    (err) => app.log.error(err, 'Presence heartbeat failed'),
  )
  const stopChatHeartbeat = startChatHeartbeat((err) => app.log.error(err, 'Chat heartbeat failed'))
  // Browsers answer pings automatically. Half-open connections (laptop lid closed, phone lost
  // signal) never close on their own; without this they linger in presence forever.
  const pinger = setInterval(() => {
    for (const socket of sockets) {
      if (!alive.has(socket)) {
        socket.terminate()
        continue
      }
      alive.delete(socket)
      socket.ping()
    }
  }, PING_INTERVAL_MS)
  pinger.unref()

  app.addHook('onClose', async () => {
    clearInterval(pinger)
    clearTimeout(onlineBroadcastTimer)
    await Promise.all([stopHeartbeat(), stopChatHeartbeat()])
  })

  app.get('/ws', {
    websocket: true,
    // Runs before the upgrade, so a refused client never gets a socket.
    preValidation: async (req, reply) => {
      // Browsers always send Origin. Refusing other sites' pages stops them opening a socket
      // with a visitor's cookie (cross-site WebSocket hijacking). Dev allows any origin.
      if (isProd && req.headers.origin !== appOrigin) {
        return reply.code(403).send({ error: 'Origin not allowed' })
      }
      if ((perIp.get(req.ip) ?? 0) >= env.WS_MAX_PER_IP) {
        return reply.code(429).send({ error: 'Too many connections from your network' })
      }
    },
  }, (socket, req) => {
    // Added right away so no broadcast is missed while we look up who this is.
    sockets.add(socket)
    alive.add(socket)
    socket.on('pong', () => alive.add(socket))

    const ip = req.ip
    perIp.set(ip, (perIp.get(ip) ?? 0) + 1)

    let tokens = FRAME_BURST
    let refilledAt = Date.now()
    let joinWindowStart = Date.now()
    let joinsInWindow = 0

    // The browser sends the session cookie with the upgrade request. Identity is fixed for
    // the life of the socket; the client reconnects when it logs in or out.
    const user = getSessionUser(req).catch((err) => {
      app.log.error(err, 'Failed to read session for WebSocket')
      return null
    })
    void user.then((u) => {
      if (!u) return
      // Closed while the session lookup ran: nothing to kick later.
      if (socket.readyState !== socket.OPEN) return
      trackUserSocket(u.id, socket)
    })
    const presence = user.then((u) => addConnection(u?.id ?? null))
    presence
      .then(async () => {
        scheduleOnlineBroadcast(app)
        const hello: ServerMessage = { type: 'hello', online: onlineCount(await getPresence()) }
        safeSend(socket, JSON.stringify(hello))
      })
      .catch((err) => app.log.error(err, 'Failed to register WebSocket presence'))

    // Catch this client up on an announcement it missed. (If one is published in the
    // meantime it may arrive twice; the client treats the same sentAt as the same banner.)
    redis
      .get(keys.announcement)
      .then((announcement) => {
        if (announcement) safeSend(socket, announcement)
      })
      .catch((err) => app.log.error(err, 'Failed to read current announcement'))

    socket.on('close', () => {
      sockets.delete(socket)
      void user.then((u) => u && untrackUserSocket(u.id, socket))
      const left = (perIp.get(ip) ?? 1) - 1
      if (left > 0) perIp.set(ip, left)
      else perIp.delete(ip)
      leaveChat(socket).catch((err) => app.log.error(err, 'Failed to leave chat on close'))
      presence
        .then((member) => removeConnection(member))
        .then(() => scheduleOnlineBroadcast(app))
        .catch((err) => app.log.error(err, 'Failed to remove WebSocket presence'))
    })
    // Clients only send chat over the socket. Pixels still go through POST /api/pixel so
    // auth/cooldown stay in normal HTTP handlers. Bad frames are ignored.
    socket.on('message', (raw) => {
      // Token bucket: a client flooding frames is disconnected before any parsing or lookups.
      const now = Date.now()
      tokens = Math.min(FRAME_BURST, tokens + ((now - refilledAt) / 1000) * FRAME_RATE)
      refilledAt = now
      if (tokens < 1) {
        socket.close(1008, 'Too many messages')
        return
      }
      tokens -= 1

      let parsed: ReturnType<typeof ClientMessage.safeParse>
      try {
        parsed = ClientMessage.safeParse(JSON.parse(raw.toString()))
      } catch {
        return
      }
      if (!parsed.success) return
      const msg = parsed.data
      // Leaving is always honoured; only joins are capped, which is enough to stop join/part spam.
      if (msg.type === 'chat-join') {
        if (now - joinWindowStart > JOIN_WINDOW_MS) {
          joinWindowStart = now
          joinsInWindow = 0
        }
        if (++joinsInWindow > MAX_JOINS_PER_WINDOW) return
      }
      user
        .then((u) => {
          if (msg.type === 'chat-join') return joinChat(socket, u)
          if (msg.type === 'chat-leave') return leaveChat(socket)
          return sendChat(app.log, socket, msg.text)
        })
        .catch((err) => app.log.error(err, `Failed to handle ${msg.type}`))
    })
  })
}

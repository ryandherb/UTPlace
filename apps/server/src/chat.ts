import { randomUUID } from 'node:crypto'
import type { WebSocket } from 'ws'
import { Profanity } from '@2toad/profanity'
import {
  CHAT_RATE_LIMIT_COUNT,
  CHAT_RATE_LIMIT_WINDOW_SECONDS,
  hasRole,
  publicName,
  type ChatBadge,
  type Role,
  type ServerMessage,
} from '@utplace/shared'
import type { User } from './auth.ts'
import { getAccess, getProfiles } from './db.ts'
import { env } from './env.ts'
import { createPresenceSet } from './presence.ts'
import { keys, redis } from './redis.ts'

/**
 * One global, IRC-style chat channel.
 *
 * Nothing is stored: a message is PUBLISHed on `keys.chatChannel` and every instance hands
 * it to its sockets that have joined. Open the panel (join) and you see what is said from
 * then on; close it (leave) and you stop receiving. Logged-out sockets may join to read.
 *
 * The only thing kept is who wrote each message, for an hour, so a mod can mute
 * "the author of this message" without user ids ever reaching clients.
 */

const MESSAGE_AUTHOR_TTL_SECONDS = 60 * 60

/** Whole words only: substring matching would mask parts of ordinary words mid-sentence. */
const profanity = new Profanity({ wholeWord: true })

const members = createPresenceSet(keys.chatMembers)

type Joined = {
  member: string
  user: User | null
  /** Public name when they joined. A rename shows up the next time they join. */
  name: string | null
}

/** This instance's sockets that are in the channel. */
const joined = new Map<WebSocket, Joined>()

/**
 * Join, leave and send for one socket run one at a time, in order, so a quick
 * join-then-leave (or a close mid-join) can't leave a stale member behind.
 */
const queues = new WeakMap<WebSocket, Promise<void>>()
function serialize(socket: WebSocket, task: () => Promise<void>): Promise<void> {
  const next = (queues.get(socket) ?? Promise.resolve()).then(task)
  const settled = next.catch(() => {})
  queues.set(socket, settled)
  return next
}

function sendTo(socket: WebSocket, msg: ServerMessage) {
  if (socket.readyState === socket.OPEN) socket.send(JSON.stringify(msg))
}

async function publish(msg: ServerMessage) {
  await redis.publish(keys.chatChannel, JSON.stringify(msg))
}

/** The owner badge outranks any role; ordinary users get none. */
function badgeFor(userId: string, role: Role): ChatBadge | undefined {
  if (env.OWNER_USER_ID && userId === env.OWNER_USER_ID) return 'owner'
  if (role === 'admin' || role === 'mod') return role
  return undefined
}

async function nameOf(userId: string): Promise<string> {
  const p = (await getProfiles([userId])).get(userId)
  return publicName(p?.display_name ?? null)
}

/** Everyone in the channel right now, across all instances. */
async function memberList(): Promise<{ members: string[]; lurkers: number }> {
  const presence = await members.get()
  const profiles = await getProfiles([...presence.users.keys()])
  const names = [...presence.users.keys()]
    .map((id) => {
      const p = profiles.get(id)
      return publicName(p?.display_name ?? null)
    })
    .sort((a, b) => a.localeCompare(b))
  return { members: names, lurkers: presence.anonymous }
}

/** Called by ws.ts for every message on the chat pub/sub channel. */
export function deliverChat(data: string) {
  for (const socket of joined.keys()) {
    if (socket.readyState === socket.OPEN) socket.send(data)
  }
}

export function joinChat(socket: WebSocket, user: User | null): Promise<void> {
  return serialize(socket, async () => {
    // A socket that closed before its join ran must not leave a member behind. (If it
    // closes after this point, the close handler's leaveChat is queued behind us.)
    if (joined.has(socket) || socket.readyState !== socket.OPEN) return
    const name = user ? await nameOf(user.id) : null
    const member = await members.add(user?.id ?? null)
    // In the map before anything is published, so nothing said from here on is missed.
    joined.set(socket, { member, user, name })

    sendTo(socket, { type: 'chat-joined', ...(await memberList()) })

    // Announce only the user's first tab in the channel.
    if (user && name && (await members.get()).users.get(user.id) === 1) {
      await publish({ type: 'chat-join', name })
    }
  })
}

export function leaveChat(socket: WebSocket): Promise<void> {
  return serialize(socket, async () => {
    const entry = joined.get(socket)
    if (!entry) return
    joined.delete(socket)
    await members.remove(entry.member)

    // Announce only when the user's last tab leaves.
    const { user, name } = entry
    if (user && name && !(await members.get()).users.has(user.id)) {
      await publish({ type: 'chat-part', name })
    }
  })
}

export function sendChat(socket: WebSocket, text: string): Promise<void> {
  return serialize(socket, async () => {
    const entry = joined.get(socket)
    if (!entry) return sendTo(socket, { type: 'chat-error', reason: 'invalid' })
    const { user, name } = entry
    if (!user || !name) return sendTo(socket, { type: 'chat-error', reason: 'not-logged-in' })

    // Sessions last 30 days, so bans (and the role behind the badge) are read on every send.
    const access = await getAccess(user.id)
    if (access?.banned) return sendTo(socket, { type: 'chat-error', reason: 'banned' })

    const muteMs = await redis.pttl(keys.chatMute(user.id))
    if (muteMs > 0) {
      return sendTo(socket, { type: 'chat-error', reason: 'muted', until: Date.now() + muteMs })
    }

    // Fixed window: the first message starts it, the counter resets when it expires.
    const rateKey = keys.chatRate(user.id)
    const results = await redis
      .multi()
      .incr(rateKey)
      .expire(rateKey, CHAT_RATE_LIMIT_WINDOW_SECONDS, 'NX')
      .pttl(rateKey)
      .exec()
    const count = Number(results?.[0]?.[1] ?? 0)
    const windowMs = Number(results?.[2]?.[1] ?? 0)
    if (count > CHAT_RATE_LIMIT_COUNT) {
      return sendTo(socket, { type: 'chat-error', reason: 'rate-limited', until: Date.now() + windowMs })
    }

    const id = randomUUID()
    await redis.set(keys.chatMsgAuthor(id), user.id, 'EX', MESSAGE_AUTHOR_TTL_SECONDS)
    const badge = badgeFor(user.id, access?.role ?? 'user')
    await publish({ type: 'chat-message', id, name, badge, text: profanity.censor(text), sentAt: Date.now() })
  })
}

/** Remove a message for everyone in the channel. */
export async function publishChatDelete(id: string): Promise<void> {
  await publish({ type: 'chat-delete', id })
}

export type MuteResult = 'ok' | 'unknown-message' | 'not-allowed'

/**
 * Mute the author of a message. `byRole` is the moderator's role: mods can only mute
 * people below them, and nobody can mute an admin (admins can't mute each other).
 */
export async function muteAuthor(messageId: string, minutes: number, byRole: Role): Promise<MuteResult> {
  const authorId = await redis.get(keys.chatMsgAuthor(messageId))
  if (!authorId) return 'unknown-message'
  const author = await getAccess(authorId)
  if (author && (author.role === 'admin' || hasRole(author.role, byRole))) return 'not-allowed'
  await redis.set(keys.chatMute(authorId), '1', 'EX', minutes * 60)
  return 'ok'
}

/**
 * Keep this instance's chat members fresh. If a crashed instance's members were swept,
 * everyone gets the corrected list. Returns the stop function.
 */
export function startChatHeartbeat(onError: (err: unknown) => void): () => Promise<void> {
  return members.startHeartbeat(() => {
    memberList()
      .then((list) => publish({ type: 'chat-members', ...list }))
      .catch(onError)
  }, onError)
}

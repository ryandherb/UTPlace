import { createHash, randomUUID } from 'node:crypto'
import type { WebSocket } from 'ws'
import type { FastifyBaseLogger } from 'fastify'
import { Profanity } from '@2toad/profanity'
import {
  CHAT_DUPLICATE_WINDOW_SECONDS,
  CHAT_RATE_LIMIT_COUNT,
  CHAT_RATE_LIMIT_WINDOW_SECONDS,
  CHAT_SPAM_MUTE_MINUTES,
  CHAT_SPAM_STRIKE_WINDOW_SECONDS,
  CHAT_SPAM_STRIKES,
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
import { reportUser } from './abuse.ts'
import { safeSend } from './socketSend.ts'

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

/**
 * What counts as "the same message" for the duplicate check: case, punctuation, spacing and
 * stretched letters ("hiiii!!" vs "hi") are ignored. Messages with no letters or digits
 * (emoji only) are compared as typed.
 */
function spamDigest(text: string): string {
  const letters = text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '')
    .replace(/(.)\1+/gu, '$1')
  return createHash('sha1').update(letters || text.trim()).digest('base64url')
}

/**
 * Record a spam strike. On the last allowed strike, mute the user (unless staff) and file an
 * automatic report. Returns the mute's end time if this strike muted them.
 */
async function addSpamStrike(
  log: FastifyBaseLogger, userId: string, getRole: () => Promise<Role>, why: string, text: string,
): Promise<number | null> {
  const key = keys.chatStrikes(userId)
  const results = await redis.multi().incr(key).expire(key, CHAT_SPAM_STRIKE_WINDOW_SECONDS, 'NX').exec()
  const strikes = Number(results?.[0]?.[1] ?? 0)
  // The role (a Postgres read) is only looked up once a mute is actually on the table.
  if (strikes < CHAT_SPAM_STRIKES || hasRole(await getRole(), 'mod')) return null

  await redis.multi().set(keys.chatMute(userId), '1', 'EX', CHAT_SPAM_MUTE_MINUTES * 60).del(key).exec()
  reportUser(
    userId,
    true,
    `Auto-muted ${CHAT_SPAM_MUTE_MINUTES} min by the spam filter (${why}).`,
    { messageText: text },
  ).catch((err) => log.error({ err, userId }, 'Failed to auto-report user'))
  return Date.now() + CHAT_SPAM_MUTE_MINUTES * 60_000
}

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
/** Tasks waiting per socket. A client can't queue more than this; extra sends are dropped. */
const pending = new WeakMap<WebSocket, number>()
const MAX_PENDING = 10

function serialize(socket: WebSocket, task: () => Promise<void>): Promise<void> {
  pending.set(socket, (pending.get(socket) ?? 0) + 1)
  const next = (queues.get(socket) ?? Promise.resolve())
    .then(task)
    .finally(() => pending.set(socket, (pending.get(socket) ?? 1) - 1))
  const settled = next.catch(() => { })
  queues.set(socket, settled)
  return next
}

function sendTo(socket: WebSocket, msg: ServerMessage) {
  safeSend(socket, JSON.stringify(msg))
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
  for (const socket of joined.keys()) safeSend(socket, data)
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

export function sendChat(log: FastifyBaseLogger, socket: WebSocket, text: string): Promise<void> {
  if ((pending.get(socket) ?? 0) >= MAX_PENDING) return Promise.resolve()
  return serialize(socket, async () => {
    const entry = joined.get(socket)
    if (!entry) return sendTo(socket, { type: 'chat-error', reason: 'invalid' })
    const { user, name } = entry
    if (!user || !name) return sendTo(socket, { type: 'chat-error', reason: 'not-logged-in' })

    // Rate limit and mute checks come first and only touch Redis, so a flood of messages
    // doesn't turn into a flood of Postgres queries.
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

    const muteMs = await redis.pttl(keys.chatMute(user.id))
    if (muteMs > 0) {
      return sendTo(socket, { type: 'chat-error', reason: 'muted', until: Date.now() + muteMs })
    }

    const roleOf = async () => (await getAccess(user.id))?.role ?? 'user'
    if (count > CHAT_RATE_LIMIT_COUNT) {
      const mutedUntil = await addSpamStrike(log, user.id, roleOf, 'sending too fast', text)
      if (mutedUntil) return sendTo(socket, { type: 'chat-error', reason: 'muted', until: mutedUntil })
      return sendTo(socket, { type: 'chat-error', reason: 'rate-limited', until: Date.now() + windowMs })
    }

    // Sessions last 30 days, so bans (and the role behind the badge) are read on every send.
    const access = await getAccess(user.id)
    if (access?.banned) return sendTo(socket, { type: 'chat-error', reason: 'banned' })
    const role = access?.role ?? 'user'

    // Duplicate check: the first send claims the digest for the window; a repeat finds it taken.
    const fresh = await redis.set(
      keys.chatDuplicate(user.id, spamDigest(text)), '1', 'EX', CHAT_DUPLICATE_WINDOW_SECONDS, 'NX',
    )
    if (fresh !== 'OK') {
      const mutedUntil = await addSpamStrike(log, user.id, async () => role, 'repeating messages', text)
      if (mutedUntil) return sendTo(socket, { type: 'chat-error', reason: 'muted', until: mutedUntil })
      return sendTo(socket, { type: 'chat-error', reason: 'duplicate' })
    }

    const id = randomUUID()
    await redis
      .multi()
      .set(keys.chatMsgAuthor(id), user.id, 'EX', MESSAGE_AUTHOR_TTL_SECONDS)
      .set(keys.chatMsgText(id), text, 'EX', MESSAGE_AUTHOR_TTL_SECONDS)
      .exec()
    const badge = badgeFor(user.id, role)

    // Report in the background: a failed insert must not stop the (censored) message going out.
    if (profanity.exists(text)) {
      reportUser(user.id, true, 'Auto-reported by the profanity filter.', { messageText: text }).catch((err) =>
        log.error({ err, userId: user.id }, 'Failed to auto-report user'),
      )
    }

    await publish({ type: 'chat-message', id, name, badge, text: profanity.censor(text), sentAt: Date.now() })
  })
}

/** Remove a message for everyone in the channel. */
export async function publishChatDelete(id: string): Promise<void> {
  await publish({ type: 'chat-delete', id })
}

export type ReportResult = 'ok' | 'unknown-message' | 'own-message' | 'already-reported'

/** File a manual report against the author of a message, on behalf of `reporterId`. */
export async function reportMessage(messageId: string, reporterId: string): Promise<ReportResult> {
  const [authorId, text] = await redis.mget(keys.chatMsgAuthor(messageId), keys.chatMsgText(messageId))
  if (!authorId) return 'unknown-message'
  if (authorId === reporterId) return 'own-message'
  const fresh = await redis.set(
    keys.chatReported(reporterId, messageId), '1', 'EX', MESSAGE_AUTHOR_TTL_SECONDS, 'NX',
  )
  if (fresh !== 'OK') return 'already-reported'
  try {
    await reportUser(authorId, false, 'Reported by a user for a chat message.', {
      messageText: text ?? null,
      reporterId,
    })
  } catch (err) {
    // Let them try again if the insert failed.
    await redis.del(keys.chatReported(reporterId, messageId))
    throw err
  }
  return 'ok'
}

export type MuteResult =
  | { result: 'ok'; authorId: string }
  | { result: 'unknown-message' | 'not-allowed' }

/** Who wrote a message, while Redis still remembers (an hour). */
export async function messageAuthor(messageId: string): Promise<string | null> {
  return redis.get(keys.chatMsgAuthor(messageId))
}

/**
 * May someone with `byRole` mute this user? Mods can only mute people below them, and
 * nobody can mute an admin (admins can't mute each other) or the owner.
 */
export async function canMute(userId: string, byRole: Role): Promise<boolean> {
  if (env.OWNER_USER_ID && userId === env.OWNER_USER_ID) return false
  const target = await getAccess(userId)
  return !(target && (target.role === 'admin' || hasRole(target.role, byRole)))
}

/** Mute a user in chat for `minutes` (replacing any current mute). No permission check. */
export async function muteUser(userId: string, minutes: number): Promise<void> {
  await redis.set(keys.chatMute(userId), '1', 'EX', minutes * 60)
}

export async function unmuteUser(userId: string): Promise<void> {
  await redis.del(keys.chatMute(userId))
}

/** Unix ms when the user's mute ends, or null if they aren't muted. */
export async function mutedUntil(userId: string): Promise<number | null> {
  const ms = await redis.pttl(keys.chatMute(userId))
  return ms > 0 ? Date.now() + ms : null
}

/** Mute the author of a message, if `byRole` may (see canMute). */
export async function muteAuthor(messageId: string, minutes: number, byRole: Role): Promise<MuteResult> {
  const authorId = await messageAuthor(messageId)
  if (!authorId) return { result: 'unknown-message' }
  if (!(await canMute(authorId, byRole))) return { result: 'not-allowed' }
  await muteUser(authorId, minutes)
  return { result: 'ok', authorId }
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

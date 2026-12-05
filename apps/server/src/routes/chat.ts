import type { FastifyInstance } from 'fastify'
import { ChatDeleteBody, ChatMuteBody } from '@utplace/shared'
import { requireRole } from '../auth'
import { messageAuthor, muteAuthor, publishChatDelete } from '../chat'
import { logModAction } from '../moderation'

/** Chat moderation, for mods and admins. */
export async function chatRoutes(app: FastifyInstance) {
  app.addHook('preHandler', requireRole('mod'))

  /** POST /api/mod/chat/delete { id }: remove a message for everyone. */
  app.post('/api/mod/chat/delete', async (req, reply) => {
    const parsed = ChatDeleteBody.safeParse(req.body)
    if (!parsed.success) {
      return reply.code(400).send({ error: 'Invalid body', issues: parsed.error.issues })
    }
    const { id } = parsed.data
    // Looked up before deleting so the log names the author (Redis remembers for an hour).
    const authorId = await messageAuthor(id)
    await publishChatDelete(id)
    logModAction(req.log, req.user!.id, 'delete-message', authorId, { messageId: id })
    return { ok: true }
  })

  /** POST /api/mod/chat/mute { messageId, minutes }: mute that message's author and remove it. */
  app.post('/api/mod/chat/mute', async (req, reply) => {
    const parsed = ChatMuteBody.safeParse(req.body)
    if (!parsed.success) {
      return reply.code(400).send({ error: 'Invalid body', issues: parsed.error.issues })
    }
    const { messageId, minutes } = parsed.data
    const mute = await muteAuthor(messageId, minutes, req.user!.role)
    const result = mute.result
    if (result === 'unknown-message') {
      return reply.code(404).send({ error: 'That message is too old to mute its author.' })
    }
    if (result === 'not-allowed') {
      return reply.code(403).send({ error: "You can't mute that user." })
    }
    await publishChatDelete(messageId)
    if (mute.result === 'ok') logModAction(req.log, req.user!.id, 'mute', mute.authorId, { minutes, messageId })
    req.log.info({ modId: req.user!.id, messageId, minutes }, 'chat mute')
    return { ok: true }
  })
}

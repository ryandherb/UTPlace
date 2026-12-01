import type { FastifyInstance } from 'fastify'
import { ChatDeleteBody, ChatMuteBody } from '@utplace/shared'
import { requireRole } from '../auth'
import { muteAuthor, publishChatDelete } from '../chat'

/** Chat moderation, for mods and admins. */
export async function chatRoutes(app: FastifyInstance) {
  app.addHook('preHandler', requireRole('mod'))

  /** POST /api/mod/chat/delete { id }: remove a message for everyone. */
  app.post('/api/mod/chat/delete', async (req, reply) => {
    const parsed = ChatDeleteBody.safeParse(req.body)
    if (!parsed.success) {
      return reply.code(400).send({ error: 'Invalid body', issues: parsed.error.issues })
    }
    await publishChatDelete(parsed.data.id)
    return { ok: true }
  })

  /** POST /api/mod/chat/mute { messageId, minutes }: mute that message's author and remove it. */
  app.post('/api/mod/chat/mute', async (req, reply) => {
    const parsed = ChatMuteBody.safeParse(req.body)
    if (!parsed.success) {
      return reply.code(400).send({ error: 'Invalid body', issues: parsed.error.issues })
    }
    const { messageId, minutes } = parsed.data
    const result = await muteAuthor(messageId, minutes, req.user!.role)
    if (result === 'unknown-message') {
      return reply.code(404).send({ error: 'That message is too old to mute its author.' })
    }
    if (result === 'not-allowed') {
      return reply.code(403).send({ error: "You can't mute that user." })
    }
    await publishChatDelete(messageId)
    req.log.info({ modId: req.user!.id, messageId, minutes }, 'chat mute')
    return { ok: true }
  })
}

import type { FastifyInstance } from 'fastify'
import { ChatReportBody } from '@utplace/shared'
import { requireRole } from '../auth.ts'
import { reportMessage } from '../chat.ts'
import { limits } from '../rateLimit.ts'

/** Reports from users. Automatic reports are filed by the server itself, never through here. */
export async function reportRoutes(app: FastifyInstance) {
  /** POST /api/chat/report { messageId }: report a chat message's author. Signed in, not banned. */
  app.post('/api/chat/report', { preHandler: requireRole('user'), config: { rateLimit: limits.report } }, async (req, reply) => {
    const parsed = ChatReportBody.safeParse(req.body)
    if (!parsed.success) {
      return reply.code(400).send({ error: 'Invalid body', issues: parsed.error.issues })
    }
    const { messageId } = parsed.data
    const result = await reportMessage(messageId, req.user!.id)
    if (result === 'unknown-message') {
      return reply.code(404).send({ error: 'That message is too old to report.' })
    }
    if (result === 'own-message') {
      return reply.code(400).send({ error: "You can't report your own message." })
    }
    if (result === 'already-reported') {
      return reply.code(409).send({ error: 'You already reported that message.' })
    }
    req.log.info({ reporterId: req.user!.id, messageId }, 'chat report')
    return { ok: true }
  })
}

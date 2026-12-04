import type { FastifyInstance } from 'fastify'
import { CANVAS_HEIGHT_HEADER, CANVAS_WIDTH_HEADER } from '@utplace/shared'
import { getCanvas } from '../canvas'
import { CanvasHistoryQuery } from '@utplace/shared'
import { getCanvasReplay, ReplayTooLargeError } from '../db'
import { limits } from '../rateLimit'

/**
 * GET /api/canvas: the full canvas as raw bytes (4 bits per pixel, row-major),
 * with its size in the x-canvas-width / x-canvas-height headers.
 */
export async function canvasRoutes(app: FastifyInstance) {
  app.get('/api/canvas', async (_req, reply) => {
    const { buffer, size } = await getCanvas();
    reply.header('content-type', 'application/octet-stream');
    reply.header(CANVAS_WIDTH_HEADER, size.width);
    reply.header(CANVAS_HEIGHT_HEADER, size.height);
    reply.header('cache-control', 'no-store');
    return reply.send(buffer);
  });

  app.get('/api/canvas/history', { config: { rateLimit: limits.history } }, async (req, reply) => {
    const parsed = CanvasHistoryQuery.safeParse(req.query)
    if (!parsed.success) return reply.code(400).send({ error: 'Invalid history range.' })
    const { start, end } = parsed.data
    if (end.getTime() > Date.now() || end.getTime() - start.getTime() > 7 * 24 * 60 * 60 * 1000) {
      return reply.code(400).send({ error: 'Choose a past time range of at most 7 days.' })
    }
    try {
      return await getCanvasReplay(start, end)
    } catch (err) {
      if (err instanceof ReplayTooLargeError) {
        return reply.code(413).send({ error: 'This replay has too many changes. Choose a shorter time range.' })
      }
      throw err
    }
  })
}

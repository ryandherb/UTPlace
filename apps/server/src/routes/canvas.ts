import type { FastifyInstance } from 'fastify'
import { CANVAS_HEIGHT_HEADER, CANVAS_WIDTH_HEADER } from '@utplace/shared'
import { getCanvas } from '../canvas'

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
}

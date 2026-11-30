import type { FastifyInstance } from 'fastify'
import { getCanvasBuffer } from '../canvas'

/** GET /api/canvas: the full canvas as raw bytes (4 bits per pixel, row-major). */
export async function canvasRoutes(app: FastifyInstance) {
  app.get('/api/canvas', async (_req, reply) => {
    const buf = await getCanvasBuffer();
    reply.header('content-type', 'application/octet-stream');
    reply.header('cache-control', 'no-store');
    return reply.send(buf); 
  });
}

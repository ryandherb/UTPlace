import type { FastifyInstance } from 'fastify'

/** GET /api/canvas: the full canvas as raw bytes (4 bits per pixel, row-major). */
export async function canvasRoutes(app: FastifyInstance) {
  app.get('/api/canvas', async (_req, reply) => {
    // TODO:
    //  1. const buf = await getCanvasBuffer()        (from ../canvas.ts)
    //  2. reply.header('content-type', 'application/octet-stream')
    //  3. reply.header('cache-control', 'no-store')
    //  4. return reply.send(buf)
    return reply.code(501).send({ error: 'GET /api/canvas not implemented' })
  })
}

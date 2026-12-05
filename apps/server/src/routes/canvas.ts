import type { FastifyInstance } from 'fastify'
import { createHash } from 'node:crypto'
import { promisify } from 'node:util'
import { gzip as gzipCb } from 'node:zlib'
import { CANVAS_HEIGHT_HEADER, CANVAS_WIDTH_HEADER } from '@utplace/shared'
import { getCanvas } from '../canvas'
import { CanvasHistoryQuery } from '@utplace/shared'
import { getCanvasReplay, ReplayTooLargeError } from '../db'
import { limits } from '../rateLimit'

const gzip = promisify(gzipCb)

/**
 * The last gzipped canvas, keyed by its ETag. Right after a deploy every client
 * reloads at once, mostly for the same unchanged board, so this compresses it once.
 */
let gzipCache: { etag: string; body: Promise<Buffer> } | null = null

function gzipFor(etag: string, buffer: Buffer): Promise<Buffer> {
  if (gzipCache?.etag !== etag) {
    const body = gzip(buffer, { level: 6 })
    gzipCache = { etag, body }
    // Don't keep a failed compression around for the next request.
    body.catch(() => { if (gzipCache?.body === body) gzipCache = null })
  }
  return gzipCache.body
}

/** True if the client accepts gzip (and didn't turn it off with q=0). */
function acceptsGzip(header: string | undefined): boolean {
  if (!header) return false
  return header.split(',').some((part) => {
    const [coding, ...params] = part.trim().toLowerCase().split(';')
    if (coding !== 'gzip' && coding !== '*') return false
    const q = params.map((p) => p.trim()).find((p) => p.startsWith('q='))
    return q === undefined || Number(q.slice(2)) > 0
  })
}

/** True if any ETag in If-None-Match matches ours (weak comparison, as RFC 9110 asks). */
function etagMatches(header: string | undefined, etag: string): boolean {
  if (!header) return false
  if (header.trim() === '*') return true
  const bare = (tag: string) => tag.trim().replace(/^W\//, '')
  return header.split(',').some((tag) => bare(tag) === bare(etag))
}

/**
 * GET /api/canvas: the full canvas as raw bytes (4 bits per pixel, row-major),
 * with its size in the x-canvas-width / x-canvas-height headers.
 *
 * Gzipped when the client accepts it (a mostly-white board shrinks a lot), and sent
 * with an ETag: the browser revalidates (`no-cache`), so a reload of an unchanged
 * board, like the wave of reconnects after a deploy, gets an empty 304.
 */
export async function canvasRoutes(app: FastifyInstance) {
  app.get('/api/canvas', async (req, reply) => {
    const { buffer, size } = await getCanvas();
    // Weak: the gzipped and plain bodies are the same canvas. The size is hashed too,
    // since two shapes can have the same bytes (e.g. an all-white 100x200 and 200x100).
    const hash = createHash('sha1').update(`${size.width}x${size.height}:`).update(buffer).digest('base64url')
    const etag = `W/"${hash}"`

    reply.header('content-type', 'application/octet-stream');
    reply.header(CANVAS_WIDTH_HEADER, size.width);
    reply.header(CANVAS_HEIGHT_HEADER, size.height);
    reply.header('etag', etag);
    reply.header('cache-control', 'no-cache');
    reply.header('vary', 'accept-encoding');

    if (etagMatches(req.headers['if-none-match'], etag)) return reply.code(304).send();
    if (acceptsGzip(req.headers['accept-encoding'])) {
      reply.header('content-encoding', 'gzip');
      return reply.send(await gzipFor(etag, buffer));
    }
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

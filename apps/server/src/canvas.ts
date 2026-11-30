import { BITS_PER_PIXEL, CANVAS_HEIGHT, CANVAS_WIDTH, pixelIndex } from '@utplace/shared'
import { keys, redis } from './redis.ts'

/**
 * The whole canvas is ONE Redis string used as a bitfield.
 * Pixel i occupies bits [i*4, i*4+4). Color 0 = white, so an empty key = blank canvas.
 *
 * Redis docs: https://redis.io/docs/latest/commands/bitfield/
 */

/** Total bytes the canvas occupies: (W*H*bits)/8. */
export const CANVAS_BYTES = (CANVAS_WIDTH * CANVAS_HEIGHT * BITS_PER_PIXEL) / 8

/**
 * Return the raw canvas bytes to send to the browser.
 *
 * TODO:
 *  1. `await redis.getBuffer(keys.canvas)`; note getBuffer (not get), we want bytes, not a string.
 *  2. If null (never written), return Buffer.alloc(CANVAS_BYTES).
 *  3. Redis strings only grow as far as the highest bit written, so if the buffer is
 *     shorter than CANVAS_BYTES, pad it: Buffer.concat([buf, Buffer.alloc(CANVAS_BYTES - buf.length)]).
 */
export async function getCanvasBuffer(): Promise<Buffer> {
  void redis
  void keys
  throw new Error('getCanvasBuffer not implemented')
}

/**
 * Write one pixel.
 *
 * TODO:
 *  `await redis.bitfield(keys.canvas, 'SET', `u${BITS_PER_PIXEL}`, `#${pixelIndex(x, y)}`, color)`
 *  The `#` prefix means "offset in units of the type width" so you don't multiply by 4 yourself.
 */
export async function setPixel(x: number, y: number, color: number): Promise<void> {
  void pixelIndex(x, y)
  void color
  throw new Error('setPixel not implemented')
}

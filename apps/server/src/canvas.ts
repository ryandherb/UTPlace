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
 */
export async function getCanvasBuffer(): Promise<Buffer> {
  const buffer = await redis.getBuffer(keys.canvas); 

  if(!buffer){
    return Buffer.alloc(CANVAS_BYTES);
  }

  const paddedBuffer = Buffer.concat([buffer, Buffer.alloc(CANVAS_BYTES - buffer.length)]);

  return paddedBuffer; 
}

/**
 * Write one pixel.
 */
export async function setPixel(x: number, y: number, color: number): Promise<void> {
  await redis.bitfield(keys.canvas, 'SET', `u${BITS_PER_PIXEL}`, `#${pixelIndex(x,y)}`, color);
}

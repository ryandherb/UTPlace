import { BITS_PER_PIXEL, CANVAS_HEIGHT, CANVAS_WIDTH, pixelIndex } from '@utplace/shared'
import { keys, redis } from './redis.ts'

/**
 * The whole canvas is ONE Redis string used as a bitfield.
 * Pixel i occupies bits [i*4, i*4+4). Color 0 = white, so an empty key = blank canvas.
 *
 * Redis docs: https://redis.io/docs/latest/commands/bitfield/
 */

type PixelWrite = { x: number; y: number; color: number }

const MAX_OPS_PER_CALL = 10_000;

/** Total bytes the canvas occupies: (W*H*bits)/8. */
export const CANVAS_BYTES = (CANVAS_WIDTH * CANVAS_HEIGHT * BITS_PER_PIXEL) / 8

/**
 * Return the raw canvas bytes to send to the browser.
 */
export async function getCanvasBuffer(): Promise<Buffer> {
  const buffer = await redis.getBuffer(keys.canvas);

  if (!buffer) {
    return Buffer.alloc(CANVAS_BYTES);
  }

  const paddedBuffer = Buffer.concat([buffer, Buffer.alloc(CANVAS_BYTES - buffer.length)]);

  return paddedBuffer;
}

/**
 * Write one pixel.
 */
export async function setPixel(x: number, y: number, color: number): Promise<void> {
  await redis.bitfield(keys.canvas, 'SET', `u${BITS_PER_PIXEL}`, `#${pixelIndex(x, y)}`, color);
}

/**
 * Write many pixels using BITFIELD 
 */
export async function setPixels(pixels: PixelWrite[]): Promise<void> {
  const type = `u${BITS_PER_PIXEL}`

  for (let i = 0; i < pixels.length; i += MAX_OPS_PER_CALL) {
    const args: (string | number)[] = []
    for (const { x, y, color } of pixels.slice(i, i + MAX_OPS_PER_CALL)) {
      args.push('SET', type, `#${pixelIndex(x, y)}`, color)
    }
    await redis.call('BITFIELD', keys.canvas, ...args)
  }
}

/**
 * Fill a region of pixels
 */
export async function setRegion(x1: number, y1: number,
  x2: number, y2: number, color: number
): Promise<void> {
  const [minX, maxX] = [Math.min(x1, x2), Math.max(x1, x2)];
  const [minY, maxY] = [Math.min(y1, y2), Math.max(y1, y2)];

  const pixels: PixelWrite[] = [];
  for (let y = minY; y <= maxY; y++) {
    for (let x = minX; x <= maxX; x++) {
      pixels.push({ x, y, color })
    }
  }

  await setPixels(pixels); 
}

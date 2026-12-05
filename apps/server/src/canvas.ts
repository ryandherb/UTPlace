import {
  BITS_PER_PIXEL,
  DEFAULT_CANVAS_HEIGHT,
  DEFAULT_CANVAS_WIDTH,
  canvasBytes,
  pixelIndex,
  type CanvasSize,
} from '@utplace/shared'
import { randomUUID } from 'node:crypto'
import { keys, redis } from './redis.ts'

/**
 * The whole canvas is ONE Redis string used as a bitfield.
 * Pixel i occupies bits [i*4, i*4+4). Color 0 = white, so an empty key = blank canvas.
 * The current size lives in the `canvas:size` hash; the bitfield is row-major in that width.
 *
 * Writes read the size inside a Lua script, so they're atomic with respect to a resize:
 * a pixel can never be written using a stale width. While a resize holds the
 * `canvas:resizing` lock, writes are refused and retried for a moment (see withResizeRetry).
 *
 * Redis docs: https://redis.io/docs/latest/commands/bitfield/
 */

const PIXEL_TYPE = `u${BITS_PER_PIXEL}`

/** Lua prelude: bail out (-1) during a resize; else read width/height, falling back to the defaults. */
const READ_SIZE = `
if redis.call('EXISTS', KEYS[3]) == 1 then return -1 end
local w = tonumber(redis.call('HGET', KEYS[2], 'width')) or ${DEFAULT_CANVAS_WIDTH}
local h = tonumber(redis.call('HGET', KEYS[2], 'height')) or ${DEFAULT_CANVAS_HEIGHT}
`

/** ARGV: x, y, color. Returns 1 if written, 0 if (x, y) is off the canvas, -1 if resizing. */
const SET_PIXEL_SCRIPT = `${READ_SIZE}
local x, y = tonumber(ARGV[1]), tonumber(ARGV[2])
if x >= w or y >= h then return 0 end
redis.call('BITFIELD', KEYS[1], 'SET', '${PIXEL_TYPE}', '#' .. (y * w + x), ARGV[3])
return 1
`

/**
 * ARGV: left, top, right, bottom (inclusive, already ordered), color.
 * Returns 1 if written, 0 if the rectangle goes off the canvas, -1 if resizing.
 * Each row is a contiguous run of nibbles: odd ends are set with BITFIELD, the
 * whole bytes in between with one SETRANGE, so a full-canvas fill is O(rows).
 */
const SET_REGION_SCRIPT = `${READ_SIZE}
local x1, y1, x2, y2, c = tonumber(ARGV[1]), tonumber(ARGV[2]), tonumber(ARGV[3]), tonumber(ARGV[4]), tonumber(ARGV[5])
if x2 >= w or y2 >= h then return 0 end
local fill = string.char(c * 16 + c)
for y = y1, y2 do
  local a, b = y * w + x1, y * w + x2
  if a % 2 == 1 then
    redis.call('BITFIELD', KEYS[1], 'SET', '${PIXEL_TYPE}', '#' .. a, c)
    a = a + 1
  end
  if b >= a and b % 2 == 0 then
    redis.call('BITFIELD', KEYS[1], 'SET', '${PIXEL_TYPE}', '#' .. b, c)
    b = b - 1
  end
  if b > a then
    redis.call('SETRANGE', KEYS[1], a / 2, string.rep(fill, (b - a + 1) / 2))
  end
end
return 1
`

/** ARGV: x, y, color triples. Returns -1 if resizing, else one 1/0 (written / off canvas) per pixel. */
const SET_PIXELS_SCRIPT = `${READ_SIZE}
local out = {}
for i = 1, #ARGV, 3 do
  local x, y = tonumber(ARGV[i]), tonumber(ARGV[i + 1])
  if x < w and y < h then
    redis.call('BITFIELD', KEYS[1], 'SET', '${PIXEL_TYPE}', '#' .. (y * w + x), ARGV[i + 2])
    out[#out + 1] = 1
  else
    out[#out + 1] = 0
  end
end
return out
`

function parseSize(raw: (string | null)[]): CanvasSize {
  const [w, h] = raw.map(Number)
  return {
    width: w > 0 ? w : DEFAULT_CANVAS_WIDTH,
    height: h > 0 ? h : DEFAULT_CANVAS_HEIGHT,
  }
}

export async function getCanvasSize(): Promise<CanvasSize> {
  return parseSize(await redis.hmget(keys.canvasSize, 'width', 'height'))
}

/** Pad (or trim) raw Redis bytes to exactly the canvas's size. */
function fitBuffer(buffer: Buffer | null, size: CanvasSize): Buffer {
  const bytes = canvasBytes(size)
  const out = Buffer.alloc(bytes)
  buffer?.copy(out, 0, 0, Math.min(buffer.length, bytes))
  return out
}

/**
 * The raw canvas bytes and the size they're laid out in, read together
 * (MULTI) so a concurrent resize can't pair one with the other.
 */
export async function getCanvas(): Promise<{ buffer: Buffer; size: CanvasSize }> {
  const results = await redis
    .multi()
    .getBuffer(keys.canvas)
    .hmget(keys.canvasSize, 'width', 'height')
    .exec()
  if (!results) throw new Error('canvas read transaction aborted')
  const [[bufErr, buffer], [sizeErr, rawSize]] = results
  if (bufErr || sizeErr) throw bufErr ?? sizeErr

  const size = parseSize(rawSize as (string | null)[])
  return { buffer: fitBuffer(buffer as Buffer | null, size), size }
}

const WRITE_KEYS = [keys.canvas, keys.canvasSize, keys.canvasResizing] as const

/** A resize takes milliseconds; writers wait this long for it before giving up. */
const RESIZE_WAIT_MS = 5_000
const RESIZE_POLL_MS = 25

/** Run a write script, waiting out a resize in progress (script returns -1) instead of failing. */
async function withResizeRetry(script: string, args: number[]): Promise<boolean> {
  const deadline = Date.now() + RESIZE_WAIT_MS
  for (;;) {
    const result = await redis.eval(script, WRITE_KEYS.length, ...WRITE_KEYS, ...args)
    if (result !== -1) return result === 1
    if (Date.now() > deadline) throw new Error('Canvas is being resized; try again in a moment.')
    await new Promise((resolve) => setTimeout(resolve, RESIZE_POLL_MS))
  }
}

/** Write one pixel. Returns false if (x, y) is off the current canvas. */
export async function setPixel(x: number, y: number, color: number): Promise<boolean> {
  return withResizeRetry(SET_PIXEL_SCRIPT, [x, y, color])
}

export type PixelWrite = { x: number; y: number; color: number }

/** Pixels per script call, so one batch never blocks Redis for long. */
const PIXEL_BATCH = 1_000

/** Write many pixels. Returns the ones that were on the canvas (and so were written). */
export async function setPixels(pixels: PixelWrite[]): Promise<PixelWrite[]> {
  const written: PixelWrite[] = []
  for (let i = 0; i < pixels.length; i += PIXEL_BATCH) {
    const batch = pixels.slice(i, i + PIXEL_BATCH)
    const args = batch.flatMap((p) => [p.x, p.y, p.color])
    const deadline = Date.now() + RESIZE_WAIT_MS
    let result: unknown
    for (;;) {
      result = await redis.eval(SET_PIXELS_SCRIPT, WRITE_KEYS.length, ...WRITE_KEYS, ...args)
      if (result !== -1) break
      if (Date.now() > deadline) throw new Error('Canvas is being resized; try again in a moment.')
      await new Promise((resolve) => setTimeout(resolve, RESIZE_POLL_MS))
    }
    ;(result as number[]).forEach((ok, j) => ok === 1 && written.push(batch[j]!))
  }
  return written
}

/** Fill a rectangle (inclusive corners, any order). Returns false if it goes off the canvas. */
export async function setRegion(
  x1: number, y1: number, x2: number, y2: number, color: number,
): Promise<boolean> {
  return withResizeRetry(SET_REGION_SCRIPT, [
    Math.min(x1, x2), Math.min(y1, y2), Math.max(x1, x2), Math.max(y1, y2), color,
  ])
}

/** Copy the pixels both sizes share into a new buffer laid out in the new width. */
function remap(old: Buffer | null, from: CanvasSize, to: CanvasSize): Buffer {
  const src = fitBuffer(old, from)
  const out = Buffer.alloc(canvasBytes(to)) // zeros = white

  // Even index = high nibble (Redis bitfields are MSB-first).
  const get = (i: number) => (i & 1 ? src[i >> 1] & 0x0f : src[i >> 1] >> 4)
  const set = (i: number, c: number) => {
    const j = i >> 1
    out[j] = i & 1 ? (out[j] & 0xf0) | c : (out[j] & 0x0f) | (c << 4)
  }

  const rows = Math.min(from.height, to.height)
  const cols = Math.min(from.width, to.width)
  for (let y = 0; y < rows; y++) {
    for (let x = 0; x < cols; x++) {
      set(pixelIndex(x, y, to.width), get(pixelIndex(x, y, from.width)))
    }
  }
  return out
}

/** Safety net: if this process dies mid-resize, the lock frees itself and writes resume. */
const RESIZE_LOCK_MS = 30_000

/** ARGV: lock token, width, height. Commits only if we still hold the lock (it didn't expire). */
const COMMIT_RESIZE_SCRIPT = `
if redis.call('GET', KEYS[3]) ~= ARGV[1] then return 0 end
redis.call('SET', KEYS[1], ARGV[4])
redis.call('HSET', KEYS[2], 'width', ARGV[2], 'height', ARGV[3])
redis.call('DEL', KEYS[3])
return 1
`

/** ARGV: lock token. Release the lock only if it's still ours. */
const RELEASE_LOCK_SCRIPT = `
if redis.call('GET', KEYS[1]) == ARGV[1] then redis.call('DEL', KEYS[1]) end
return 1
`

/**
 * Resize the canvas, keeping existing art anchored at the top-left.
 *
 * Takes the `canvas:resizing` lock, which makes every write script refuse (and its
 * caller retry shortly). Writes already running finish first, since scripts are atomic, so
 * once the lock is held the canvas can't change: read, remap in Node, commit in one script.
 * Pixel requests in the meantime just take a few ms longer; none are lost.
 */
export async function resize(width: number, height: number): Promise<CanvasSize> {
  const token = randomUUID()
  const locked = await redis.set(keys.canvasResizing, token, 'PX', RESIZE_LOCK_MS, 'NX')
  if (!locked) throw new Error('Another resize is already in progress.')

  try {
    const [old, rawSize] = await Promise.all([
      redis.getBuffer(keys.canvas),
      redis.hmget(keys.canvasSize, 'width', 'height'),
    ])
    const to = { width, height }
    const out = remap(old, parseSize(rawSize), to)

    const committed = await redis.eval(
      COMMIT_RESIZE_SCRIPT, WRITE_KEYS.length, ...WRITE_KEYS, token, width, height, out,
    )
    if (committed !== 1) throw new Error('Resize took too long and was abandoned; nothing changed.')
    return to
  } finally {
    // No-op after a successful commit (which deletes it); frees the lock on any failure.
    await redis.eval(RELEASE_LOCK_SCRIPT, 1, keys.canvasResizing, token)
  }
}

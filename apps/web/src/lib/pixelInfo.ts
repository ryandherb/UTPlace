import type { PixelInfoResponse } from '@utplace/shared'
import { getPixelInfo } from './api.ts'

/**
 * Cache of admin pixel lookups (GET /api/admin/pixel), keyed "x,y".
 * Live updates invalidate entries so a hovered pixel never shows a stale placer.
 */

const cache = new Map<string, PixelInfoResponse>()
const listeners = new Set<() => void>()

export const pixelKey = (x: number, y: number) => `${x},${y}`

export function cachedPixelInfo(x: number, y: number): PixelInfoResponse | undefined {
  return cache.get(pixelKey(x, y))
}

export async function fetchPixelInfo(x: number, y: number): Promise<PixelInfoResponse> {
  const info = await getPixelInfo(x, y)
  cache.set(pixelKey(x, y), info)
  return info
}

/** Called when the cache changes underneath a reader. Returns an unsubscribe function. */
export function onPixelInfoInvalidated(fn: () => void): () => void {
  listeners.add(fn)
  return () => listeners.delete(fn)
}

function notify() {
  for (const fn of listeners) fn()
}

export function invalidatePixel(x: number, y: number) {
  if (cache.delete(pixelKey(x, y))) notify()
}

/** Drop every cached pixel inside the rectangle (inclusive corners, any order). */
export function invalidateRegion(x1: number, y1: number, x2: number, y2: number) {
  const [left, right] = [Math.min(x1, x2), Math.max(x1, x2)]
  const [top, bottom] = [Math.min(y1, y2), Math.max(y1, y2)]
  let changed = false
  for (const key of cache.keys()) {
    const [x, y] = key.split(',').map(Number)
    if (x >= left && x <= right && y >= top && y <= bottom) {
      cache.delete(key)
      changed = true
    }
  }
  if (changed) notify()
}

export function clearPixelInfo() {
  cache.clear()
  notify()
}

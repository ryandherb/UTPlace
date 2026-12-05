import type { ServerMessage } from '@utplace/shared'
import type { CanvasData } from './api.ts'

/** A live message that changes pixels on the board. */
export type BoardUpdate = Extract<ServerMessage, { type: 'pixel' | 'region' }>

/** Set pixel (x, y) in the 4-bit packed bytes (even index = high nibble, like Redis). */
function setNibble(data: Uint8Array, width: number, x: number, y: number, color: number) {
  const i = y * width + x
  const j = i >> 1
  data[j] = i & 1 ? (data[j]! & 0xf0) | color : (data[j]! & 0x0f) | (color << 4)
}

/**
 * Apply live updates, in the order they arrived, to a freshly downloaded canvas.
 *
 * The updates were held while GET /api/canvas was in flight, so some may already be in
 * the download. Reapplying those is harmless: a pixel's later change came later in the
 * list too, so the last write still wins. Updates off this canvas (its size changed) are skipped.
 */
export function applyBoardUpdates(canvas: CanvasData, updates: BoardUpdate[]) {
  const { data, width, height } = canvas
  for (const u of updates) {
    if (!Number.isInteger(u.color) || u.color < 0 || u.color > 15) continue
    if (u.type === 'pixel') {
      if (u.x >= 0 && u.y >= 0 && u.x < width && u.y < height) setNibble(data, width, u.x, u.y, u.color)
      continue
    }
    const left = Math.max(0, Math.min(u.x1, u.x2))
    const top = Math.max(0, Math.min(u.y1, u.y2))
    const right = Math.min(width - 1, Math.max(u.x1, u.x2))
    const bottom = Math.min(height - 1, Math.max(u.y1, u.y2))
    for (let y = top; y <= bottom; y++) {
      for (let x = left; x <= right; x++) setNibble(data, width, x, y, u.color)
    }
  }
}

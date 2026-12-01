/**
 * Code shared by the web app and the server.
 * Anything both sides must agree on (sizes, colors, message shapes) lives here.
 */
import { z } from 'zod'

// ---------------------------------------------------------------------------
// Canvas constants
// ---------------------------------------------------------------------------

/**
 * The canvas size is set at runtime (admin resize) and stored in Redis.
 * These are only the size used before an admin has ever resized it.
 */
export const DEFAULT_CANVAS_WIDTH = 500
export const DEFAULT_CANVAS_HEIGHT = 500

/** Largest allowed width or height. 2000x2000 is 2 MB in Redis and over the wire. */
export const MAX_CANVAS_DIMENSION = 2000

export type CanvasSize = { width: number; height: number }

/** Response headers on GET /api/canvas that carry the current size. */
export const CANVAS_WIDTH_HEADER = 'x-canvas-width'
export const CANVAS_HEIGHT_HEADER = 'x-canvas-height'

/** Bits per pixel in the Redis bitfield. 4 bits -> 16 colors. */
export const BITS_PER_PIXEL = 4

/** Index in this array == color value stored in Redis. Max 2^BITS_PER_PIXEL entries. */
export const PALETTE = [
  '#FFFFFF', // 0 white (default / empty)
  '#E4E4E4', // 1 light gray
  '#888888', // 2 gray
  '#222222', // 3 black
  '#FFA7D1', // 4 pink
  '#E50000', // 5 red
  '#E59500', // 6 orange
  '#A06A42', // 7 brown
  '#E5D900', // 8 yellow
  '#94E044', // 9 light green
  '#02BE01', // 10 green
  '#00D3DD', // 11 cyan
  '#0083C7', // 12 blue
  '#0000EA', // 13 dark blue
  '#CF6EE4', // 14 light purple
  '#820080', // 15 purple
] as const

export const DEFAULT_COOLDOWN_SECONDS = 300

/** Pixel (x, y) -> index into the flat bitfield (row-major). */
export function pixelIndex(x: number, y: number, width: number): number {
  return y * width + x
}

/** Bytes a canvas of this size occupies: two pixels per byte, rounded up. */
export function canvasBytes({ width, height }: CanvasSize): number {
  return Math.ceil((width * height * BITS_PER_PIXEL) / 8)
}

/** True if (x, y) is on a canvas of this size. */
export function inBounds(x: number, y: number, { width, height }: CanvasSize): boolean {
  return x >= 0 && y >= 0 && x < width && y < height
}

/**
 * A board coordinate. The upper bound here is only a sanity limit: the size changes at
 * runtime, so the server checks against the current size when it writes.
 */
const Coord = z.number().int().min(0).max(MAX_CANVAS_DIMENSION - 1)

// ---------------------------------------------------------------------------
// HTTP request / response shapes
// ---------------------------------------------------------------------------

export const PlacePixelBody = z.object({
  x: Coord,
  y: Coord,
  color: z.number().int().min(0).max(PALETTE.length - 1),
})
export type PlacePixelBody = z.infer<typeof PlacePixelBody>

export const PlacePixelResponse = z.object({
  ok: z.boolean(),
  /** Unix ms timestamp when the user may place again. */
  nextPlaceAt: z.number(),
})
export type PlacePixelResponse = z.infer<typeof PlacePixelResponse>

/** POST /auth/exchange: trade a Supabase access token for a UTPlace session cookie. */
export const ExchangeBody = z.object({
  accessToken: z.string().min(1),
})
export type ExchangeBody = z.infer<typeof ExchangeBody>

/** Moderation role, lowest to highest. Stored in `profiles.role`. */
export const ROLES = ['user', 'mod', 'admin'] as const
export const Role = z.enum(ROLES)
export type Role = z.infer<typeof Role>

/** True if `role` is at least `min` (admin > mod > user). */
export function hasRole(role: Role, min: Role): boolean {
  return ROLES.indexOf(role) >= ROLES.indexOf(min)
}

export const RegionBody = z.object({
  x1: Coord,
  y1: Coord,
  x2: Coord,
  y2: Coord,
  color: z.number().int().min(0).max(PALETTE.length - 1),
})
export type RegionBody = z.infer<typeof RegionBody>

export const RegionResponse = z.object({
  ok: z.boolean(),
});
export type RegionResponse = z.infer<typeof RegionResponse>

export const MeResponse = z.object({
  user: z
    .object({
      id: z.string(),
      email: z.string(),
      role: Role,
    })
    .nullable(),
  /** Unix ms timestamp; 0 if the user can place now. */
  nextPlaceAt: z.number(),
})
export type MeResponse = z.infer<typeof MeResponse>

/** GET /api/admin/pixel?x=&y=: who placed this pixel (query strings arrive as strings). */
export const PixelInfoQuery = z.object({
  x: z.coerce.number().pipe(Coord),
  y: z.coerce.number().pipe(Coord),
})
export type PixelInfoQuery = z.infer<typeof PixelInfoQuery>

export const PixelHistoryEntry = z.object({
  /** 'pixel' = a normal placement; 'region' = an admin region fill covering this pixel. */
  kind: z.enum(['pixel', 'region']),
  color: z.number(),
  /** ISO timestamp. */
  placedAt: z.string(),
  /** Null if the user's profile was deleted. */
  userId: z.string().nullable(),
  email: z.string().nullable(),
  displayName: z.string().nullable(),
})
export type PixelHistoryEntry = z.infer<typeof PixelHistoryEntry>

/** How many recent placements the pixel lookup returns. */
export const PIXEL_HISTORY_LIMIT = 5

export const PixelInfoResponse = z.object({
  x: z.number(),
  y: z.number(),
  /** Newest first, at most PIXEL_HISTORY_LIMIT entries. */
  history: z.array(PixelHistoryEntry),
})
export type PixelInfoResponse = z.infer<typeof PixelInfoResponse>

/** How long an announcement stays up (and is shown to people who connect later). */
export const ANNOUNCEMENT_TTL_SECONDS = 60 * 60

export const ANNOUNCEMENT_MAX_LENGTH = 500

/** POST /api/admin/announce: show a banner to every user. */
export const AnnounceBody = z.object({
  message: z.string().trim().min(1).max(ANNOUNCEMENT_MAX_LENGTH),
})
export type AnnounceBody = z.infer<typeof AnnounceBody>

/**
 * POST /api/admin/resize: change the canvas size. Existing art stays anchored at the
 * top-left; growing adds white space right/bottom, shrinking crops.
 */
export const ResizeBody = z.object({
  width: z.number().int().min(1).max(MAX_CANVAS_DIMENSION),
  height: z.number().int().min(1).max(MAX_CANVAS_DIMENSION),
})
export type ResizeBody = z.infer<typeof ResizeBody>

// ---------------------------------------------------------------------------
// WebSocket messages (server -> client)
// ---------------------------------------------------------------------------

export const ServerMessage = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('pixel'),
    x: z.number(),
    y: z.number(),
    color: z.number(),
  }),
  z.object({
    type: z.literal('hello'),
    /** Number of currently connected clients. */
    online: z.number(),
  }),
  z.object({
    type: z.literal('region'),
    x1: z.number(), y1: z.number(),
    x2: z.number(), y2: z.number(),
    color: z.number(),
  }),
  z.object({
    type: z.literal('announcement'),
    message: z.string(),
    /** Unix ms. Doubles as the announcement's id (for dismissal). */
    sentAt: z.number(),
  }),
  z.object({
    /** The admin took the current announcement down. */
    type: z.literal('announcement-clear'),
  }),
  z.object({
    /** The canvas was resized; clients re-fetch GET /api/canvas. */
    type: z.literal('resize'),
    width: z.number(),
    height: z.number(),
  }),
])
export type ServerMessage = z.infer<typeof ServerMessage>

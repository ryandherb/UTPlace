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

export const DISPLAY_NAME_MIN_LENGTH = 3
export const DISPLAY_NAME_MAX_LENGTH = 20
/** Letters (any script), digits, spaces, and _ - . */
const DISPLAY_NAME_PATTERN = /^[\p{L}\p{N}_.\- ]+$/u
/** Names nobody may take, compared case-insensitively. */
export const RESERVED_DISPLAY_NAMES = ['admin', 'administrator', 'mod', 'moderator', 'utplace', 'system', 'unknown user']

/**
 * PUT /api/me/display-name. Spaces are trimmed and collapsed; an empty string clears
 * the name, so the user shows up as their email username again.
 */
export const DisplayNameBody = z.object({
  displayName: z
    .string()
    .transform((s) => s.trim().replace(/\s+/g, ' '))
    .pipe(
      z.union([
        z.literal(''),
        z
          .string()
          .min(DISPLAY_NAME_MIN_LENGTH, `Use at least ${DISPLAY_NAME_MIN_LENGTH} characters.`)
          .max(DISPLAY_NAME_MAX_LENGTH, `Use at most ${DISPLAY_NAME_MAX_LENGTH} characters.`)
          .regex(DISPLAY_NAME_PATTERN, 'Use only letters, numbers, spaces, and _ - .')
          .refine((s) => !RESERVED_DISPLAY_NAMES.includes(s.toLowerCase()), 'That name is reserved.'),
      ]),
    ),
})
export type DisplayNameBody = z.input<typeof DisplayNameBody>

export const DisplayNameResponse = z.object({
  /** Null when cleared. */
  displayName: z.string().nullable(),
})
export type DisplayNameResponse = z.infer<typeof DisplayNameResponse>

export const MeResponse = z.object({
  user: z
    .object({
      id: z.string(),
      email: z.string(),
      role: Role,
      /** Null if never set; others then see the email username (see publicName). */
      displayName: z.string().nullable(),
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

/** GET /api/canvas/history: return a bounded replay window. */
export const CanvasHistoryQuery = z.object({
  start: z.coerce.date(),
  end: z.coerce.date(),
}).refine(({ start, end }) => end > start, 'End must be after start.')
export type CanvasHistoryQuery = z.infer<typeof CanvasHistoryQuery>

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

export const OnlineUser = z.object({
  userId: z.string(),
  /** Null if the profile row is missing. */
  email: z.string().nullable(),
  displayName: z.string().nullable(),
  /** Open tabs/sockets for this user. */
  connections: z.number(),
})
export type OnlineUser = z.infer<typeof OnlineUser>

/** GET /api/admin/online: who's connected right now, across all server instances. */
export const OnlineResponse = z.object({
  /** Same number everyone sees in the header: distinct logged-in users + logged-out sockets. */
  online: z.number(),
  /** All open sockets (one person with 3 tabs = 3). */
  connections: z.number(),
  /** Logged-out sockets. */
  anonymous: z.number(),
  /** Logged-in users, sorted by email. */
  users: z.array(OnlineUser),
})
export type OnlineResponse = z.infer<typeof OnlineResponse>

/**
 * GET /api/online: the public "who's online" list, open to anyone (even logged out).
 * Carries no emails or ids: each name is the display name, or the email's username
 * (the part before the @) if none is set.
 */
export const PublicOnlineResponse = z.object({
  online: z.number(),
  /** Logged-out viewers. */
  anonymous: z.number(),
  /** Logged-in people's public names, sorted. */
  names: z.array(z.string()),
})
export type PublicOnlineResponse = z.infer<typeof PublicOnlineResponse>

/** Display name, else the email's username; what other users see. */
export function publicName(displayName: string | null, email: string | null): string {
  return displayName?.trim() || email?.split('@')[0] || 'unknown user'
}

// ---------------------------------------------------------------------------
// Chat: one global, IRC-style channel. Nothing is stored; you see what is said
// from the moment you join (open the panel) until you leave.
// ---------------------------------------------------------------------------

export const CHAT_MESSAGE_MAX_LENGTH = 300

/** At most CHAT_RATE_LIMIT_COUNT messages per CHAT_RATE_LIMIT_WINDOW_SECONDS per user. */
export const CHAT_RATE_LIMIT_COUNT = 5
export const CHAT_RATE_LIMIT_WINDOW_SECONDS = 10

/** Longest mute a mod can hand out (24 hours). */
export const CHAT_MUTE_MAX_MINUTES = 24 * 60

/** POST /api/mod/chat/delete: remove a message for everyone in the channel. */
export const ChatDeleteBody = z.object({
  id: z.string().uuid(),
})
export type ChatDeleteBody = z.infer<typeof ChatDeleteBody>

/**
 * POST /api/mod/chat/mute: mute the author of a message. Mutes go by message id so
 * user ids never reach clients. The message is also deleted.
 */
export const ChatMuteBody = z.object({
  messageId: z.string().uuid(),
  minutes: z.number().int().min(1).max(CHAT_MUTE_MAX_MINUTES),
})
export type ChatMuteBody = z.infer<typeof ChatMuteBody>

export const CHAT_ERROR_REASONS = ['not-logged-in', 'banned', 'muted', 'rate-limited', 'invalid'] as const

// ---------------------------------------------------------------------------
// WebSocket messages (client -> server)
// ---------------------------------------------------------------------------

export const ClientMessage = z.discriminatedUnion('type', [
  z.object({ type: z.literal('chat-join') }),
  z.object({ type: z.literal('chat-leave') }),
  z.object({
    type: z.literal('chat-send'),
    text: z.string().trim().min(1).max(CHAT_MESSAGE_MAX_LENGTH),
  }),
])
export type ClientMessage = z.input<typeof ClientMessage>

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
    /** People online right now (see OnlineResponse.online). */
    online: z.number(),
  }),
  z.object({
    /** The online count changed. Sent at most every couple of seconds. */
    type: z.literal('online'),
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
  z.object({
    /** Someone said something. Carries their public name only, no id or email. */
    type: z.literal('chat-message'),
    id: z.string(),
    name: z.string(),
    text: z.string(),
    /** Unix ms. */
    sentAt: z.number(),
  }),
  z.object({
    /** Sent only to the socket that just joined: who is in the channel now. */
    type: z.literal('chat-joined'),
    /** Public names of logged-in members, sorted. */
    members: z.array(z.string()),
    /** Logged-out sockets watching the channel. */
    lurkers: z.number(),
  }),
  z.object({
    /** A logged-in user entered the channel (their first tab to join). */
    type: z.literal('chat-join'),
    name: z.string(),
  }),
  z.object({
    /** A logged-in user left the channel (their last tab left). */
    type: z.literal('chat-part'),
    name: z.string(),
  }),
  z.object({
    /** Full member list, sent when stale members (a crashed server) were cleared out. */
    type: z.literal('chat-members'),
    members: z.array(z.string()),
    lurkers: z.number(),
  }),
  z.object({
    /** A mod removed a message. */
    type: z.literal('chat-delete'),
    id: z.string(),
  }),
  z.object({
    /** Sent only to the socket whose chat-send was refused. */
    type: z.literal('chat-error'),
    reason: z.enum(CHAT_ERROR_REASONS),
    /** Unix ms when a mute or rate limit ends. */
    until: z.number().optional(),
  }),
])
export type ServerMessage = z.infer<typeof ServerMessage>

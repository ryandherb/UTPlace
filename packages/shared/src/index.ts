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

/**
 * True if the address has a "+tag" (`eid+anything@…`). University mail delivers those to
 * the same inbox as `eid@…`, so allowing them would give one person unlimited accounts.
 */
export function isPlusAddressed(email: string): boolean {
  return email.split('@')[0]!.includes('+')
}

export const PLUS_ADDRESS_ERROR = 'Use your plain college email, without a "+" tag.'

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

// ---------------------------------------------------------------------------
// Cleaning user-written text (chat, display names, announcements)
// ---------------------------------------------------------------------------

/** Line breaks, tabs and other whitespace control characters: turned into a plain space. */
const SPACE_LIKE = /[\t\n\v\f\r\u0085\u2028\u2029]/g
/**
 * Removed outright:
 *  - control characters (Cc), e.g. NUL, ESC, DEL;
 *  - format characters (Cf): zero-width space/joiner/non-joiner, word joiner, BOM, soft
 *    hyphen, bidi marks, overrides and isolates (U+202A–202E, U+2066–2069), and the
 *    invisible tag characters (U+E0000 block) used to hide text;
 *  - characters that draw as blank but count as letters: Hangul fillers and the blank
 *    braille pattern, used to make "empty" messages and names.
 * A zero-width joiner between two emoji is kept (see cleanText), so 👨‍👩‍👧 survives.
 */
const INVISIBLE = /[\p{Cc}\p{Cf}\u115F\u1160\u3164\uFFA0\u2800]/gu
const ZWJ = '\u200D'
const EMOJI_ZWJ_EMOJI = /(\p{Extended_Pictographic}[\uFE0E\uFE0F]?(?:\p{Emoji_Modifier})?)\u200D(?=\p{Extended_Pictographic})/gu
/** Placeholder for a kept emoji ZWJ while INVISIBLE runs (a private-use character). */
const KEPT_ZWJ = '\uE000'

/**
 * Normalize text a user typed before it's checked or shown to anyone: NFKC (so fullwidth
 * "ａｄｍｉｎ" and ligatures become plain letters), whitespace controls become spaces,
 * invisible and direction-changing characters are dropped, and the ends are trimmed.
 * Used by the zod schemas below, so the server only ever sees cleaned text.
 */
export function cleanText(text: string): string {
  return text
    .normalize('NFKC')
    .replace(SPACE_LIKE, ' ')
    .replaceAll(KEPT_ZWJ, '')
    .replace(EMOJI_ZWJ_EMOJI, `$1${KEPT_ZWJ}`)
    .replace(INVISIBLE, '')
    .replaceAll(KEPT_ZWJ, ZWJ)
    .trim()
}

/** A string run through cleanText, refusing absurdly long input before doing the work. */
function cleanString(rawMax: number) {
  return z.string().max(rawMax).transform(cleanText)
}

export const DISPLAY_NAME_MIN_LENGTH = 3
export const DISPLAY_NAME_MAX_LENGTH = 20
/**
 * ASCII letters, digits and _ only. This rules out look-alike names (a Cyrillic "аdmin"
 * next to the real "admin") and names built from spaces or symbols.
 */
const DISPLAY_NAME_PATTERN = /^[A-Za-z0-9_]+$/
/** Names nobody may take, compared case-insensitively. */
export const RESERVED_DISPLAY_NAMES = ['admin', 'administrator', 'mod', 'moderator', 'utplace', 'system', 'unknown_user', 'unknownuser']

/**
 * PUT /api/me/display-name. The name is cleaned (cleanText) first; an empty string asks
 * the server for a new random name (see randomDisplayName). Names set before this rule
 * existed are left as they are until their owner changes them.
 */
export const DisplayNameBody = z.object({
  displayName: cleanString(200).pipe(
    z.union([
      z.literal(''),
      z
        .string()
        .min(DISPLAY_NAME_MIN_LENGTH, `Use at least ${DISPLAY_NAME_MIN_LENGTH} characters.`)
        .max(DISPLAY_NAME_MAX_LENGTH, `Use at most ${DISPLAY_NAME_MAX_LENGTH} characters.`)
        .regex(DISPLAY_NAME_PATTERN, 'Use only letters A–Z, numbers and _ (no spaces).')
        .refine((s) => !RESERVED_DISPLAY_NAMES.includes(s.toLowerCase()), 'That name is reserved.'),
    ]),
  ),
})
export type DisplayNameBody = z.input<typeof DisplayNameBody>

export const DisplayNameResponse = z.object({
  displayName: z.string(),
})
export type DisplayNameResponse = z.infer<typeof DisplayNameResponse>

export const MeResponse = z.object({
  user: z
    .object({
      id: z.string(),
      email: z.string(),
      role: Role,
      /** Assigned at first sign-in; null only if the profile row is missing. */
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
  message: cleanString(ANNOUNCEMENT_MAX_LENGTH * 4).pipe(z.string().min(1).max(ANNOUNCEMENT_MAX_LENGTH)),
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
 * Carries no emails or ids: each name is the user's display name (see publicName).
 */
export const PublicOnlineResponse = z.object({
  online: z.number(),
  /** Logged-out viewers. */
  anonymous: z.number(),
  /** Logged-in people's public names, sorted. */
  names: z.array(z.string()),
})
export type PublicOnlineResponse = z.infer<typeof PublicOnlineResponse>

// ---------------------------------------------------------------------------
// Leaderboard: pixels placed, per day / week / all time (since the last wipe).
// ---------------------------------------------------------------------------

/** How many people the public leaderboard lists. */
export const LEADERBOARD_SIZE = 25
/** Where "today" and "this week" (starting Monday) begin and end. */
export const LEADERBOARD_TZ = 'America/Chicago'

export const LEADERBOARD_WINDOWS = ['day', 'week', 'all'] as const
export const LeaderboardWindow = z.enum(LEADERBOARD_WINDOWS)
export type LeaderboardWindow = z.infer<typeof LeaderboardWindow>

export const LeaderboardQuery = z.object({
  window: LeaderboardWindow.default('day'),
})
export type LeaderboardQuery = z.infer<typeof LeaderboardQuery>

export const LeaderboardEntry = z.object({
  /** 1-based; people with the same count share a rank. */
  rank: z.number(),
  /** Public display name (see publicName). */
  name: z.string(),
  count: z.number(),
})
export type LeaderboardEntry = z.infer<typeof LeaderboardEntry>

/**
 * GET /api/leaderboard?window=: open to anyone. Like PublicOnlineResponse it carries
 * names only, never emails or ids. `me` is the caller's own standing (null if logged
 * out or they haven't placed in this window).
 */
export const LeaderboardResponse = z.object({
  window: LeaderboardWindow,
  entries: z.array(LeaderboardEntry),
  me: z.object({ rank: z.number(), count: z.number() }).nullable(),
})
export type LeaderboardResponse = z.infer<typeof LeaderboardResponse>

export const SuspectAccount = z.object({
  userId: z.string(),
  email: z.string().nullable(),
  displayName: z.string().nullable(),
  banned: z.boolean(),
})
export type SuspectAccount = z.infer<typeof SuspectAccount>

/** An account whose placement timing looks scripted. */
export const TimingSuspect = SuspectAccount.extend({
  placements: z.number(),
  /** Longest run of placements in a row, each within a few seconds of the cooldown ending. */
  longestStreak: z.number(),
  /** Most distinct clock hours (campus time) with a placement, on any one day. */
  maxHoursInDay: z.number(),
  lastPlacedAt: z.string(),
})
export type TimingSuspect = z.infer<typeof TimingSuspect>

/** Several accounts seen on the same IP address. */
export const SharedNetwork = z.object({
  ip: z.string(),
  /** At least two of the accounts also had the exact same browser (user agent). */
  sameBrowser: z.boolean(),
  lastSeen: z.string(),
  accounts: z.array(SuspectAccount),
})
export type SharedNetwork = z.infer<typeof SharedNetwork>

export const SUSPICIOUS_DEFAULT_DAYS = 7

export const SuspiciousQuery = z.object({
  /** How far back to look. */
  days: z.coerce.number().int().min(1).max(90).default(SUSPICIOUS_DEFAULT_DAYS),
})

/** GET /api/admin/suspicious: leads for a human to review, never proof on their own. */
export const SuspiciousResponse = z.object({
  days: z.number(),
  timing: z.array(TimingSuspect),
  sharedNetworks: z.array(SharedNetwork),
})
export type SuspiciousResponse = z.infer<typeof SuspiciousResponse>

/**
 * What other users see. Every profile gets a random name when it's created (see
 * randomDisplayName), so the fallback only shows if a profile row is missing. Never
 * derive a public name from the email: its username is often a student ID or real name.
 */
export function publicName(displayName: string | null): string {
  return displayName?.trim() || 'unknown user'
}

// Words for random names. Each is at most 8 letters, so adjective + noun + 3 digits
// fits DISPLAY_NAME_MAX_LENGTH (20). Every pairing must pass the server's substring
// profanity filter: words like Raccoon, Noble and Seal (Lunar+Seal) were dropped for that.
const NAME_ADJECTIVES = [
  'Agile', 'Amber', 'Arctic', 'Atomic', 'Bold', 'Brave', 'Breezy', 'Bright', 'Bubbly', 'Calm',
  'Cheery', 'Clever', 'Cosmic', 'Cozy', 'Crafty', 'Crimson', 'Curious', 'Daring', 'Dapper', 'Dizzy',
  'Eager', 'Electric', 'Epic', 'Fancy', 'Fearless', 'Fluffy', 'Frosty', 'Fuzzy', 'Gentle', 'Giddy',
  'Golden', 'Groovy', 'Happy', 'Hasty', 'Humble', 'Jolly', 'Jumpy', 'Keen', 'Lucky', 'Lunar',
  'Mellow', 'Mighty', 'Misty', 'Nimble', 'Nifty', 'Peppy', 'Pixel', 'Plucky', 'Polite', 'Quick',
  'Quiet', 'Quirky', 'Radiant', 'Rapid', 'Rowdy', 'Rustic', 'Shiny', 'Silent', 'Silly', 'Sleepy',
  'Snappy', 'Sneaky', 'Solar', 'Sparkly', 'Speedy', 'Spicy', 'Steady', 'Stellar', 'Sunny', 'Swift',
  'Tidy', 'Tiny', 'Turbo', 'Velvet', 'Vivid', 'Wacky', 'Witty', 'Zany', 'Zesty', 'Zippy',
]
const NAME_NOUNS = [
  'Alpaca', 'Badger', 'Beaver', 'Bison', 'Bobcat', 'Capybara', 'Cheetah', 'Coyote', 'Crane', 'Cricket',
  'Dingo', 'Dolphin', 'Dragon', 'Eagle', 'Falcon', 'Ferret', 'Finch', 'Fox', 'Gecko', 'Gopher',
  'Griffin', 'Hamster', 'Hedgehog', 'Heron', 'Ibis', 'Iguana', 'Jaguar', 'Koala', 'Lemur', 'Llama',
  'Lobster', 'Lynx', 'Manatee', 'Marmot', 'Meerkat', 'Moose', 'Narwhal', 'Newt', 'Ocelot', 'Octopus',
  'Otter', 'Owl', 'Panda', 'Panther', 'Parrot', 'Pelican', 'Penguin', 'Phoenix', 'Pirate', 'Platypus',
  'Possum', 'Puffin', 'Quokka', 'Rabbit', 'Raven', 'Robin', 'Salmon', 'Beetle', 'Sloth', 'Sparrow',
  'Squid', 'Stork', 'Tapir', 'Tiger', 'Toucan', 'Turtle', 'Walrus', 'Wizard', 'Wombat', 'Yak',
]

function pick<T>(list: readonly T[]): T {
  return list[Math.floor(Math.random() * list.length)]!
}

/** A friendly random name like "SneakyOtter482": about 5 million possibilities. */
export function randomDisplayName(): string {
  const digits = String(Math.floor(Math.random() * 900) + 100)
  return pick(NAME_ADJECTIVES) + pick(NAME_NOUNS) + digits
}

// ---------------------------------------------------------------------------
// Chat: one global, IRC-style channel. Nothing is stored; you see what is said
// from the moment you join (open the panel) until you leave.
// ---------------------------------------------------------------------------

export const CHAT_MESSAGE_MAX_LENGTH = 300

/** At most CHAT_RATE_LIMIT_COUNT messages per CHAT_RATE_LIMIT_WINDOW_SECONDS per user. */
export const CHAT_RATE_LIMIT_COUNT = 5
export const CHAT_RATE_LIMIT_WINDOW_SECONDS = 10

/** A message matching one the same user sent this recently (after normalizing) is rejected. */
export const CHAT_DUPLICATE_WINDOW_SECONDS = 30

/**
 * Spam strikes: each rejected send (rate-limited or duplicate) is a strike. CHAT_SPAM_STRIKES
 * within CHAT_SPAM_STRIKE_WINDOW_SECONDS mutes the user for CHAT_SPAM_MUTE_MINUTES and files
 * an automatic report. Mods and admins are never auto-muted.
 */
export const CHAT_SPAM_STRIKES = 3
export const CHAT_SPAM_STRIKE_WINDOW_SECONDS = 5 * 60
export const CHAT_SPAM_MUTE_MINUTES = 5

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

export const CHAT_ERROR_REASONS = ['not-logged-in', 'banned', 'muted', 'rate-limited', 'duplicate', 'invalid'] as const

/**
 * Badge shown next to a name in chat. `owner` is the site owner (set by the server's
 * OWNER_USER_ID); the others follow the author's role. Ordinary users get none.
 */
export const CHAT_BADGES = ['owner', 'admin', 'mod'] as const
export const ChatBadge = z.enum(CHAT_BADGES)
export type ChatBadge = z.infer<typeof ChatBadge>

// ---------------------------------------------------------------------------
// Reports: Reporting feature for users. Can be both automatic reporting through
// profanity filter on chat messages, or manual chat reporting
// ---------------------------------------------------------------------------

/**
 * POST /api/chat/report: a signed-in user reports a chat message. It goes by message id,
 * like mutes, so user ids never reach clients; the server looks up the author and always
 * files it as a manual (non-automatic) report.
 */
export const ChatReportBody = z.object({
  messageId: z.string().uuid(),
})
export type ChatReportBody = z.infer<typeof ChatReportBody>

export const REPORT_STATUSES = ['open', 'dismissed', 'actioned'] as const
export const ReportStatus = z.enum(REPORT_STATUSES)
export type ReportStatus = z.infer<typeof ReportStatus>

/** GET /api/admin/reports?status=: newest first, a page at a time. */
export const ReportsQuery = z.object({
  status: ReportStatus.default('open'),
  /** Report id to page from (exclusive): pass the last id of the previous page. */
  before: z.string().regex(/^\d+$/).optional(),
})
export type ReportsQuery = z.infer<typeof ReportsQuery>

export const REPORTS_PAGE_SIZE = 50

/** Someone named in the admin panel: email for staff, display name, and moderation state. */
export const AdminUserRef = z.object({
  userId: z.string(),
  email: z.string().nullable(),
  displayName: z.string().nullable(),
})
export type AdminUserRef = z.infer<typeof AdminUserRef>

export const Report = z.object({
  /** bigint in Postgres, so it travels as a string. */
  id: z.string(),
  createdAt: z.string(),
  automatic: z.boolean(),
  description: z.string(),
  /** The reported chat message, as written (uncensored). Null for reports without one. */
  messageText: z.string().nullable(),
  status: ReportStatus,
  /** The reported user. */
  user: AdminUserRef.extend({ role: Role.nullable(), banned: z.boolean() }),
  /** Null for automatic reports. */
  reporter: AdminUserRef.nullable(),
  resolvedBy: AdminUserRef.nullable(),
  resolvedAt: z.string().nullable(),
})
export type Report = z.infer<typeof Report>

export const ReportsResponse = z.object({
  reports: z.array(Report),
  /** Pass as `before` to get the next page; null when there are no more. */
  nextBefore: z.string().nullable(),
})
export type ReportsResponse = z.infer<typeof ReportsResponse>

/**
 * POST /api/admin/reports/:id/resolve. `mute` and `ban` act on the reported user first;
 * a ban also closes that user's other open reports.
 */
export const ResolveReportBody = z.discriminatedUnion('action', [
  z.object({ action: z.literal('dismiss') }),
  z.object({ action: z.literal('mute'), minutes: z.number().int().min(1).max(CHAT_MUTE_MAX_MINUTES) }),
  z.object({ action: z.literal('ban'), revertPixels: z.boolean().default(false) }),
])
export type ResolveReportBody = z.input<typeof ResolveReportBody>

// ---------------------------------------------------------------------------
// User management (admin panel): look people up, ban/unban, mute, change roles.
// ---------------------------------------------------------------------------

/** GET /api/admin/users?q=: matches email or display name, case-insensitively. */
export const UserSearchQuery = z.object({
  q: z.string().trim().min(2, 'Type at least 2 characters.').max(100),
})
export type UserSearchQuery = z.infer<typeof UserSearchQuery>

export const USER_SEARCH_LIMIT = 20

export const AdminUser = AdminUserRef.extend({
  role: Role,
  banned: z.boolean(),
  /** The site owner (OWNER_USER_ID): can't be banned, demoted or muted. */
  isOwner: z.boolean(),
  /** Unix ms when their chat mute ends; null if not muted. */
  mutedUntil: z.number().nullable(),
  openReports: z.number(),
})
export type AdminUser = z.infer<typeof AdminUser>

export const UserSearchResponse = z.object({
  users: z.array(AdminUser),
})
export type UserSearchResponse = z.infer<typeof UserSearchResponse>

/** POST /api/admin/users/:id/ban. */
export const BanBody = z.object({
  /** Also put back what was under each pixel of theirs that's still showing. */
  revertPixels: z.boolean().default(false),
})
export type BanBody = z.input<typeof BanBody>

/** PUT /api/admin/users/:id/role. Only the owner may grant or remove admin. */
export const RoleBody = z.object({
  role: Role,
})
export type RoleBody = z.infer<typeof RoleBody>

/** POST /api/admin/users/:id/mute. */
export const UserMuteBody = z.object({
  minutes: z.number().int().min(1).max(CHAT_MUTE_MAX_MINUTES),
})
export type UserMuteBody = z.infer<typeof UserMuteBody>

/** Result of a ban or a revert: how many of the user's pixels were put back. */
export const ModerationResponse = z.object({
  ok: z.boolean(),
  /** Present when pixels were reverted. */
  revertedPixels: z.number().optional(),
  user: AdminUser.optional(),
})
export type ModerationResponse = z.infer<typeof ModerationResponse>

// ---------------------------------------------------------------------------
// Moderation log: every staff action, newest first. Read-only in the admin panel.
// ---------------------------------------------------------------------------

export const MOD_ACTION_TYPES = [
  'mute',
  'unmute',
  'delete-message',
  'ban',
  'unban',
  'revert-pixels',
  'role',
  'fill',
  'resize',
  'announce',
  'clear-announcement',
  'resolve-report',
  'wipe-leaderboard',
] as const
export const ModActionType = z.enum(MOD_ACTION_TYPES)
export type ModActionType = z.infer<typeof ModActionType>

export const ModActionsQuery = z.object({
  before: z.string().regex(/^\d+$/).optional(),
})
export type ModActionsQuery = z.infer<typeof ModActionsQuery>

export const MOD_ACTIONS_PAGE_SIZE = 50

export const ModAction = z.object({
  id: z.string(),
  createdAt: z.string(),
  action: ModActionType,
  /** Null if the staff member's profile was deleted. */
  actor: AdminUserRef.nullable(),
  target: AdminUserRef.nullable(),
  /** Action-specific: { minutes }, { role, from }, { x1, y1, x2, y2, color }, ... */
  details: z.record(z.unknown()),
})
export type ModAction = z.infer<typeof ModAction>

export const ModActionsResponse = z.object({
  actions: z.array(ModAction),
  nextBefore: z.string().nullable(),
})
export type ModActionsResponse = z.infer<typeof ModActionsResponse>


// ---------------------------------------------------------------------------
// WebSocket messages (client -> server)
// ---------------------------------------------------------------------------

export const ClientMessage = z.discriminatedUnion('type', [
  z.object({ type: z.literal('chat-join') }),
  z.object({ type: z.literal('chat-leave') }),
  z.object({
    type: z.literal('chat-send'),
    text: cleanString(CHAT_MESSAGE_MAX_LENGTH * 4).pipe(z.string().min(1).max(CHAT_MESSAGE_MAX_LENGTH)),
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
    /**
     * Sent just before the server closes this socket because its user was banned: their
     * sessions are already gone, so the page should show itself signed out.
     */
    type: z.literal('kicked'),
  }),
  z.object({
    /** Someone said something. Carries their public name only, no id or email. */
    type: z.literal('chat-message'),
    id: z.string(),
    name: z.string(),
    /** Absent for ordinary users. */
    badge: ChatBadge.optional(),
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

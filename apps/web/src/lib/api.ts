import {
  CANVAS_HEIGHT_HEADER,
  CANVAS_WIDTH_HEADER,
  type CanvasSize,
  type ResizeBody,
} from '@utplace/shared'
import type {
  AnnounceBody,
  BanBody,
  ChatDeleteBody,
  ChatMuteBody,
  ChatReportBody,
  DisplayNameBody,
  DisplayNameResponse,
  ExchangeBody,
  LeaderboardResponse,
  LeaderboardWindow,
  MeResponse,
  ModActionsResponse,
  ModerationResponse,
  OnlineResponse,
  PublicOnlineResponse,
  PlacePixelBody,
  PixelInfoResponse,
  PlacePixelResponse,
  RegionBody,
  RegionResponse,
  ReportStatus,
  ReportsResponse,
  ResolveReportBody,
  Role,
  SuspiciousResponse,
  UserSearchResponse,
} from '@utplace/shared'

/** Thin typed wrappers around the server's HTTP API. All calls are same-origin (Vite proxies them). */

async function json<T>(res: Response): Promise<T> {
  if (!res.ok) {
    const body = await res.json().catch(() => ({}))
    throw Object.assign(new Error(body.error ?? res.statusText), { status: res.status, body })
  }
  return res.json() as Promise<T>
}

/** The board: raw bytes (4 bits per pixel, two pixels per byte, high nibble first) and its size. */
export type CanvasData = CanvasSize & { data: Uint8Array }

export interface CanvasReplayEvent {
  type: 'pixel' | 'region' | 'resize'
  at: string
  x?: number; y?: number
  x1?: number; y1?: number; x2?: number; y2?: number
  color?: number
  width?: number; height?: number
}

export interface CanvasReplay {
  width: number
  height: number
  state: string
  events: CanvasReplayEvent[]
  earliestEventAt: string | null
  incomplete: boolean
}

export async function getCanvasReplay(start: string, end: string): Promise<CanvasReplay> {
  const query = new URLSearchParams({ start, end })
  return json(await fetch(`/api/canvas/history?${query}`))
}

export async function getCanvas(): Promise<CanvasData> {
  const res = await fetch('/api/canvas')
  if (!res.ok) throw new Error(`GET /api/canvas → ${res.status}`)
  const width = Number(res.headers.get(CANVAS_WIDTH_HEADER))
  const height = Number(res.headers.get(CANVAS_HEIGHT_HEADER))
  if (!(width > 0 && height > 0)) throw new Error('GET /api/canvas: missing canvas size headers')
  return { width, height, data: new Uint8Array(await res.arrayBuffer()) }
}

/** Admin only: resize the canvas (art stays anchored top-left). */
export async function resizeCanvas(body: ResizeBody): Promise<{ ok: boolean } & CanvasSize> {
  return json(
    await fetch('/api/admin/resize', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }),
  )
}

export async function placePixel(body: PlacePixelBody): Promise<PlacePixelResponse> {
  return json(
    await fetch('/api/pixel', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }),
  )
}

/** Admin only: fill a rectangle (inclusive corners) with one color. */
export async function fillRegion(body: RegionBody): Promise<RegionResponse> {
  return json(
    await fetch('/api/admin/region', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }),
  )
}

/** Admin only: show a banner to every user (replaces any current one). */
export async function announce(body: AnnounceBody): Promise<{ ok: boolean }> {
  return json(
    await fetch('/api/admin/announce', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }),
  )
}

/** Admin only: take the current announcement down for everyone. */
export async function clearAnnouncement(): Promise<{ ok: boolean }> {
  return json(await fetch('/api/admin/announce', { method: 'DELETE' }))
}

/** Admin only: the latest placements and region fills at (x, y), newest first. */
export async function getPixelInfo(x: number, y: number): Promise<PixelInfoResponse> {
  return json(await fetch(`/api/admin/pixel?x=${x}&y=${y}`))
}

/** Public: names of who's online (no emails). */
export async function getPublicOnline(): Promise<PublicOnlineResponse> {
  return json(await fetch('/api/online'))
}

/** Top placers for a window, plus your own rank when signed in. */
export async function getLeaderboard(window: LeaderboardWindow): Promise<LeaderboardResponse> {
  return json(await fetch(`/api/leaderboard?window=${window}`))
}

/** Admin only: reset every leaderboard window. */
export async function wipeLeaderboard(): Promise<{ ok: boolean }> {
  return json(await fetch('/api/admin/leaderboard', { method: 'DELETE' }))
}

/** Admin only: who's connected right now. */
export async function getOnline(): Promise<OnlineResponse> {
  return json(await fetch('/api/admin/online'))
}

/** Admin only: accounts with bot-like timing or sharing a network, over the last `days`. */
export async function getSuspicious(days: number): Promise<SuspiciousResponse> {
  return json(await fetch(`/api/admin/suspicious?days=${days}`))
}

function post<T>(url: string, body: unknown = {}, method = 'POST'): Promise<T> {
  return fetch(url, {
    method,
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  }).then((res) => json<T>(res))
}

/** Admin only: find users by email or display name. */
export async function searchUsers(q: string): Promise<UserSearchResponse> {
  return json(await fetch(`/api/admin/users?${new URLSearchParams({ q })}`))
}

const userUrl = (userId: string, action: string) => `/api/admin/users/${encodeURIComponent(userId)}/${action}`

/** Admin only: ban (logs them out everywhere), optionally reverting their pixels. */
export function banUser(userId: string, body: BanBody): Promise<ModerationResponse> {
  return post(userUrl(userId, 'ban'), body)
}

export function unbanUser(userId: string): Promise<ModerationResponse> {
  return post(userUrl(userId, 'unban'))
}

export function setUserRole(userId: string, role: Role): Promise<ModerationResponse> {
  return post(userUrl(userId, 'role'), { role }, 'PUT')
}

export function muteUser(userId: string, minutes: number): Promise<ModerationResponse> {
  return post(userUrl(userId, 'mute'), { minutes })
}

export function unmuteUser(userId: string): Promise<ModerationResponse> {
  return post(userUrl(userId, 'unmute'))
}

/** Admin only: put back what was under each of the user's pixels still showing. */
export function revertUserPixels(userId: string): Promise<ModerationResponse> {
  return post(userUrl(userId, 'revert-pixels'))
}

/** Admin only: the report queue, newest first. */
export async function getReports(status: ReportStatus, before?: string): Promise<ReportsResponse> {
  const query = new URLSearchParams({ status, ...(before && { before }) })
  return json(await fetch(`/api/admin/reports?${query}`))
}

export function resolveReport(reportId: string, body: ResolveReportBody): Promise<ModerationResponse> {
  return post(`/api/admin/reports/${encodeURIComponent(reportId)}/resolve`, body)
}

/** Admin only: the moderation log, newest first. */
export async function getModActions(before?: string): Promise<ModActionsResponse> {
  const query = new URLSearchParams(before ? { before } : {})
  return json(await fetch(`/api/admin/mod-actions?${query}`))
}

/** Mods and admins: remove a chat message for everyone. */
export async function deleteChatMessage(body: ChatDeleteBody): Promise<{ ok: boolean }> {
  return json(
    await fetch('/api/mod/chat/delete', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }),
  )
}

/** Mods and admins: mute the author of a chat message (also removes the message). */
export async function muteChatAuthor(body: ChatMuteBody): Promise<{ ok: boolean }> {
  return json(
    await fetch('/api/mod/chat/mute', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }),
  )
}

/** Signed-in users: report a chat message's author to the moderators. */
export async function reportChatMessage(body: ChatReportBody): Promise<{ ok: boolean }> {
  return json(
    await fetch('/api/chat/report', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }),
  )
}

/** Change (or clear, with '') the name others see. */
export async function setDisplayName(body: DisplayNameBody): Promise<DisplayNameResponse> {
  return json(
    await fetch('/api/me/display-name', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }),
  )
}

export async function getMe(): Promise<MeResponse> {
  return json(await fetch('/api/me'))
}

/** Swap a Supabase access token for the server's session cookie. */
export async function exchange(accessToken: string): Promise<{ ok: boolean }> {
  const body: ExchangeBody = { accessToken }
  return json(
    await fetch('/auth/exchange', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }),
  )
}

export async function logout(): Promise<void> {
  await fetch('/auth/logout', { method: 'POST' })
}

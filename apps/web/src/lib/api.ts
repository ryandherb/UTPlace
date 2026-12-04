import {
  CANVAS_HEIGHT_HEADER,
  CANVAS_WIDTH_HEADER,
  type CanvasSize,
  type ResizeBody,
} from '@utplace/shared'
import type {
  AnnounceBody,
  ChatDeleteBody,
  ChatMuteBody,
  ChatReportBody,
  DisplayNameBody,
  DisplayNameResponse,
  ExchangeBody,
  MeResponse,
  OnlineResponse,
  PublicOnlineResponse,
  PlacePixelBody,
  PixelInfoResponse,
  PlacePixelResponse,
  RegionBody,
  RegionResponse,
  SuspiciousResponse,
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

/** Admin only: who's connected right now. */
export async function getOnline(): Promise<OnlineResponse> {
  return json(await fetch('/api/admin/online'))
}

/** Admin only: accounts with bot-like timing or sharing a network, over the last `days`. */
export async function getSuspicious(days: number): Promise<SuspiciousResponse> {
  return json(await fetch(`/api/admin/suspicious?days=${days}`))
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

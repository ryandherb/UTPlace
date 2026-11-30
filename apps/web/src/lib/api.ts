import type { MeResponse, PlacePixelBody, PlacePixelResponse } from '@utplace/shared'

/** Thin typed wrappers around the server's HTTP API. All calls are same-origin (Vite proxies them). */

async function json<T>(res: Response): Promise<T> {
  if (!res.ok) {
    const body = await res.json().catch(() => ({}))
    throw Object.assign(new Error(body.error ?? res.statusText), { status: res.status, body })
  }
  return res.json() as Promise<T>
}

/** Raw canvas bytes: 4 bits per pixel, two pixels per byte, high nibble first. */
export async function getCanvas(): Promise<Uint8Array> {
  const res = await fetch('/api/canvas')
  if (!res.ok) throw new Error(`GET /api/canvas → ${res.status}`)
  return new Uint8Array(await res.arrayBuffer())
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

export async function getMe(): Promise<MeResponse> {
  return json(await fetch('/api/me'))
}

export async function requestLink(email: string): Promise<{ ok: boolean }> {
  return json(
    await fetch('/auth/request-link', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email }),
    }),
  )
}

export async function logout(): Promise<void> {
  await fetch('/auth/logout', { method: 'POST' })
}

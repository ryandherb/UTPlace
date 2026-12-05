/**
 * Shareable view links: `?x=&y=&zoom=` names the board pixel at the centre of the view
 * and the zoom level. Kept in the address bar as the user pans and zooms.
 */
export interface ViewSpot {
  x: number
  y: number
  zoom: number
}

/** The spot in the current URL, or null if it has none (or a malformed one). `zoom` defaults to 1. */
export function readViewSpot(): ViewSpot | null {
  const params = new URLSearchParams(window.location.search)
  const x = Number(params.get('x'))
  const y = Number(params.get('y'))
  if (!params.has('x') || !params.has('y') || !Number.isFinite(x) || !Number.isFinite(y)) return null
  const zoom = params.has('zoom') ? Number(params.get('zoom')) : 1
  return { x: Math.floor(x), y: Math.floor(y), zoom: Number.isFinite(zoom) && zoom > 0 ? zoom : 1 }
}

/** The current URL with `spot` in its query, other params and the hash kept. */
export function viewSpotUrl(spot: ViewSpot): string {
  const url = new URL(window.location.href)
  url.searchParams.set('x', String(spot.x))
  url.searchParams.set('y', String(spot.y))
  url.searchParams.set('zoom', String(Math.round(spot.zoom * 100) / 100))
  return url.toString()
}

/**
 * Put `spot` in the address bar without adding a history entry. Keeps the router's
 * history state, so React Router's location bookkeeping is left alone.
 */
export function writeViewSpot(spot: ViewSpot) {
  const next = viewSpotUrl(spot)
  if (next !== window.location.href) window.history.replaceState(window.history.state, '', next)
}

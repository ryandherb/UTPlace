import { useEffect, useImperativeHandle, useLayoutEffect, useRef, useState, type Ref } from 'react'
import { PALETTE } from '@utplace/shared'
import type { CanvasData } from '../lib/api.ts'
import { readViewSpot, viewSpotUrl, writeViewSpot, type ViewSpot } from '../lib/viewUrl.ts'

/** Imperative handle exposed via `ref` for painting live updates. */
export interface CanvasHandle {
  /** Paint one board pixel without redrawing the whole canvas. */
  paintPixel: (x: number, y: number, color: number) => void
  /** Paint a rectangle (inclusive corners, any order) in one color. */
  paintRegion: (x1: number, y1: number, x2: number, y2: number, color: number) => void
}

/** The board pixel under the cursor, plus the cursor's viewport position (for placing a tooltip). */
export interface HoverPixel {
  x: number
  y: number
  clientX: number
  clientY: number
}

interface Props {
  ref?: Ref<CanvasHandle>
  /** The board from GET /api/canvas, or null while loading. */
  canvas: CanvasData | null
  /** Called with the board coordinates the user clicked. */
  onPixelClick: (x: number, y: number) => void
  /** Called as the cursor moves over the board; null when it leaves, drags, or is off the board. */
  onHoverPixel?: (hover: HoverPixel | null) => void
  /** Disable placing pixels when this view is used for a replay preview. */
  interactive?: boolean
  /**
   * Open at the `?x=&y=&zoom=` spot in the URL, keep it updated as the user pans and zooms,
   * and show a "Copy link" button. For the main board only.
   */
  syncUrl?: boolean
}

/**
 * Draws the board.
 *
 * The <canvas> element is exactly width x height pixels (1 canvas px = 1 board pixel);
 * CSS scales it up with `image-rendering: pixelated` so it stays crisp.
 * Wheel or a two-finger pinch zooms, and dragging pans, via a CSS transform on a wrapper div.
 */
export function CanvasView({ ref: handleRef, canvas, onPixelClick, onHoverPixel, interactive = true, syncUrl = false }: Props) {
  // Before the first load, a 1x1 placeholder; nothing is drawn or clickable until data arrives.
  const width = canvas?.width ?? 1
  const height = canvas?.height ?? 1
  const ref = useRef<HTMLCanvasElement>(null)
  const wrapRef = useRef<HTMLDivElement>(null)
  const boardRef = useRef<HTMLDivElement>(null)
  const [view, setView] = useState(INITIAL_VIEW)
  // The URL's spot is applied once, on the first load that has real dimensions.
  const urlApplied = useRef(false)
  const [copied, setCopied] = useState<'ok' | 'failed' | null>(null)
  const [dragging, setDragging] = useState(false)
  // Active pointer drag; `moved` flips once it passes DRAG_THRESHOLD so the trailing click is ignored.
  const drag = useRef<{ id: number; startX: number; startY: number; lastX: number; lastY: number; moved: boolean } | null>(null)
  const suppressClick = useRef(false)
  // Every pointer currently down on the board, for pinch zoom.
  const pointers = useRef(new Map<number, { x: number; y: number }>())
  // Active two-finger pinch: the two pointer ids and their last spread and midpoint.
  const pinch = useRef<{ a: number; b: number; dist: number; midX: number; midY: number } | null>(null)
  // Board pixel under the cursor, drawn as an outline so the user sees where they'll paint.
  const [hovered, setHovered] = useState<{ x: number; y: number } | null>(null)
  // The board's untransformed position in the wrapper and its CSS width, for placing the hover box.
  // Kept in state (measured on resize) because render may not read refs.
  const [boardLayout, setBoardLayout] = useState({ left: 0, top: 0, size: 0 })

  useLayoutEffect(() => {
    const wrap = wrapRef.current
    const board = boardRef.current
    const el = ref.current
    if (!wrap || !board || !el) return
    const measureBoard = () => {
      const next = { left: board.offsetLeft, top: board.offsetTop, size: el.clientWidth }
      setBoardLayout(prev => (prev.left === next.left && prev.top === next.top && prev.size === next.size ? prev : next))
    }
    measureBoard()
    const observer = new ResizeObserver(measureBoard)
    observer.observe(wrap)
    observer.observe(el)
    return () => observer.disconnect()
  }, [])

  useEffect(() => {
    const ctx = ref.current?.getContext('2d')
    if (!ctx || !canvas) return
    const { data, width: cw, height: ch } = canvas

    const RGB = PALETTE.map(h => [
      parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16),
    ])

    const img = ctx.createImageData(cw, ch);

    for (let i = 0; i < cw * ch; i++) {
      const byte = data[i >> 1] ?? 0;
      const color = i % 2 === 0 ? byte >> 4 : byte & 0x0f;
      const [r, g, b] = RGB[color];
      const o = i * 4;

      img.data[o] = r;
      img.data[o + 1] = g;
      img.data[o + 2] = b;
      img.data[o + 3] = 255;
    }
    ctx.putImageData(img, 0, 0);
  }, [canvas])

  // Jump to the shared spot before the first paint, so the board doesn't flash at the default view.
  useLayoutEffect(() => {
    if (!syncUrl || !canvas || urlApplied.current) return
    urlApplied.current = true
    const spot = readViewSpot()
    const geo = measure(wrapRef.current, boardRef.current, ref.current, canvas.width)
    if (!spot || !geo) return
    const zoom = clamp(spot.zoom, MIN_ZOOM, MAX_ZOOM)
    const x = clamp(spot.x, 0, canvas.width - 1)
    const y = clamp(spot.y, 0, canvas.height - 1)
    const cell = geo.base * zoom
    setView({ zoom, x: geo.centerX - (x + 0.5) * cell, y: geo.centerY - (y + 0.5) * cell })
  }, [syncUrl, canvas])

  // Mirror the view into the URL, debounced: browsers throttle replaceState (Safari throws past 100 per 10 s).
  useEffect(() => {
    if (!syncUrl || !canvas || view === INITIAL_VIEW) return
    const t = setTimeout(() => {
      const geo = measure(wrapRef.current, boardRef.current, ref.current, canvas.width)
      if (geo) writeViewSpot(centerSpot(geo, view, canvas.width, canvas.height))
    }, URL_WRITE_DELAY)
    return () => clearTimeout(t)
  }, [syncUrl, canvas, view])

  useEffect(() => {
    if (!copied) return
    const t = setTimeout(() => setCopied(null), 2000)
    return () => clearTimeout(t)
  }, [copied])

  async function copyLink() {
    const geo = measure(wrapRef.current, boardRef.current, ref.current, width)
    if (!geo || !canvas) return
    const spot = centerSpot(geo, view, width, height)
    const url = viewSpotUrl(spot)
    writeViewSpot(spot)
    try {
      await navigator.clipboard.writeText(url)
      setCopied('ok')
    } catch {
      // No clipboard access (insecure origin or denied); the address bar has the link now.
      setCopied('failed')
    }
  }

  useImperativeHandle(
    handleRef,
    () => ({
      paintPixel(x, y, color) {
        const ctx = ref.current?.getContext('2d')
        const fill = PALETTE[color]
        if (!ctx || fill === undefined) return
        if (x < 0 || y < 0 || x >= width || y >= height) return
        ctx.fillStyle = fill
        ctx.fillRect(x, y, 1, 1)
      },
      paintRegion(x1, y1, x2, y2, color) {
        const ctx = ref.current?.getContext('2d')
        const fill = PALETTE[color]
        if (!ctx || fill === undefined) return
        const left = Math.max(0, Math.min(x1, x2))
        const top = Math.max(0, Math.min(y1, y2))
        const right = Math.min(width - 1, Math.max(x1, x2))
        const bottom = Math.min(height - 1, Math.max(y1, y2))
        if (left > right || top > bottom) return
        ctx.fillStyle = fill
        ctx.fillRect(left, top, right - left + 1, bottom - top + 1)
      },
    }),
    [width, height],
  )

  useEffect(() => {
    const wrap = wrapRef.current
    if (!wrap) return
    function onWheel(e: WheelEvent) {
      e.preventDefault()
      const rect = boardRef.current?.getBoundingClientRect()
      if (!rect) return
      setView(v => {
        const zoom = clamp(v.zoom * Math.exp(-e.deltaY * ZOOM_SPEED), MIN_ZOOM, MAX_ZOOM)
        const k = 1 - zoom / v.zoom
        return { zoom, x: v.x + (e.clientX - rect.left) * k, y: v.y + (e.clientY - rect.top) * k }
      })
    }
    // iOS Safari can still zoom the whole page on a pinch despite touch-action; stop it.
    const stopGesture = (e: Event) => e.preventDefault()
    wrap.addEventListener('wheel', onWheel, { passive: false })
    wrap.addEventListener('gesturestart', stopGesture)
    wrap.addEventListener('gesturechange', stopGesture)
    return () => {
      wrap.removeEventListener('wheel', onWheel)
      wrap.removeEventListener('gesturestart', stopGesture)
      wrap.removeEventListener('gesturechange', stopGesture)
    }
  }, [])

  function handlePointerDown(e: React.PointerEvent<HTMLDivElement>) {
    if (e.button !== 0) return
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY })
    if (pointers.current.size === 2 && !pinch.current) {
      // A second finger turns the gesture into a pinch; it never ends in a tap.
      const [[a, pa], [b, pb]] = [...pointers.current]
      pinch.current = { a, b, dist: Math.hypot(pa.x - pb.x, pa.y - pb.y), midX: (pa.x + pb.x) / 2, midY: (pa.y + pb.y) / 2 }
      drag.current = null
      setDragging(false)
      suppressClick.current = true
      for (const id of [a, b]) {
        try { e.currentTarget.setPointerCapture(id) } catch { /* pointer already gone */ }
      }
      clearHover()
      return
    }
    if (drag.current || pinch.current) return
    drag.current = { id: e.pointerId, startX: e.clientX, startY: e.clientY, lastX: e.clientX, lastY: e.clientY, moved: false }
    suppressClick.current = false
  }

  /** Zoom by the change in finger spread around the midpoint, and pan with the midpoint. */
  function movePinch() {
    const p = pinch.current
    const pa = p && pointers.current.get(p.a)
    const pb = p && pointers.current.get(p.b)
    const wrap = wrapRef.current
    const board = boardRef.current
    if (!p || !pa || !pb || !wrap || !board) return
    const dist = Math.hypot(pa.x - pb.x, pa.y - pb.y)
    const midX = (pa.x + pb.x) / 2
    const midY = (pa.y + pb.y) / 2
    const factor = p.dist > 0 && dist > 0 ? dist / p.dist : 1
    // The board's untransformed top-left in viewport px; view.x/y are offsets from it.
    const wrapRect = wrap.getBoundingClientRect()
    const originX = wrapRect.left + wrap.clientLeft + board.offsetLeft
    const originY = wrapRect.top + wrap.clientTop + board.offsetTop
    const ax = p.midX - originX
    const ay = p.midY - originY
    const dx = midX - p.midX
    const dy = midY - p.midY
    p.dist = dist
    p.midX = midX
    p.midY = midY
    setView(v => {
      const zoom = clamp(v.zoom * factor, MIN_ZOOM, MAX_ZOOM)
      const k = 1 - zoom / v.zoom
      return { zoom, x: v.x + (ax - v.x) * k + dx, y: v.y + (ay - v.y) * k + dy }
    })
  }

  /** Viewport point -> board pixel, or null if it's off the board. */
  function toBoardCoords(clientX: number, clientY: number): { x: number; y: number } | null {
    const rect = ref.current?.getBoundingClientRect()
    if (!rect || !canvas) return null
    const x = Math.floor(((clientX - rect.left) / rect.width) * width)
    const y = Math.floor(((clientY - rect.top) / rect.height) * height)
    if (x < 0 || y < 0 || x >= width || y >= height) return null
    return { x, y }
  }

  function updateHover(e: React.PointerEvent<HTMLDivElement>) {
    // Touch has no hover; a finger down is a tap or a drag.
    const p = e.pointerType === 'touch' || drag.current?.moved ? null : toBoardCoords(e.clientX, e.clientY)
    setHovered(prev => (prev?.x === p?.x && prev?.y === p?.y ? prev : p))
    onHoverPixel?.(p ? { ...p, clientX: e.clientX, clientY: e.clientY } : null)
  }

  function clearHover() {
    setHovered(null)
    onHoverPixel?.(null)
  }

  function handlePointerMove(e: React.PointerEvent<HTMLDivElement>) {
    if (pointers.current.has(e.pointerId)) pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY })
    if (pinch.current) {
      if (e.pointerId === pinch.current.a || e.pointerId === pinch.current.b) movePinch()
      return
    }
    updateHover(e)
    const d = drag.current
    if (!d || d.id !== e.pointerId) return
    if (!d.moved) {
      if (Math.hypot(e.clientX - d.startX, e.clientY - d.startY) < DRAG_THRESHOLD) return
      d.moved = true
      setDragging(true)
      e.currentTarget.setPointerCapture(e.pointerId)
    }
    const dx = e.clientX - d.lastX
    const dy = e.clientY - d.lastY
    d.lastX = e.clientX
    d.lastY = e.clientY
    setView(v => ({ ...v, x: v.x + dx, y: v.y + dy }))
  }

  function handlePointerUp(e: React.PointerEvent<HTMLDivElement>) {
    pointers.current.delete(e.pointerId)
    const p = pinch.current
    if (p) {
      if (e.pointerId !== p.a && e.pointerId !== p.b) return
      pinch.current = null
      // A finger still down keeps panning, without a jump and without placing a pixel.
      const rest = [...pointers.current][0]
      if (rest) {
        const [id, pos] = rest
        drag.current = { id, startX: pos.x, startY: pos.y, lastX: pos.x, lastY: pos.y, moved: true }
        setDragging(true)
      }
      return
    }
    const d = drag.current
    if (!d || d.id !== e.pointerId) return
    suppressClick.current = d.moved
    drag.current = null
    setDragging(false)
    updateHover(e)
  }

  function handleClick(e: React.MouseEvent<HTMLCanvasElement>) {
    if (suppressClick.current) {
      suppressClick.current = false
      return
    }
    const p = toBoardCoords(e.clientX, e.clientY)
    if (p && interactive) onPixelClick(p.x, p.y)
  }

  // The hover box is drawn in screen space (outside the zoomed layer): browsers round border
  // widths to whole pixels *before* the CSS scale, so a border inside it would grow with zoom.
  const cell = (boardLayout.size / width) * view.zoom
  const hoverBox = interactive && hovered && boardLayout.size
    ? {
        left: boardLayout.left + view.x + hovered.x * cell,
        top: boardLayout.top + view.y + hovered.y * cell,
        width: cell,
        height: cell,
      }
    : null

  return (
    <div
      ref={wrapRef}
      className={dragging ? 'canvas-wrap dragging' : 'canvas-wrap'}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerCancel={handlePointerUp}
      onPointerLeave={clearHover}
    >
      <div
        ref={boardRef}
        className="board-transform"
        style={{ transform: `translate(${view.x}px, ${view.y}px) scale(${view.zoom})` }}
      >
        <canvas
          ref={ref}
          width={width}
          height={height}
          className={interactive ? 'board' : 'board board--preview'}
          onClick={interactive ? handleClick : undefined}
        />
      </div>
      {hoverBox && <div className="pixel-hover" style={hoverBox} />}
      {syncUrl && canvas && (
        <button
          type="button"
          className="header-button copy-link"
          // Keep the click from starting a pan, and the board from showing a hover box under the button.
          onPointerDown={e => e.stopPropagation()}
          onPointerMove={e => e.stopPropagation()}
          onPointerEnter={clearHover}
          onClick={copyLink}
          title="Copy a link to the middle of the current view"
        >
          {copied === 'ok' ? 'Link copied' : copied === 'failed' ? 'Copy from the address bar' : 'Copy link to this spot'}
        </button>
      )}
    </div>
  )
}

const INITIAL_VIEW = { x: 0, y: 0, zoom: 1 }
const URL_WRITE_DELAY = 300
const MIN_ZOOM = 0.5
const MAX_ZOOM = 40
const ZOOM_SPEED = 0.0015
const DRAG_THRESHOLD = 4

/**
 * Layout numbers for converting between the view transform and board pixels:
 * `base` is one board pixel's size in CSS px at zoom 1, and (centerX, centerY) is the
 * middle of the viewport measured from the board's untransformed top-left corner.
 */
interface Geometry {
  base: number
  centerX: number
  centerY: number
}

function measure(
  wrap: HTMLElement | null, board: HTMLElement | null, el: HTMLElement | null, width: number,
): Geometry | null {
  if (!wrap || !board || !el || !el.clientWidth) return null
  return {
    base: el.clientWidth / width,
    centerX: wrap.clientWidth / 2 - board.offsetLeft,
    centerY: wrap.clientHeight / 2 - board.offsetTop,
  }
}

/** The board pixel at the middle of the viewport, plus the zoom. */
function centerSpot(geo: Geometry, view: { x: number; y: number; zoom: number }, width: number, height: number): ViewSpot {
  const cell = geo.base * view.zoom
  return {
    x: clamp(Math.floor((geo.centerX - view.x) / cell), 0, width - 1),
    y: clamp(Math.floor((geo.centerY - view.y) / cell), 0, height - 1),
    zoom: view.zoom,
  }
}

function clamp(n: number, min: number, max: number) {
  return Math.min(max, Math.max(min, n))
}

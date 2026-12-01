import { useEffect, useImperativeHandle, useRef, useState, type Ref } from 'react'
import { CANVAS_HEIGHT, CANVAS_WIDTH, PALETTE } from '@utplace/shared'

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
  /** Raw canvas bytes from GET /api/canvas, or null while loading. */
  data: Uint8Array | null
  /** Called with the board coordinates the user clicked. */
  onPixelClick: (x: number, y: number) => void
  /** Called as the cursor moves over the board; null when it leaves, drags, or is off the board. */
  onHoverPixel?: (hover: HoverPixel | null) => void
}

/**
 * Draws the board.
 *
 * The <canvas> element is exactly CANVAS_WIDTH x CANVAS_HEIGHT pixels (1 canvas px = 1 board pixel);
 * CSS scales it up with `image-rendering: pixelated` so it stays crisp.
 * Wheel zooms toward the cursor and dragging pans, via a CSS transform on a wrapper div.
 */
export function CanvasView({ ref: handleRef, data, onPixelClick, onHoverPixel }: Props) {
  const ref = useRef<HTMLCanvasElement>(null)
  const wrapRef = useRef<HTMLDivElement>(null)
  const boardRef = useRef<HTMLDivElement>(null)
  const [view, setView] = useState({ x: 0, y: 0, zoom: 1 })
  const [dragging, setDragging] = useState(false)
  // Active pointer drag; `moved` flips once it passes DRAG_THRESHOLD so the trailing click is ignored.
  const drag = useRef<{ id: number; startX: number; startY: number; lastX: number; lastY: number; moved: boolean } | null>(null)
  const suppressClick = useRef(false)

  useEffect(() => {
    const ctx = ref.current?.getContext('2d')
    if (!ctx || !data) return

    const RGB = PALETTE.map(h => [
      parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16),
    ])

    const img = ctx.createImageData(CANVAS_WIDTH, CANVAS_HEIGHT);

    for (let i = 0; i < CANVAS_WIDTH * CANVAS_HEIGHT; i++) {
      const byte = data[i >> 1];
      const color = i % 2 === 0 ? byte >> 4 : byte & 0x0f;
      const [r, g, b] = RGB[color];
      const o = i * 4;

      img.data[o] = r;
      img.data[o + 1] = g;
      img.data[o + 2] = b;
      img.data[o + 3] = 255;
    }
    ctx.putImageData(img, 0, 0);
  }, [data])

  useImperativeHandle(
    handleRef,
    () => ({
      paintPixel(x, y, color) {
        const ctx = ref.current?.getContext('2d')
        const fill = PALETTE[color]
        if (!ctx || fill === undefined) return
        if (x < 0 || y < 0 || x >= CANVAS_WIDTH || y >= CANVAS_HEIGHT) return
        ctx.fillStyle = fill
        ctx.fillRect(x, y, 1, 1)
      },
      paintRegion(x1, y1, x2, y2, color) {
        const ctx = ref.current?.getContext('2d')
        const fill = PALETTE[color]
        if (!ctx || fill === undefined) return
        const left = Math.max(0, Math.min(x1, x2))
        const top = Math.max(0, Math.min(y1, y2))
        const right = Math.min(CANVAS_WIDTH - 1, Math.max(x1, x2))
        const bottom = Math.min(CANVAS_HEIGHT - 1, Math.max(y1, y2))
        if (left > right || top > bottom) return
        ctx.fillStyle = fill
        ctx.fillRect(left, top, right - left + 1, bottom - top + 1)
      },
    }),
    [],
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
    wrap.addEventListener('wheel', onWheel, { passive: false })
    return () => wrap.removeEventListener('wheel', onWheel)
  }, [])

  function handlePointerDown(e: React.PointerEvent<HTMLDivElement>) {
    if (e.button !== 0 || drag.current) return
    drag.current = { id: e.pointerId, startX: e.clientX, startY: e.clientY, lastX: e.clientX, lastY: e.clientY, moved: false }
    suppressClick.current = false
  }

  /** Viewport point -> board pixel, or null if it's off the board. */
  function toBoardCoords(clientX: number, clientY: number): { x: number; y: number } | null {
    const rect = ref.current?.getBoundingClientRect()
    if (!rect) return null
    const x = Math.floor(((clientX - rect.left) / rect.width) * CANVAS_WIDTH)
    const y = Math.floor(((clientY - rect.top) / rect.height) * CANVAS_HEIGHT)
    if (x < 0 || y < 0 || x >= CANVAS_WIDTH || y >= CANVAS_HEIGHT) return null
    return { x, y }
  }

  function updateHover(e: React.PointerEvent<HTMLDivElement>) {
    if (!onHoverPixel) return
    // Touch has no hover; a finger down is a tap or a drag.
    if (e.pointerType === 'touch' || drag.current?.moved) {
      onHoverPixel(null)
      return
    }
    const p = toBoardCoords(e.clientX, e.clientY)
    onHoverPixel(p ? { ...p, clientX: e.clientX, clientY: e.clientY } : null)
  }

  function handlePointerMove(e: React.PointerEvent<HTMLDivElement>) {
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
    if (p) onPixelClick(p.x, p.y)
  }

  return (
    <div
      ref={wrapRef}
      className={dragging ? 'canvas-wrap dragging' : 'canvas-wrap'}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerCancel={handlePointerUp}
      onPointerLeave={() => onHoverPixel?.(null)}
    >
      <div
        ref={boardRef}
        className="board-transform"
        style={{ transform: `translate(${view.x}px, ${view.y}px) scale(${view.zoom})` }}
      >
        <canvas
          ref={ref}
          width={CANVAS_WIDTH}
          height={CANVAS_HEIGHT}
          className="board"
          onClick={handleClick}
        />
      </div>
    </div>
  )
}

const MIN_ZOOM = 0.5
const MAX_ZOOM = 40
const ZOOM_SPEED = 0.0015
const DRAG_THRESHOLD = 4

function clamp(n: number, min: number, max: number) {
  return Math.min(max, Math.max(min, n))
}

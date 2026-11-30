import { useEffect, useRef } from 'react'
import { CANVAS_HEIGHT, CANVAS_WIDTH, PALETTE } from '@utplace/shared'

interface Props {
  /** Raw canvas bytes from GET /api/canvas, or null while loading. */
  data: Uint8Array | null
  /** Called with the board coordinates the user clicked. */
  onPixelClick: (x: number, y: number) => void
}

/**
 * Draws the board.
 *
 * The <canvas> element is exactly CANVAS_WIDTH x CANVAS_HEIGHT pixels (1 canvas px = 1 board pixel);
 * CSS scales it up with `image-rendering: pixelated` so it stays crisp.
 */
export function CanvasView({ data, onPixelClick }: Props) {
  const ref = useRef<HTMLCanvasElement>(null)

  useEffect(() => {
    const ctx = ref.current?.getContext('2d')
    if (!ctx || !data) return

    // TODO: decode `data` into pixels and draw them.
    //  1. const img = ctx.createImageData(CANVAS_WIDTH, CANVAS_HEIGHT)
    //  2. For each pixel index i: byte = data[i >> 1]; color = i % 2 === 0 ? byte >> 4 : byte & 0x0f
    //     (Redis BITFIELD stores the first pixel in the HIGH nibble.)
    //  3. Convert PALETTE[color] hex → r,g,b and write into img.data[i*4 .. i*4+3] (alpha = 255)
    //  4. ctx.putImageData(img, 0, 0)
    //  Tip: precompute PALETTE as [r,g,b] arrays once, outside the loop.
    void PALETTE
  }, [data])

  // TODO: export a way to paint a single live pixel without redrawing everything,
  //  e.g. ctx.fillStyle = PALETTE[color]; ctx.fillRect(x, y, 1, 1)
  //  (expose via useImperativeHandle, or pass `liveUpdates` as a prop).

  // TODO: zoom (wheel) and pan (drag). Simplest approach: wrap the canvas in a div and apply
  //  `transform: translate(px, py) scale(zoom)`, then account for it in the click math below.

  function handleClick(e: React.MouseEvent<HTMLCanvasElement>) {
    const rect = e.currentTarget.getBoundingClientRect()
    const x = Math.floor(((e.clientX - rect.left) / rect.width) * CANVAS_WIDTH)
    const y = Math.floor(((e.clientY - rect.top) / rect.height) * CANVAS_HEIGHT)
    onPixelClick(x, y)
  }

  return (
    <div className="canvas-wrap">
      <canvas
        ref={ref}
        width={CANVAS_WIDTH}
        height={CANVAS_HEIGHT}
        className="board"
        onClick={handleClick}
      />
    </div>
  )
}

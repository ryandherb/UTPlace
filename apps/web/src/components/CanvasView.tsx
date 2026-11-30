import { useEffect, useImperativeHandle, useRef, type Ref } from 'react'
import { CANVAS_HEIGHT, CANVAS_WIDTH, PALETTE } from '@utplace/shared'

/** Imperative handle exposed via `ref` for painting live updates. */
export interface CanvasHandle {
  /** Paint one board pixel without redrawing the whole canvas. */
  paintPixel: (x: number, y: number, color: number) => void
}

interface Props {
  ref?: Ref<CanvasHandle>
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
export function CanvasView({ ref: handleRef, data, onPixelClick }: Props) {
  const ref = useRef<HTMLCanvasElement>(null)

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
    }),
    [],
  )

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

import { useEffect, useMemo, useRef, useState } from 'react'
import { GIFEncoder, applyPalette, quantize } from 'gifenc'
import { PALETTE } from '@utplace/shared'
import { getCanvas, getCanvasReplay, type CanvasData, type CanvasReplay, type CanvasReplayEvent } from '../lib/api.ts'
import { CanvasView } from './CanvasView.tsx'

type Status = 'idle' | 'loading' | 'exporting' | 'snapshot'
type Crop = { x: number; y: number; width: number; height: number }

function localDateInput(date: Date) {
  const local = new Date(date.getTime() - date.getTimezoneOffset() * 60_000)
  return local.toISOString().slice(0, 16)
}

function packedSize(width: number, height: number) { return Math.ceil(width * height / 2) }

function readColor(data: Uint8Array, i: number) { return i & 1 ? data[i >> 1] & 15 : data[i >> 1] >> 4 }

function writeColor(data: Uint8Array, i: number, color: number) {
  const j = i >> 1
  data[j] = i & 1 ? (data[j] & 0xf0) | color : (data[j] & 0x0f) | (color << 4)
}

function applyEvent(data: Uint8Array, dimensions: { width: number; height: number }, event: CanvasReplayEvent) {
  if (event.type === 'resize') {
    const width = event.width!, height = event.height!
    const next = new Uint8Array(packedSize(width, height))
    for (let y = 0; y < Math.min(dimensions.height, height); y++) {
      for (let x = 0; x < Math.min(dimensions.width, width); x++) {
        writeColor(next, y * width + x, readColor(data, y * dimensions.width + x))
      }
    }
    dimensions.width = width
    dimensions.height = height
    return next
  }
  if (event.type === 'pixel') {
    if (event.x! < dimensions.width && event.y! < dimensions.height) {
      writeColor(data, event.y! * dimensions.width + event.x!, event.color!)
    }
    return data
  }
  const left = Math.max(0, event.x1!)
  const top = Math.max(0, event.y1!)
  const right = Math.min(dimensions.width - 1, event.x2!)
  const bottom = Math.min(dimensions.height - 1, event.y2!)
  for (let y = top; y <= bottom; y++) {
    for (let x = left; x <= right; x++) writeColor(data, y * dimensions.width + x, event.color!)
  }
  return data
}

function stateAt(replay: CanvasReplay, eventIndex: number): CanvasData {
  const dims = { width: replay.width, height: replay.height }
  let data: Uint8Array<ArrayBufferLike> = Uint8Array.from(atob(replay.state), (c) => c.charCodeAt(0))
  for (let i = 0; i < eventIndex; i++) data = applyEvent(data, dims, replay.events[i])
  return { ...dims, data }
}

function replayBounds(replay: CanvasReplay) {
  return replay.events.reduce((bounds, event) => event.type === 'resize'
    ? { width: Math.max(bounds.width, event.width!), height: Math.max(bounds.height, event.height!) }
    : bounds, { width: replay.width, height: replay.height })
}

function replayDate(value: string) {
  return new Date(value).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })
}

function renderGifFrame(state: CanvasData, crop: Crop, start: Date, end: Date): ImageData {
  const scale = Math.min(1, 480 / crop.width, 480 / crop.height)
  const boardWidth = Math.max(1, Math.round(crop.width * scale))
  const boardHeight = Math.max(1, Math.round(crop.height * scale))
  const output = document.createElement('canvas')
  output.width = Math.max(boardWidth, 260)
  output.height = boardHeight + 38
  const ctx = output.getContext('2d')!
  ctx.fillStyle = '#fff'
  ctx.fillRect(0, 0, output.width, output.height)
  const image = ctx.createImageData(boardWidth, boardHeight)
  const rgb = PALETTE.map((hex) => [
    parseInt(hex.slice(1, 3), 16), parseInt(hex.slice(3, 5), 16), parseInt(hex.slice(5, 7), 16),
  ])
  for (let y = 0; y < boardHeight; y++) {
    for (let x = 0; x < boardWidth; x++) {
      const sourceX = crop.x + Math.floor(x / scale)
      const sourceY = crop.y + Math.floor(y / scale)
      const color = sourceX < state.width && sourceY < state.height
        ? readColor(state.data, sourceY * state.width + sourceX) : 0
      const [r, g, b] = rgb[color]
      const p = (y * boardWidth + x) * 4
      image.data[p] = r; image.data[p + 1] = g; image.data[p + 2] = b; image.data[p + 3] = 255
    }
  }
  ctx.putImageData(image, 0, 0)
  ctx.fillStyle = '#111'
  ctx.font = 'bold 12px system-ui, sans-serif'
  ctx.textBaseline = 'middle'
  ctx.fillText('UTPlace', 8, boardHeight + 13)
  ctx.font = '10px system-ui, sans-serif'
  ctx.fillText(`${replayDate(start.toISOString())} – ${replayDate(end.toISOString())}`, 8, boardHeight + 28)
  return ctx.getImageData(0, 0, output.width, output.height)
}

/** Render the board at `scale` screen pixels per canvas pixel (nearest-neighbour, so it stays crisp). */
async function canvasToPng(state: CanvasData, scale: number): Promise<Blob> {
  const base = document.createElement('canvas')
  base.width = state.width
  base.height = state.height
  const baseCtx = base.getContext('2d')!
  const image = baseCtx.createImageData(state.width, state.height)
  const rgb = PALETTE.map((hex) => [
    parseInt(hex.slice(1, 3), 16), parseInt(hex.slice(3, 5), 16), parseInt(hex.slice(5, 7), 16),
  ])
  for (let i = 0; i < state.width * state.height; i++) {
    const [r, g, b] = rgb[readColor(state.data, i)]
    const p = i * 4
    image.data[p] = r; image.data[p + 1] = g; image.data[p + 2] = b; image.data[p + 3] = 255
  }
  baseCtx.putImageData(image, 0, 0)
  let output = base
  if (scale > 1) {
    output = document.createElement('canvas')
    output.width = state.width * scale
    output.height = state.height * scale
    const ctx = output.getContext('2d')!
    ctx.imageSmoothingEnabled = false
    ctx.drawImage(base, 0, 0, output.width, output.height)
  }
  return new Promise((resolve, reject) => {
    output.toBlob((blob) => blob ? resolve(blob) : reject(new Error('PNG export failed.')), 'image/png')
  })
}

function downloadBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = filename
  link.click()
  window.setTimeout(() => URL.revokeObjectURL(url), 1000)
}

export function HistoryExport({ onClose }: { onClose: () => void }) {
  const now = useMemo(() => new Date(), [])
  const [start, setStart] = useState(() => localDateInput(new Date(now.getTime() - 24 * 60 * 60 * 1000)))
  const [end, setEnd] = useState(() => localDateInput(now))
  const [replay, setReplay] = useState<CanvasReplay | null>(null)
  const [cursor, setCursor] = useState(0)
  const [status, setStatus] = useState<Status>('idle')
  const [error, setError] = useState<string | null>(null)
  const [cropEnabled, setCropEnabled] = useState(false)
  const [crop, setCrop] = useState<Crop>({ x: 0, y: 0, width: 100, height: 100 })
  const [playing, setPlaying] = useState(false)
  const [pngScale, setPngScale] = useState(4)
  const timer = useRef<number | null>(null)
  const preview = useMemo(() => replay ? stateAt(replay, cursor) : null, [replay, cursor])

  useEffect(() => {
    if (!playing || !replay) return
    timer.current = window.setInterval(() => {
      setCursor((index) => {
        if (index >= replay.events.length) { setPlaying(false); return 0 }
        return index + Math.max(1, Math.ceil(replay.events.length / 180))
      })
    }, 50)
    return () => { if (timer.current !== null) window.clearInterval(timer.current) }
  }, [playing, replay])

  async function load() {
    setStatus('loading'); setError(null); setPlaying(false)
    try {
      const result = await getCanvasReplay(new Date(start).toISOString(), new Date(end).toISOString())
      setReplay(result); setCursor(0)
      const bounds = replayBounds(result)
      setCrop({ x: 0, y: 0, width: Math.min(bounds.width, 100), height: Math.min(bounds.height, 100) })
      setCropEnabled(false)
    } catch (err) {
      setError((err as Error).message || 'Could not load canvas history.')
    } finally { setStatus('idle') }
  }

  async function downloadCurrentPng() {
    setStatus('snapshot'); setError(null)
    try {
      const current = await getCanvas()
      const blob = await canvasToPng(current, pngScale)
      const stamp = localDateInput(new Date()).replace(':', '')
      downloadBlob(blob, `utplace-${stamp}.png`)
    } catch (err) {
      setError((err as Error).message || 'Could not download the canvas.')
    } finally { setStatus('idle') }
  }

  function setPreset(hours: number) {
    const presetEnd = new Date()
    setReplay(null)
    setEnd(localDateInput(presetEnd))
    setStart(localDateInput(new Date(presetEnd.getTime() - hours * 60 * 60 * 1000)))
  }

  function setCropField(field: keyof Crop, raw: string) {
    if (!replay) return
    const value = Math.max(0, Math.trunc(Number(raw) || 0))
    const bounds = replayBounds(replay)
    const max = field === 'x' ? bounds.width - 1 : field === 'y' ? bounds.height - 1 : field === 'width' ? bounds.width : bounds.height
    setCrop((old) => ({ ...old, [field]: Math.min(max, value) }))
  }

  async function exportGif() {
    if (!replay || !preview) return
    const bounds = replayBounds(replay)
    const chosen = cropEnabled ? crop : { x: 0, y: 0, ...bounds }
    if (chosen.width < 1 || chosen.height < 1 || chosen.x + chosen.width > bounds.width || chosen.y + chosen.height > bounds.height) {
      setError('The crop must be a non-empty rectangle inside the canvas.'); return
    }
    setStatus('exporting'); setError(null)
    try {
      const from = new Date(start)
      const to = new Date(end)
      const frameCount = Math.min(36, Math.max(2, replay.events.length + 1))
      const encoder = GIFEncoder()
      const dims = { width: replay.width, height: replay.height }
      let data: Uint8Array<ArrayBufferLike> = Uint8Array.from(atob(replay.state), (c) => c.charCodeAt(0))
      let eventIndex = 0
      for (let frame = 0; frame < frameCount; frame++) {
        const timestamp = from.getTime() + (to.getTime() - from.getTime()) * (frame / (frameCount - 1))
        while (eventIndex < replay.events.length && new Date(replay.events[eventIndex].at).getTime() <= timestamp) {
          data = applyEvent(data, dims, replay.events[eventIndex++])
        }
        const image = renderGifFrame({ ...dims, data }, chosen, from, to)
        const palette = quantize(image.data, 256)
        encoder.writeFrame(applyPalette(image.data, palette), image.width, image.height, {
          palette, delay: 100,
          repeat: frame === 0 ? 0 : undefined,
        })
      }
      encoder.finish()
      const bytes = encoder.bytes()
      const binary = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer
      downloadBlob(new Blob([binary], { type: 'image/gif' }),
        `utplace-${from.toISOString().slice(0, 10)}-to-${to.toISOString().slice(0, 10)}.gif`)
    } catch (err) {
      setError((err as Error).message || 'GIF export failed.')
    } finally { setStatus('idle') }
  }

  const maxCursor = replay?.events.length ?? 0
  const currentEvent = replay?.events[Math.max(0, Math.min(maxCursor, cursor) - 1)]
  const startTime = new Date(start)
  const endTime = new Date(end)

  return (
    <div className="history-backdrop" role="presentation" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose() }}>
      <section className="history-panel" role="dialog" aria-modal="true" aria-labelledby="history-title">
        <header className="history-header">
          <div><h2 id="history-title">Canvas history</h2><p>Download the board as it is now, or preview a past range and download it as a GIF.</p></div>
          <button type="button" className="history-close" onClick={onClose} aria-label="Close history">×</button>
        </header>
        <div className="history-content">
          <div className="history-snapshot">
            <div><strong>Current canvas</strong><span>Save a PNG of the board right now.</span></div>
            <label>Scale <select value={pngScale} onChange={(e) => setPngScale(Number(e.target.value))}>
              {[1, 4, 8, 16].map((n) => <option key={n} value={n}>{n}×</option>)}
            </select></label>
            <button type="button" className="history-download" onClick={downloadCurrentPng} disabled={status !== 'idle'}>{status === 'snapshot' ? 'Saving…' : 'Download PNG'}</button>
          </div>
          <div className="history-fields">
            <label>From <input type="datetime-local" value={start} onChange={(e) => { setReplay(null); setStart(e.target.value) }} /></label>
            <label>To <input type="datetime-local" value={end} onChange={(e) => { setReplay(null); setEnd(e.target.value) }} /></label>
            <button type="button" onClick={load} disabled={status !== 'idle' || !start || !end}>{status === 'loading' ? 'Loading…' : 'Load replay'}</button>
          </div>
          <div className="history-presets" aria-label="Quick time ranges">
            {[['1 hour', 1], ['6 hours', 6], ['24 hours', 24], ['7 days', 168]].map(([label, hours]) => (
              <button key={label} type="button" onClick={() => setPreset(Number(hours))}>{label}</button>
            ))}
          </div>
          <p className="history-note">Choose a past range up to 7 days. Replays can be incomplete if an event failed to save or the canvas was resized before resize history was added.</p>
          {error && <p className="history-error" role="alert">{error}</p>}
          {replay && preview && <>
            <div className="history-preview"><CanvasView canvas={preview} onPixelClick={() => {}} interactive={false} /></div>
            <div className="history-controls">
              <button type="button" onClick={() => setPlaying((p) => !p)} disabled={!maxCursor}>{playing ? 'Pause' : 'Play'}</button>
              <input aria-label="Replay position" type="range" min={0} max={maxCursor} value={Math.min(cursor, maxCursor)} onChange={(e) => { setPlaying(false); setCursor(Number(e.target.value)) }} />
              <span>{currentEvent ? replayDate(currentEvent.at) : replayDate(startTime.toISOString())}</span>
            </div>
            <div className="history-export">
              <label className="history-check"><input type="checkbox" checked={cropEnabled} onChange={(e) => setCropEnabled(e.target.checked)} /> Export a crop</label>
              {cropEnabled && <div className="history-crop-fields">{(['x', 'y', 'width', 'height'] as const).map((field) => <label key={field}>{field}<input type="number" min={field === 'width' || field === 'height' ? 1 : 0} value={crop[field]} onChange={(e) => setCropField(field, e.target.value)} /></label>)}</div>}
              <button type="button" className="history-download" onClick={exportGif} disabled={status !== 'idle'}>{status === 'exporting' ? 'Creating GIF…' : 'Download GIF'}</button>
              <small>GIF label: UTPlace · {replayDate(startTime.toISOString())} – {replayDate(endTime.toISOString())}</small>
            </div>
          </>}
        </div>
      </section>
    </div>
  )
}

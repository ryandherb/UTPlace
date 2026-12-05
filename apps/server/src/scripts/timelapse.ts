/**
 * Render one day of the canvas as a 1080×1920 (9:16) MP4, ready to upload as an Instagram Reel
 * or Story. Reads Postgres directly (snapshots + pixel/region/resize events), so it isn't bound
 * by the History API's event caps, and never touches Redis or the live canvas.
 *
 *   npm run timelapse -w @utplace/server -- --date 2026-12-05
 *   npm run timelapse -w @utplace/server -- --date 2026-12-05 --seconds 20 --out /srv/timelapses/
 *   npm run timelapse -w @utplace/server -- --start 2026-12-05T18:00:00Z --end 2026-12-05T22:00:00Z
 *
 * Options: --tz (default America/Chicago) decides where "the day" starts and ends and the clock
 * shown in the video. --seconds (default 30) is the playback length before the final frame is
 * held for --hold seconds (default 2). --fps defaults to 30. Requires ffmpeg on PATH.
 *
 * Frames are spaced evenly by event count rather than wall-clock time, so quiet overnight hours
 * don't turn into seconds of static footage.
 */
import { spawn, spawnSync } from 'node:child_process'
import { mkdirSync, statSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { parseArgs } from 'node:util'
import { DEFAULT_CANVAS_HEIGHT, DEFAULT_CANVAS_WIDTH, PALETTE } from '@utplace/shared'
import { getCanvasReplay, paintRegion, readColor, sql, writeColor, type ReplayEvent } from '../db.ts'

const { values } = parseArgs({
  options: {
    date: { type: 'string' },
    tz: { type: 'string', default: 'America/Chicago' },
    start: { type: 'string' },
    end: { type: 'string' },
    seconds: { type: 'string', default: '30' },
    hold: { type: 'string', default: '2' },
    fps: { type: 'string', default: '30' },
    out: { type: 'string' },
  },
})

function fail(message: string): never {
  console.error(message)
  process.exit(1)
}

const tz = values.tz
try {
  new Intl.DateTimeFormat('en-US', { timeZone: tz })
} catch {
  fail(`--tz is not a valid time zone: ${tz}`)
}

const seconds = Number(values.seconds)
const hold = Number(values.hold)
const fps = Number(values.fps)
if (!(seconds > 0) || !(hold >= 0) || !(fps > 0 && fps <= 60)) {
  fail('--seconds must be > 0, --hold >= 0 and --fps between 1 and 60')
}

// ---------------------------------------------------------------------------
// Time window
// ---------------------------------------------------------------------------

/** Milliseconds `tz` is ahead of UTC at instant `at`. */
function tzOffset(at: Date): number {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-US', {
      timeZone: tz, hourCycle: 'h23',
      year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric',
    }).formatToParts(at).map((p) => [p.type, p.value]),
  )
  const wall = Date.UTC(+parts.year, +parts.month - 1, +parts.day, +parts.hour, +parts.minute, +parts.second)
  return wall - Math.floor(at.getTime() / 1000) * 1000
}

/** The instant local midnight starts on calendar day y-m-d in `tz`. */
function localMidnight(y: number, m: number, d: number): Date {
  const guess = Date.UTC(y, m - 1, d)
  let at = guess - tzOffset(new Date(guess))
  at = guess - tzOffset(new Date(at)) // second pass settles DST transitions
  return new Date(at)
}

let start: Date
let end: Date
if (values.start || values.end) {
  if (!values.start || !values.end) fail('Pass both --start and --end.')
  start = new Date(values.start)
  end = new Date(values.end)
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) fail('--start/--end must be valid dates.')
} else {
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: tz }).format(new Date()) // YYYY-MM-DD
  const date = values.date ?? today
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date)
  if (!match) fail(`--date must look like 2026-12-05, got: ${date}`)
  const [y, m, d] = [Number(match[1]), Number(match[2]), Number(match[3])]
  start = localMidnight(y, m, d)
  end = new Date(localMidnight(y, m, d + 1).getTime() - 1)
}
if (end > new Date()) end = new Date() // today: render up to now
if (start >= end) fail('The window is empty: start must be before end (and in the past).')
const dateLabel = new Intl.DateTimeFormat('en-US', {
  timeZone: tz, weekday: 'long', month: 'long', day: 'numeric', year: 'numeric',
}).format(start)

const fileDate = new Intl.DateTimeFormat('en-CA', { timeZone: tz }).format(start)
let outPath = values.out ?? `timelapse-${fileDate}.mp4`
if (outPath.endsWith('/') || isDirectory(outPath)) outPath = join(outPath, `timelapse-${fileDate}.mp4`)

function isDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory()
  } catch {
    return false
  }
}

const encoders = spawnSync('ffmpeg', ['-hide_banner', '-encoders'], { encoding: 'utf8' })
if (encoders.error) {
  fail('ffmpeg was not found on PATH. Install it (e.g. `apt install ffmpeg` / `pacman -S ffmpeg`) and retry.')
}
if (!/\blibx264\b/.test(encoders.stdout)) {
  fail('This ffmpeg build has no libx264 (H.264) encoder, which Instagram needs. Install a full ffmpeg build (e.g. `apt install ffmpeg`).')
}

// ---------------------------------------------------------------------------
// Frame layout (1080×1920)
// ---------------------------------------------------------------------------

const W = 1080
const H = 1920
const BOX = 1000 // the canvas is fitted inside a BOX×BOX square
const BOX_CENTER_Y = 860

const rgb = (hex: string) => {
  const n = parseInt(hex.slice(1), 16)
  // Little-endian Uint32 view of RGBA bytes: 0xAABBGGRR.
  return (0xff << 24 | (n & 0xff) << 16 | (n & 0xff00) | (n >> 16 & 0xff)) >>> 0
}
const BG = rgb('#0F0F14')
const FRAME = rgb('#2A2A35')
const OUTSIDE = rgb('#1A1A22') // area the canvas didn't cover yet (before a resize grew it)
const TEXT = rgb('#FFFFFF')
const MUTED = rgb('#A0A0B0')
const PAL = PALETTE.map(rgb)

// ---------------------------------------------------------------------------
// 5×7 bitmap font (upper case only), so no native canvas or font files are needed
// ---------------------------------------------------------------------------

const GLYPHS: Record<string, string> = {
  'A': '.###.#...##...#######...##...##...#', 'B': '####.#...##...#####.#...##...#####.',
  'C': '.###.#...##....#....#....#...#.###.', 'D': '####.#...##...##...##...##...#####.',
  'E': '######....#....####.#....#....#####', 'F': '######....#....####.#....#....#....',
  'G': '.###.#...##....#.####...##...#.####', 'H': '#...##...##...#######...##...##...#',
  'I': '.###...#....#....#....#....#...###.', 'J': '..###...#....#....#....#.#..#..##..',
  'K': '#...##..#.#.#..##...#.#..#..#.#...#', 'L': '#....#....#....#....#....#....#####',
  'M': '#...###.###.#.##.#.##...##...##...#', 'N': '#...##...###..##.#.##..###...##...#',
  'O': '.###.#...##...##...##...##...#.###.', 'P': '####.#...##...#####.#....#....#....',
  'Q': '.###.#...##...##...##.#.##..#..##.#', 'R': '####.#...##...#####.#.#..#..#.#...#',
  'S': '.#####....#.....###.....#....#####.', 'T': '#####..#....#....#....#....#....#..',
  'U': '#...##...##...##...##...##...#.###.', 'V': '#...##...##...##...##...#.#.#...#..',
  'W': '#...##...##...##.#.##.#.##.#.#.#.#.', 'X': '#...##...#.#.#...#...#.#.#...##...#',
  'Y': '#...##...#.#.#...#....#....#....#..', 'Z': '#####....#...#...#...#...#....#####',
  '0': '.###.#...##..###.#.###..##...#.###.', '1': '..#...##....#....#....#....#...###.',
  '2': '.###.#...#....#...#...#...#...#####', '3': '#####...#...#.....#.....##...#.###.',
  '4': '...#...##..#.#.#..#.#####...#....#.', '5': '######....####.....#....##...#.###.',
  '6': '..##..#...#....####.#...##...#.###.', '7': '#####....#...#...#...#....#....#...',
  '8': '.###.#...##...#.###.#...##...#.###.', '9': '.###.#...##...#.####....#...#..##..',
  ':': '......##...##.........##...##......', ',': '....................##....#...#....',
  '.': '.........................##...##...', '-': '...............#####...............',
  '/': '....#....#...#...#...#...#....#....', ' ': '...................................',
}

function textWidth(text: string, scale: number): number {
  return Math.max(0, text.length * 6 * scale - scale)
}

/** Draw `text` horizontally centred on the frame with its top edge at y. */
function drawText(px: Uint32Array, text: string, y: number, scale: number, color: number) {
  const upper = text.toUpperCase()
  let x0 = Math.round((W - textWidth(upper, scale)) / 2)
  for (const ch of upper) {
    const glyph = GLYPHS[ch] ?? GLYPHS[' ']
    for (let gy = 0; gy < 7; gy++) {
      for (let gx = 0; gx < 5; gx++) {
        if (glyph[gy * 5 + gx] !== '#') continue
        for (let sy = 0; sy < scale; sy++) {
          const row = (y + gy * scale + sy) * W + x0 + gx * scale
          px.fill(color, row, row + scale)
        }
      }
    }
    x0 += 6 * scale
  }
}

function fillRect(px: Uint32Array, x: number, y: number, w: number, h: number, color: number) {
  for (let r = y; r < y + h; r++) px.fill(color, r * W + x, r * W + x + w)
}

// ---------------------------------------------------------------------------
// Render
// ---------------------------------------------------------------------------

const clock = new Intl.DateTimeFormat('en-US', { timeZone: tz, hour: 'numeric', minute: '2-digit' })

try {
  const replay = await getCanvasReplay(start, end, { maxEvents: Infinity, maxWindowEvents: Infinity })
  const events: ReplayEvent[] = replay.events
  if (replay.incomplete) {
    console.warn('Warning: no snapshot before the start; the starting canvas is rebuilt from event history only and may be incomplete.')
  }

  let width = replay.width || DEFAULT_CANVAS_WIDTH
  let height = replay.height || DEFAULT_CANVAS_HEIGHT
  let state = Buffer.from(replay.state, 'base64')

  // Fix the layout to the largest size the canvas reaches today, so resizes don't make it jump.
  let maxW = width
  let maxH = height
  for (const e of events) {
    if (e.type === 'resize') {
      maxW = Math.max(maxW, e.width!)
      maxH = Math.max(maxH, e.height!)
    }
  }
  const fit = BOX / Math.max(maxW, maxH)
  const scale = fit >= 1 ? Math.floor(fit) : fit // crisp integer upscale; nearest-neighbour downscale
  const dw = Math.round(maxW * scale)
  const dh = Math.round(maxH * scale)
  const ox = Math.round((W - dw) / 2)
  const oy = Math.round(BOX_CENTER_Y - dh / 2)
  const xmap = Int32Array.from({ length: dw }, (_, dx) => Math.min(maxW - 1, Math.floor(dx / scale)))
  const ymap = Int32Array.from({ length: dh }, (_, dy) => Math.min(maxH - 1, Math.floor(dy / scale)))

  const buffer = new ArrayBuffer(W * H * 4)
  const px = new Uint32Array(buffer)
  const bytes = Buffer.from(buffer)
  px.fill(BG)
  fillRect(px, ox - 4, oy - 4, dw + 8, dh + 8, FRAME)
  drawText(px, 'UTPlace', 130, 12, TEXT)
  drawText(px, dateLabel, 250, 5, MUTED)

  const row = new Uint32Array(dw)
  function drawCanvas() {
    let lastSy = -1
    for (let dy = 0; dy < dh; dy++) {
      const sy = ymap[dy]
      if (sy !== lastSy) {
        for (let dx = 0; dx < dw; dx++) {
          const sx = xmap[dx]
          row[dx] = sx < width && sy < height ? PAL[readColor(state, sy * width + sx)] : OUTSIDE
        }
        lastSy = sy
      }
      px.set(row, (oy + dy) * W + ox)
    }
  }

  let placed = 0
  function drawFooter(at: Date) {
    fillRect(px, 0, 1400, W, 160, BG)
    drawText(px, clock.format(at), 1410, 10, TEXT)
    drawText(px, `${placed.toLocaleString('en-US')} pixels placed`, 1510, 5, MUTED)
  }

  function apply(e: ReplayEvent) {
    if (e.type === 'pixel') {
      placed++
      if (e.x! < width && e.y! < height) writeColor(state, e.y! * width + e.x!, e.color!)
    } else if (e.type === 'region') {
      paintRegion(state, width, height, e.x1!, e.y1!, e.x2!, e.y2!, e.color!)
    } else {
      const next = Buffer.alloc(Math.ceil((e.width! * e.height!) / 2))
      for (let y = 0; y < Math.min(height, e.height!); y++) {
        for (let x = 0; x < Math.min(width, e.width!); x++) {
          writeColor(next, y * e.width! + x, readColor(state, y * width + x))
        }
      }
      state = next
      width = e.width!
      height = e.height!
    }
  }

  mkdirSync(dirname(outPath), { recursive: true })
  const ffmpeg = spawn('ffmpeg', [
    '-hide_banner', '-loglevel', 'error', '-y',
    '-f', 'rawvideo', '-pix_fmt', 'rgba', '-s', `${W}x${H}`, '-r', String(fps), '-i', '-',
    // Tuned for small servers: x264's defaults (one thread per core, long lookahead) peaked
    // around 1.5 GB at 1080×1920; this stays near 400 MB. Flat pixel art loses nothing visible.
    '-c:v', 'libx264', '-preset', 'veryfast', '-threads', '2', '-x264-params', 'rc-lookahead=10',
    '-crf', '18', '-pix_fmt', 'yuv420p',
    '-movflags', '+faststart', outPath,
  ], { stdio: ['pipe', 'inherit', 'inherit'] })
  const exited = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve, reject) => {
    ffmpeg.on('error', reject)
    ffmpeg.on('close', (code, signal) => resolve({ code, signal }))
  })
  ffmpeg.stdin.on('error', () => {}) // EPIPE when ffmpeg quits early; explained below

  /** ffmpeg stopped before we finished: say why (its own error is printed just above). */
  async function ffmpegFailed(): Promise<never> {
    const { code, signal } = await exited
    process.stdout.write('\n')
    fail(
      signal
        ? `ffmpeg was killed by ${signal}${signal === 'SIGKILL' ? ' (often the kernel running out of memory)' : ''}.`
        : `ffmpeg exited with code ${code} while writing ${outPath}. See its error above; common causes are ` +
          'no permission to write the output folder, or a full disk.',
    )
  }

  // Wait for each frame to be handed to the OS before drawing over the shared buffer.
  const writeFrame = () => new Promise<void>((resolve, reject) =>
    ffmpeg.stdin.write(bytes, (err) => (err ? reject(err) : resolve()))).catch(ffmpegFailed)

  const frames = Math.max(2, Math.round(seconds * fps))
  const holdFrames = Math.round(hold * fps)
  let applied = 0
  let lastAt = start
  for (let i = 0; i < frames; i++) {
    const cutoff = Math.round((events.length * i) / (frames - 1))
    while (applied < cutoff) apply(events[applied++])
    if (applied > 0) lastAt = new Date(events[applied - 1].at)
    drawCanvas()
    drawFooter(i === frames - 1 ? end : lastAt)
    await writeFrame()
    if (i % fps === 0) process.stdout.write(`\rRendering ${Math.round((i / frames) * 100)}%`)
  }
  for (let i = 0; i < holdFrames; i++) await writeFrame()
  ffmpeg.stdin.end()
  const { code } = await exited
  if (code !== 0) await ffmpegFailed()
  process.stdout.write('\n')

  console.log(`Wrote ${outPath}`)
  console.log(`  ${dateLabel} (${tz}): ${start.toISOString()} → ${end.toISOString()}`)
  console.log(`  ${events.length.toLocaleString('en-US')} events, ${placed.toLocaleString('en-US')} pixels placed`)
  console.log(`  ${((frames + holdFrames) / fps).toFixed(1)} s at ${fps} fps, ${W}×${H}, canvas ${maxW}×${maxH} at ${scale.toFixed(2)}×`)
  if (events.length === 0) console.warn('  Note: no events in this window, so the video is a still image.')
} finally {
  await sql.end({ timeout: 5 })
}

/**
 * Rebuild the live canvas in Redis from Postgres: the newest snapshot at or before the target
 * time, plus every pixel, region and resize event recorded after it.
 *
 *   npm run restore-canvas -w @utplace/server                 # dry run: report what would be written
 *   npm run restore-canvas -w @utplace/server -- --yes        # write it (refuses if a canvas exists)
 *   npm run restore-canvas -w @utplace/server -- --yes --force               # overwrite the live canvas
 *   npm run restore-canvas -w @utplace/server -- --at 2026-12-01T18:00:00Z   # restore to a past time
 *
 * Connected clients get a resize message, which makes them re-download the board.
 */
import { parseArgs } from 'node:util'
import type { ServerMessage } from '@utplace/shared'
import { getCanvasReplay, getSnapshotAtOrBefore, sql } from '../db.ts'
import { keys, redis, subscriber } from '../redis.ts'

const { values } = parseArgs({
  options: {
    yes: { type: 'boolean', default: false },
    force: { type: 'boolean', default: false },
    at: { type: 'string' },
  },
})

const at = values.at ? new Date(values.at) : new Date()
if (Number.isNaN(at.getTime())) {
  console.error(`--at is not a valid date: ${values.at}`)
  process.exit(1)
}

try {
  const snapshot = await getSnapshotAtOrBefore(at)
  console.log(
    snapshot
      ? `Base snapshot: ${snapshot.takenAt.toISOString()} (${snapshot.width}×${snapshot.height})`
      : 'No snapshot found: rebuilding from the start of pixel history (may be incomplete).',
  )

  // start > end: no "window" events, just the state at `at` with everything applied.
  const replay = await getCanvasReplay(new Date(at.getTime() + 1), at, { maxEvents: Infinity })
  const state = Buffer.from(replay.state, 'base64')
  console.log(`Rebuilt canvas at ${at.toISOString()}: ${replay.width}×${replay.height}, ${state.length} bytes`)

  if (!values.yes) {
    console.log('Dry run. Re-run with --yes to write it to Redis.')
  } else {
    const exists = await redis.exists(keys.canvas)
    if (exists && !values.force) {
      console.error('Redis already has a canvas. Re-run with --force to overwrite it.')
      process.exitCode = 1
    } else {
      await redis
        .multi()
        .set(keys.canvas, state)
        .hset(keys.canvasSize, { width: replay.width, height: replay.height })
        .exec()
      const msg: ServerMessage = { type: 'resize', width: replay.width, height: replay.height }
      await redis.publish(keys.pixelChannel, JSON.stringify(msg))
      console.log('Canvas written to Redis; connected clients will reload it.')
    }
  }
} finally {
  redis.disconnect()
  subscriber.disconnect()
  await sql.end({ timeout: 5 })
}

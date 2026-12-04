import type { FastifyBaseLogger } from 'fastify'
import { getCanvas } from './canvas.ts'
import { insertCanvasSnapshot, pruneCanvasSnapshots } from './db.ts'
import { env } from './env.ts'
import { keys, redis } from './redis.ts'

/**
 * Periodic copies of the live canvas in Postgres (`canvas_snapshots`).
 *
 * They serve two jobs:
 *   - History replay starts from the nearest snapshot instead of from the beginning of time.
 *   - If Redis loses the canvas, `npm run restore-canvas` rebuilds it from the latest
 *     snapshot plus the pixel events after it.
 *
 * With several server instances, a short Redis lock makes sure only one writes each round.
 */

const STARTUP_DELAY_MS = 30_000

async function takeSnapshot(log: FastifyBaseLogger): Promise<void> {
  const intervalSeconds = env.SNAPSHOT_INTERVAL_MINUTES * 60
  // Held for most of the interval, so restarts and other instances don't snapshot again right away.
  const locked = await redis.set(keys.snapshotLock, '1', 'EX', Math.max(60, intervalSeconds - 60), 'NX')
  if (!locked) return

  // A missing key reads as a blank canvas. Saving that would make the newest snapshot (the one
  // a restore uses) a blank board, so refuse and shout instead.
  if (!(await redis.exists(keys.canvas))) {
    log.error('Canvas key is missing from Redis; skipping snapshot. If the board was lost, run `npm run restore-canvas`.')
    await redis.del(keys.snapshotLock)
    return
  }

  const { buffer, size } = await getCanvas()
  await insertCanvasSnapshot(size.width, size.height, buffer)
  const pruned = await pruneCanvasSnapshots()
  log.info({ width: size.width, height: size.height, pruned }, 'canvas snapshot saved')
}

/** Start the snapshot loop. Returns a stop function. */
export function startCanvasSnapshots(log: FastifyBaseLogger): () => void {
  const run = () => {
    takeSnapshot(log).catch((err) => log.error({ err }, 'canvas snapshot failed'))
  }
  const first = setTimeout(run, STARTUP_DELAY_MS)
  const every = setInterval(run, env.SNAPSHOT_INTERVAL_MINUTES * 60_000)
  first.unref()
  every.unref()
  return () => {
    clearTimeout(first)
    clearInterval(every)
  }
}

import type { FastifyInstance } from 'fastify'
import { publicName, type PublicOnlineResponse } from '@utplace/shared'
import { getProfiles } from '../db'
import { getPresence, onlineCount } from '../presence'

/**
 * Anyone can open the list, so the answer is cached briefly: many open popovers
 * polling at once cost one Redis read and one Postgres query per window.
 */
const CACHE_MS = 5_000
let cached: { at: number; body: Promise<PublicOnlineResponse> } | null = null

async function load(): Promise<PublicOnlineResponse> {
  const presence = await getPresence()
  const profiles = await getProfiles([...presence.users.keys()])
  const names = [...presence.users.keys()]
    .map((id) => {
      const p = profiles.get(id)
      return publicName(p?.display_name ?? null, p?.email ?? null)
    })
    .sort((a, b) => a.localeCompare(b))
  return { online: onlineCount(presence), anonymous: presence.anonymous, names }
}

/** GET /api/online: public list of who's online (names only, no emails or ids). */
export async function onlineRoutes(app: FastifyInstance) {
  app.get('/api/online', async () => {
    if (!cached || Date.now() - cached.at > CACHE_MS) {
      const body = load()
      cached = { at: Date.now(), body }
      // Don't keep serving a failure for the whole window.
      body.catch(() => { if (cached?.body === body) cached = null })
    }
    return cached.body
  })
}

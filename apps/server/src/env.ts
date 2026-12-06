import { z } from 'zod'
import { DEFAULT_COOLDOWN_SECONDS } from '@utplace/shared'

const DEV_SESSION_SECRET = 'dev-only-secret-dev-only-secret-dev-only'

/** Validated environment. Crashes at startup with a clear message if something is missing. */
const Env = z.object({
  PORT: z.coerce.number().default(3001),
  REDIS_URL: z.string().default('redis://localhost:6379'),
  /** Accepts "utexas.edu" or "@utexas.edu"; quotes, whitespace and case are ignored. */
  ALLOWED_EMAIL_DOMAIN: z
    .string()
    .default('utexas.edu')
    .transform((v) => v.trim().replace(/^["']|["']$/g, '').trim().replace(/^@+/, '').toLowerCase()),
  SESSION_SECRET: z
    .string()
    .min(32, 'SESSION_SECRET must be at least 32 chars')
    .default(DEV_SESSION_SECRET),
  COOLDOWN_SECONDS: z.coerce.number().int().positive().default(DEFAULT_COOLDOWN_SECONDS),
  /**
   * Public origin of the site, e.g. https://utplace.example. Required in production:
   * WebSocket upgrades from any other origin are refused.
   */
  APP_URL: z.string().url().optional(),
  SUPABASE_URL: z.string().url(),
  /** Publishable (anon) key: only used to verify access tokens, never a secret key. */
  SUPABASE_PUBLISHABLE_KEY: z.string().min(1),
  /** Supabase Postgres, transaction pooler URI (Connect → Transaction pooler, port 6543). Server only. */
  DATABASE_URL: z.string().url(),
  NODE_ENV: z.string().default('development'),
  /**
   * How many reverse proxies sit in front of the server (0 = none). Set it in production
   * behind a proxy (Caddy, nginx, Fly...), or every request looks like it came from the
   * proxy's IP: rate limits and shared-network checks then lump everyone together.
   */
  TRUST_PROXY: z.coerce.number().int().min(0).default(0),
  /** Supabase user id of the site owner, who gets the owner badge in chat. Optional. */
  OWNER_USER_ID: z.string().uuid().optional().or(z.literal('').transform(() => undefined)),
  /** Most WebSocket connections one IP may hold open on this instance (campus NATs share IPs). */
  WS_MAX_PER_IP: z.coerce.number().int().positive().default(30),
  /** Minutes between canvas snapshots written to Postgres (used for replay and restore). */
  SNAPSHOT_INTERVAL_MINUTES: z.coerce.number().int().positive().default(60),
})

const parsed = Env.parse(process.env)
export const isProd = parsed.NODE_ENV === 'production'

// Refuse to run production on dev defaults: a publicly known cookie secret, or no origin
// to check WebSocket upgrades against.
if (isProd) {
  const problems: string[] = []
  if (parsed.SESSION_SECRET === DEV_SESSION_SECRET) {
    problems.push('SESSION_SECRET is the dev default; set a random secret of 32+ chars')
  }
  if (!parsed.APP_URL) {
    problems.push('APP_URL is not set; set it to the public site origin, e.g. https://utplace.example')
  }
  if (problems.length > 0) {
    console.error(`Refusing to start in production:\n  - ${problems.join('\n  - ')}`)
    process.exit(1)
  }
}

export const env = { ...parsed, APP_URL: parsed.APP_URL ?? 'http://localhost:5173' }

/** The only Origin a browser WebSocket may connect from. */
export const appOrigin = new URL(env.APP_URL).origin

/** Worth logging once at startup, but not fatal. */
export const startupWarnings: string[] = []
if (isProd && env.TRUST_PROXY === 0) {
  startupWarnings.push(
    'TRUST_PROXY=0 in production: behind a reverse proxy every client looks like the proxy IP, so per-IP rate limits apply to everyone at once',
  )
}
if (env.ALLOWED_EMAIL_DOMAIN.trim() === '*') {
  startupWarnings.push('ALLOWED_EMAIL_DOMAIN=*: sign-ins from any email domain are accepted')
}

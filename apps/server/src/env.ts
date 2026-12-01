import { z } from 'zod'
import { DEFAULT_COOLDOWN_SECONDS } from '@utplace/shared'

/** Validated environment. Crashes at startup with a clear message if something is missing. */
const Env = z.object({
  PORT: z.coerce.number().default(3001),
  REDIS_URL: z.string().default('redis://localhost:6379'),
  ALLOWED_EMAIL_DOMAIN: z.string().default('utexas.edu'),
  SESSION_SECRET: z
    .string()
    .min(32, 'SESSION_SECRET must be at least 32 chars')
    .default('dev-only-secret-dev-only-secret-dev-only'),
  COOLDOWN_SECONDS: z.coerce.number().int().positive().default(DEFAULT_COOLDOWN_SECONDS),
  APP_URL: z.string().url().default('http://localhost:5173'),
  SUPABASE_URL: z.string().url(),
  /** Publishable (anon) key: only used to verify access tokens, never a secret key. */
  SUPABASE_PUBLISHABLE_KEY: z.string().min(1),
  /** Supabase Postgres, transaction pooler URI (Connect → Transaction pooler, port 6543). Server only. */
  DATABASE_URL: z.string().url(),
  NODE_ENV: z.string().default('development'),
  /**
   * How many reverse proxies sit in front of the server (0 = none). Set it in production
   * behind a proxy (Fly, Railway, nginx...), or every request looks like it came from the
   * proxy's IP and shared-network checks are useless.
   */
  TRUST_PROXY: z.coerce.number().int().min(0).default(0),
  /** Supabase user id of the site owner, who gets the owner badge in chat. Optional. */
  OWNER_USER_ID: z.string().uuid().optional().or(z.literal('').transform(() => undefined)),
})

export const env = Env.parse(process.env)
export const isProd = env.NODE_ENV === 'production'

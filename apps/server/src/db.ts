import postgres from 'postgres'
import type { Role } from '@utplace/shared'
import { env } from './env.ts'

/**
 * Supabase Postgres, reached through the transaction pooler. Holds what Redis shouldn't:
 * user profiles (ban flag, display name) and the full pixel history. Redis stays the
 * source of truth for the live canvas, cooldowns and sessions.
 *
 * Connects as the `postgres` role, which bypasses row level security; the tables have RLS
 * on with no policies, so the public Supabase API can't read them.
 */
export const sql = postgres(env.DATABASE_URL, {
  // The transaction pooler (port 6543) doesn't support prepared statements.
  prepare: false,
  max: 10,
  idle_timeout: 30,
  connect_timeout: 10,
})

export interface Profile {
  id: string
  email: string
  display_name: string | null
  banned: boolean
  role: Role
}

/** Create the user's profile on first sign-in (or refresh the email) and return it. */
export async function upsertProfile(id: string, email: string): Promise<Profile> {
  const [profile] = await sql<Profile[]>`
    insert into public.profiles (id, email)
    values (${id}, ${email})
    on conflict (id) do update set email = excluded.email
    returning id, email, display_name, banned, role
  `
  return profile!
}

/** True if the user is banned. A user with no profile row is not banned. */
export async function isBanned(userId: string): Promise<boolean> {
  const [row] = await sql<{ banned: boolean }[]>`
    select banned from public.profiles where id = ${userId}
  `
  return row?.banned ?? false
}

/** Current role and ban flag, read fresh (not from the session). Null if no profile row. */
export async function getAccess(userId: string): Promise<{ role: Role; banned: boolean } | null> {
  const [row] = await sql<{ role: Role; banned: boolean }[]>`
    select role, banned from public.profiles where id = ${userId}
  `
  return row ?? null
}

/** Append one placement to the history (for timelapses and moderation). */
export async function recordPixel(userId: string, x: number, y: number, color: number): Promise<void> {
  await sql`
    insert into public.pixel_events (user_id, x, y, color)
    values (${userId}, ${x}, ${y}, ${color})
  `
}

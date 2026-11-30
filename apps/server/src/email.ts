import type { FastifyBaseLogger } from 'fastify'
import { env } from './env.ts'

/**
 * Send the magic login link.
 *
 * In dev (no RESEND_API_KEY) we just log the link; click it from your terminal.
 *
 * TODO (production): `npm i resend -w @utplace/server`, then:
 *   const resend = new Resend(env.RESEND_API_KEY)
 *   await resend.emails.send({ from: 'UTPlace <login@yourdomain>', to: email, subject: 'Your UTPlace login link', html: ... })
 */
export async function sendMagicLink(
  email: string,
  link: string,
  log: FastifyBaseLogger,
): Promise<void> {
  if (!env.RESEND_API_KEY) {
    log.info({ email, link }, '📧 Magic link (dev mode, not actually emailed)')
    return
  }
  throw new Error('Real email sending not implemented; see email.ts')
}

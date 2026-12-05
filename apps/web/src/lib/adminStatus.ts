/** Progress of one admin-panel action. */
export type Status =
  | { kind: 'idle' }
  | { kind: 'sending' }
  | { kind: 'done'; message: string }
  | { kind: 'error'; message: string }

export function errorMessage(err: unknown, fallback: string): string {
  const e = err as Error & { status?: number }
  return e.status === 401 ? 'Your session expired. Log in again.'
    : e.status === 403 && /not allowed/i.test(e.message) ? 'You no longer have admin access.'
    : e.message || fallback
}

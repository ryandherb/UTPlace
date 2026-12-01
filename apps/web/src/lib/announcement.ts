export type Announcement = { message: string; sentAt: number }

const DISMISSED_KEY = 'utplace:dismissedAnnouncement'

/** True if the user already closed this announcement (it's keyed by sentAt). */
export function isDismissed(a: Announcement): boolean {
  try {
    return localStorage.getItem(DISMISSED_KEY) === String(a.sentAt)
  } catch {
    return false // storage blocked (e.g. some private modes): just show it
  }
}

export function rememberDismissed(a: Announcement): void {
  try {
    localStorage.setItem(DISMISSED_KEY, String(a.sentAt))
  } catch {
    // Not fatal: it will just show again after a reload.
  }
}

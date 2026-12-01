import { type Announcement, rememberDismissed } from '../lib/announcement.ts'

type Props = {
  announcement: Announcement
  onDismiss: () => void
}

/** Admin message shown to everyone. Rendered as plain text, so it can't inject HTML. */
export function AnnouncementBanner({ announcement, onDismiss }: Props) {
  const time = new Date(announcement.sentAt).toLocaleTimeString([], {
    hour: 'numeric',
    minute: '2-digit',
  })

  return (
    <div className="announcement" role="status">
      <p className="announcement-message">{announcement.message}</p>
      <span className="announcement-time">{time}</span>
      <button
        type="button"
        className="announcement-close"
        aria-label="Dismiss announcement"
        onClick={() => {
          rememberDismissed(announcement)
          onDismiss()
        }}
      >
        ×
      </button>
    </div>
  )
}

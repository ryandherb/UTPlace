import { type FormEvent, useLayoutEffect, useRef, useState } from 'react'
import { CHAT_MESSAGE_MAX_LENGTH, type ChatBadge } from '@utplace/shared'
import { deleteChatMessage, muteChatAuthor, reportChatMessage } from '../lib/api.ts'
import type { ChatLine, ChatState } from '../lib/chat.ts'

const MUTE_OPTIONS = [
  { label: '5m', minutes: 5 },
  { label: '1h', minutes: 60 },
  { label: '24h', minutes: 24 * 60 },
]

const BADGES: Record<ChatBadge, { label: string; title: string }> = {
  owner: { label: 'Owner', title: 'Site owner' },
  admin: { label: 'Admin', title: 'Administrator' },
  mod: { label: 'Mod', title: 'Moderator' },
}

function clock(ms: number): string {
  return new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
}

function errorText(error: NonNullable<ChatState['error']>): string {
  switch (error.reason) {
    case 'not-logged-in':
      return 'Log in to chat.'
    case 'banned':
      return 'Your account is banned.'
    case 'muted':
      return error.until ? `You're muted until ${clock(error.until)}.` : "You're muted."
    case 'rate-limited': {
      const secs = error.until ? Math.max(1, Math.ceil((error.until - Date.now()) / 1000)) : null
      return secs ? `Slow down. Try again in ${secs}s.` : 'Slow down.'
    }
    case 'duplicate':
      return 'You just said that.'
    case 'invalid':
      return "Couldn't send that message."
  }
}

type ChatPanelProps = {
  state: ChatState
  /** Logged in, so the input is usable. */
  canSend: boolean
  /** Show delete/mute controls on messages. */
  isMod: boolean
  /** Returns false if it couldn't be sent (socket down), so the draft is kept. */
  onSend: (text: string) => boolean
  onClearError: () => void
  onClose: () => void
}

/**
 * The chat channel, IRC style: the screen starts empty when you join, and nothing said
 * before that (or while the panel was closed) is ever shown.
 */
export function ChatPanel({ state, canSend, isMod, onSend, onClearError, onClose }: ChatPanelProps) {
  const [draft, setDraft] = useState('')
  const [modError, setModError] = useState<string | null>(null)
  /** Messages this tab has reported, so their button can show it's done. */
  const [reported, setReported] = useState<ReadonlySet<string>>(new Set())
  const logRef = useRef<HTMLOListElement>(null)
  const stickToBottom = useRef(true)

  // Follow new lines, unless the reader scrolled up to look at older ones.
  useLayoutEffect(() => {
    const log = logRef.current
    if (log && stickToBottom.current) log.scrollTop = log.scrollHeight
  }, [state.lines])

  function handleScroll() {
    const log = logRef.current
    if (log) stickToBottom.current = log.scrollHeight - log.scrollTop - log.clientHeight < 24
  }

  function handleSubmit(e: FormEvent) {
    e.preventDefault()
    const text = draft.trim()
    if (!text) return
    if (!onSend(text)) return
    setDraft('')
    stickToBottom.current = true
  }

  async function moderate(action: () => Promise<unknown>) {
    setModError(null)
    try {
      await action()
    } catch (err) {
      setModError((err as Error).message)
    }
  }

  function report(line: Extract<ChatLine, { kind: 'message' }>) {
    if (!window.confirm(`Report this message from ${line.name} to the moderators?`)) return
    moderate(async () => {
      await reportChatMessage({ messageId: line.id })
      setReported((prev) => new Set(prev).add(line.id))
    })
  }

  function renderLine(line: ChatLine) {
    if (line.kind === 'notice') {
      return (
        <li key={line.id} className="chat-line chat-line--notice">
          <time className="chat-time">[{clock(line.at)}]</time> * {line.text}
        </li>
      )
    }
    return (
      <li key={line.id} className="chat-line">
        <time className="chat-time">[{clock(line.at)}]</time>{' '}
        {line.badge && (
          <>
            <span className={`chat-badge chat-badge--${line.badge}`} title={BADGES[line.badge].title}>
              {BADGES[line.badge].label}
            </span>{' '}
          </>
        )}
        <span className="chat-name">&lt;{line.name}&gt;</span> <span className="chat-text">{line.text}</span>
        {(canSend || isMod) && (
          <span className="chat-mod">
            {canSend && (
              <button
                type="button"
                title={`Report ${line.name}'s message to the moderators`}
                disabled={reported.has(line.id)}
                onClick={() => report(line)}
              >
                {reported.has(line.id) ? 'reported' : 'report'}
              </button>
            )}
            {isMod && (
              <>
                <button type="button" onClick={() => moderate(() => deleteChatMessage({ id: line.id }))}>
                  delete
                </button>
                {MUTE_OPTIONS.map((opt) => (
                  <button
                    key={opt.label}
                    type="button"
                    title={`Mute ${line.name} for ${opt.label}`}
                    onClick={() => moderate(() => muteChatAuthor({ messageId: line.id, minutes: opt.minutes }))}
                  >
                    mute {opt.label}
                  </button>
                ))}
              </>
            )}
          </span>
        )}
      </li>
    )
  }

  return (
    <aside className="chat" aria-label="Chat">
      <div className="chat-header">
        <h2>Chat</h2>
        <button type="button" className="link-button" onClick={onClose}>
          Leave
        </button>
      </div>

      <div className="chat-body">
        <ol className="chat-log" ref={logRef} onScroll={handleScroll} aria-live="polite">
          {!state.joined && state.lines.length === 0 && <li className="chat-line chat-line--notice">Joining…</li>}
          {state.lines.map(renderLine)}
        </ol>

        <div className="chat-members">
          <h3>{state.members.length} here</h3>
          <ul>
            {state.members.map((name) => <li key={name}>{name}</li>)}
          </ul>
          {state.lurkers > 0 && <p className="chat-lurkers">+ {state.lurkers} lurking</p>}
        </div>
      </div>

      {(state.error || modError) && (
        <p className="chat-error">{state.error ? errorText(state.error) : modError}</p>
      )}

      <form className="chat-input" onSubmit={handleSubmit}>
        <input
          value={draft}
          onChange={(e) => {
            setDraft(e.target.value)
            if (state.error) onClearError()
          }}
          maxLength={CHAT_MESSAGE_MAX_LENGTH}
          placeholder={canSend ? 'Say something…' : 'Log in to chat'}
          disabled={!canSend || !state.joined}
          aria-label="Message"
        />
        <button type="submit" disabled={!canSend || !state.joined || !draft.trim()}>
          Send
        </button>
      </form>
    </aside>
  )
}

import {
  type CSSProperties,
  type FormEvent,
  type KeyboardEvent,
  type PointerEvent,
  useLayoutEffect,
  useRef,
  useState,
} from 'react'
import { CHAT_MESSAGE_MAX_LENGTH, type ChatBadge } from '@utplace/shared'
import { deleteChatMessage, muteChatAuthor, reportChatMessage } from '../lib/api.ts'
import type { ChatLine, ChatState } from '../lib/chat.ts'
import { type ChatSize, clampChatSize, DEFAULT_CHAT_SIZE, loadChatSize, saveChatSize } from '../lib/chatSize.ts'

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

/** Pixels the resize handle moves per arrow key press. */
const RESIZE_STEP = 32

/**
 * The chat channel, IRC style: the screen starts empty when you join, and nothing said
 * before that (or while the panel was closed) is ever shown.
 *
 * The panel can be resized from its top-left corner. When it's narrow, the stylesheet
 * (container queries on .chat) trims it down: no member list or timestamps, no join/part
 * lines, and message actions fold behind a "⋯" button.
 */
export function ChatPanel({ state, canSend, isMod, onSend, onClearError, onClose }: ChatPanelProps) {
  const [draft, setDraft] = useState('')
  const [modError, setModError] = useState<string | null>(null)
  /** Messages this tab has reported, so their button can show it's done. */
  const [reported, setReported] = useState<ReadonlySet<string>>(new Set())
  /** The message whose actions are unfolded (narrow panel only). */
  const [openActions, setOpenActions] = useState<string | null>(null)
  const [size, setSize] = useState<ChatSize>(loadChatSize)
  const drag = useRef<{ x: number; y: number; start: ChatSize } | null>(null)
  const logRef = useRef<HTMLOListElement>(null)
  const stickToBottom = useRef(true)

  function resizeTo(next: ChatSize, save: boolean) {
    const clamped = clampChatSize(next)
    setSize(clamped)
    if (save) saveChatSize(clamped)
  }

  // The panel is anchored bottom-right, so dragging the corner up/left makes it bigger.
  function handleResizeStart(e: PointerEvent<HTMLDivElement>) {
    if (e.button !== 0) return
    e.preventDefault()
    e.currentTarget.setPointerCapture(e.pointerId)
    drag.current = { x: e.clientX, y: e.clientY, start: size }
  }

  function handleResizeMove(e: PointerEvent<HTMLDivElement>) {
    const d = drag.current
    if (!d) return
    resizeTo({ width: d.start.width + d.x - e.clientX, height: d.start.height + d.y - e.clientY }, false)
  }

  function handleResizeEnd() {
    if (!drag.current) return
    drag.current = null
    saveChatSize(size)
  }

  function handleResizeKey(e: KeyboardEvent<HTMLDivElement>) {
    const delta: Record<string, [number, number]> = {
      ArrowLeft: [RESIZE_STEP, 0],
      ArrowRight: [-RESIZE_STEP, 0],
      ArrowUp: [0, RESIZE_STEP],
      ArrowDown: [0, -RESIZE_STEP],
    }
    const [dw, dh] = delta[e.key] ?? []
    if (dw === undefined) return
    e.preventDefault()
    resizeTo({ width: size.width + dw, height: size.height + dh }, true)
  }

  function resetSize() {
    setSize(DEFAULT_CHAT_SIZE)
    saveChatSize(null)
  }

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
        <li key={line.id} className={`chat-line chat-line--notice${line.presence ? ' chat-line--presence' : ''}`}>
          <time className="chat-time">[{clock(line.at)}]</time> * {line.text}
        </li>
      )
    }
    return (
      <li key={line.id} className={`chat-line${openActions === line.id ? ' chat-line--actions-open' : ''}`}>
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
          <button
            type="button"
            className="chat-more"
            aria-label={`Actions for ${line.name}'s message`}
            aria-expanded={openActions === line.id}
            onClick={() => setOpenActions((cur) => (cur === line.id ? null : line.id))}
          >
            ⋯
          </button>
        )}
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
    <aside
      className="chat"
      aria-label="Chat"
      style={{ '--chat-w': `${size.width}px`, '--chat-h': `${size.height}px` } as CSSProperties}
    >
      <div
        className="chat-resize"
        role="separator"
        aria-label="Resize chat (arrow keys; double-click to reset)"
        title="Drag to resize · double-click to reset"
        tabIndex={0}
        onPointerDown={handleResizeStart}
        onPointerMove={handleResizeMove}
        onPointerUp={handleResizeEnd}
        onPointerCancel={handleResizeEnd}
        onDoubleClick={resetSize}
        onKeyDown={handleResizeKey}
      />
      <div className="chat-header">
        <h2>
          Chat
          <span className="chat-count" title={state.members.join(', ')}>
            {' '}· {state.members.length} here
          </span>
        </h2>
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

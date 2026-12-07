import type { ChatBadge, ServerMessage } from '@utplace/shared'

/** Lines kept in memory; older ones scroll away for good, like a terminal. */
const MAX_LINES = 200

export type ChatLine =
  | { kind: 'message'; id: string; name: string; badge?: ChatBadge; text: string; at: number }
  /** `presence` marks join/part lines, which a small chat panel hides. */
  | { kind: 'notice'; id: string; text: string; at: number; presence?: boolean }

type ChatErrorMessage = Extract<ServerMessage, { type: 'chat-error' }>

export type ChatState = {
  /** True once the server confirmed the join (sent the member list). */
  joined: boolean
  lines: ChatLine[]
  /** Public names of logged-in people in the channel, sorted. */
  members: string[]
  /** Logged-out viewers in the channel, as of joining (or the last full resync). */
  lurkers: number
  /** The last refused send, until the user sends again. */
  error: Pick<ChatErrorMessage, 'reason' | 'until'> | null
}

export type ChatServerMessage = Extract<ServerMessage, { type: `chat-${string}` }>

export type ChatAction =
  /** The panel opened: start from an empty screen, as IRC does. */
  | { type: 'reset' }
  /** The socket went away and came back (or the account changed) while chat was open. */
  | { type: 'rejoining' }
  | { type: 'clear-error' }
  | { type: 'server'; msg: ChatServerMessage }

export const initialChatState: ChatState = { joined: false, lines: [], members: [], lurkers: 0, error: null }

export function isChatMessage(msg: ServerMessage): msg is ChatServerMessage {
  return msg.type.startsWith('chat-')
}

let noticeSeq = 0
function notice(text: string, presence = false): ChatLine {
  return { kind: 'notice', id: `notice-${++noticeSeq}`, text, at: Date.now(), ...(presence && { presence }) }
}

function append(lines: ChatLine[], line: ChatLine): ChatLine[] {
  const next = [...lines, line]
  return next.length > MAX_LINES ? next.slice(next.length - MAX_LINES) : next
}

function sortedWith(names: string[], name: string): string[] {
  return names.includes(name) ? names : [...names, name].sort((a, b) => a.localeCompare(b))
}

export function chatReducer(state: ChatState, action: ChatAction): ChatState {
  switch (action.type) {
    case 'reset':
      return initialChatState
    case 'rejoining':
      return {
        ...state,
        joined: false,
        lines: append(state.lines, notice('Reconnected. Anything said while you were away was missed.')),
      }
    case 'clear-error':
      return state.error ? { ...state, error: null } : state
    case 'server':
      return applyServer(state, action.msg)
  }
}

function applyServer(state: ChatState, msg: ChatServerMessage): ChatState {
  switch (msg.type) {
    case 'chat-joined':
      return {
        ...state,
        joined: true,
        members: msg.members,
        lurkers: msg.lurkers,
        lines: state.lines.length === 0 ? [notice('You joined the chat.')] : state.lines,
      }
    case 'chat-members':
      return { ...state, members: msg.members, lurkers: msg.lurkers }
    case 'chat-message':
      return {
        ...state,
        lines: append(state.lines, {
          kind: 'message',
          id: msg.id,
          name: msg.name,
          badge: msg.badge,
          text: msg.text,
          at: msg.sentAt,
        }),
      }
    case 'chat-join':
      return {
        ...state,
        members: sortedWith(state.members, msg.name),
        lines: append(state.lines, notice(`${msg.name} has joined`, true)),
      }
    case 'chat-part':
      return {
        ...state,
        members: state.members.filter((n) => n !== msg.name),
        lines: append(state.lines, notice(`${msg.name} has left`, true)),
      }
    case 'chat-delete':
      return {
        ...state,
        lines: state.lines.map((line) =>
          line.kind === 'message' && line.id === msg.id
            ? { kind: 'notice', id: line.id, text: 'message removed by a moderator', at: line.at }
            : line,
        ),
      }
    case 'chat-error':
      return { ...state, error: { reason: msg.reason, until: msg.until } }
  }
}

import { type ClientMessage, ServerMessage } from '@utplace/shared'

const INITIAL_BACKOFF_MS = 500
const MAX_BACKOFF_MS = 30_000

type SocketHandlers = {
  /** Called every time the socket opens, including the first time and after reconnects. */
  onOpen?: () => void
  /** Called for every valid server message. */
  onMessage: (msg: ServerMessage) => void
  /**
   * Called when the socket reconnects after a drop (not on the first connect).
   * Use it to re-fetch state that may have changed while offline, e.g. /api/canvas.
   */
  onReconnect?: () => void
}

export type SocketHandle = {
  /** Stop for good: close the socket and don't reconnect. */
  close: () => void
  /**
   * Send a message if the socket is open; otherwise it is dropped. Returns whether it
   * was sent. Anything that must survive a reconnect (like being in chat) should be
   * re-sent from onOpen.
   */
  send: (msg: ClientMessage) => boolean
}

export function connectSocket({ onOpen, onMessage, onReconnect }: SocketHandlers): SocketHandle {
  const proto = location.protocol === 'https:' ? 'wss' : 'ws'
  const url = `${proto}://${location.host}/ws`

  let ws: WebSocket | null = null
  let stopped = false
  let hasConnected = false
  let attempt = 0
  let retryTimer: ReturnType<typeof setTimeout> | undefined

  function connect() {
    retryTimer = undefined
    const socket = new WebSocket(url)
    ws = socket

    socket.addEventListener('open', () => {
      attempt = 0
      onOpen?.()
      if (hasConnected) onReconnect?.()
      hasConnected = true
    })

    socket.addEventListener('message', (event) => {
      let data: unknown
      try {
        data = JSON.parse(event.data)
      } catch {
        console.warn('Malformed socket message', event.data)
        return
      }
      const parsed = ServerMessage.safeParse(data)
      if (parsed.success) onMessage(parsed.data)
      else console.warn('Unknown socket message', event.data)
    })

    // 'close' fires after 'error' too, so reconnecting here covers both.
    socket.addEventListener('close', () => {
      if (stopped || ws !== socket) return
      scheduleReconnect()
    })
  }

  function scheduleReconnect() {
    // Exponential backoff with full jitter, so clients don't all reconnect at once
    // when the server comes back.
    const cap = Math.min(MAX_BACKOFF_MS, INITIAL_BACKOFF_MS * 2 ** attempt)
    const delay = Math.random() * cap
    attempt++
    retryTimer = setTimeout(connect, delay)
  }

  // Reconnect right away when the browser says the network is back,
  // instead of waiting out a long backoff.
  function handleOnline() {
    if (stopped || retryTimer === undefined) return
    clearTimeout(retryTimer)
    attempt = 0
    connect()
  }
  window.addEventListener('online', handleOnline)

  connect()

  return {
    close() {
      stopped = true
      clearTimeout(retryTimer)
      window.removeEventListener('online', handleOnline)
      ws?.close()
    },
    send(msg) {
      if (ws?.readyState !== WebSocket.OPEN) return false
      ws.send(JSON.stringify(msg))
      return true
    },
  }
}

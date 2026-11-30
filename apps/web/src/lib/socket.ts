import { ServerMessage } from '@utplace/shared'

/**
 * Open the live-update socket. Calls `onMessage` for every valid server message.
 * Returns a function that closes the socket.
 *
 * The basic connection works now (you'll see a "hello" message in the console).
 *
 * TODO:
 *  - Reconnect with backoff when the socket closes unexpectedly (server restart, wifi drop).
 *  - After reconnecting, re-fetch /api/canvas, since you may have missed pixels while offline.
 */
export function connectSocket(onMessage: (msg: ServerMessage) => void): () => void {
  const proto = location.protocol === 'https:' ? 'wss' : 'ws'
  const ws = new WebSocket(`${proto}://${location.host}/ws`)

  ws.addEventListener('message', (event) => {
    const parsed = ServerMessage.safeParse(JSON.parse(event.data))
    if (parsed.success) onMessage(parsed.data)
    else console.warn('Unknown socket message', event.data)
  })

  return () => ws.close()
}

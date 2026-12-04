import type { WebSocket } from 'ws'

/**
 * A client this far behind on reading is cut off rather than buffered without limit. It
 * reconnects and re-downloads the canvas, which is cheaper than holding megabytes for it.
 */
const MAX_BUFFERED_BYTES = 4 * 1024 * 1024

/** Send unless the socket is closed; drop a client that has stopped keeping up. */
export function safeSend(socket: WebSocket, data: string): void {
  if (socket.readyState !== socket.OPEN) return
  if (socket.bufferedAmount > MAX_BUFFERED_BYTES) {
    socket.terminate()
    return
  }
  socket.send(data)
}

// oxlint-disable-next-line no-restricted-imports -- the sockets are Node's own HTTP client's: this channel is the only public place that hands them out before their first write.
import { subscribe } from 'node:diagnostics_channel'

let installed = false

const isRefusedMark = (error: unknown): boolean =>
  error instanceof Error && 'code' in error && error.code === 'EINVAL' && 'syscall' in error && error.syscall === 'setTypeOfService'

/**
 * Keeps the process alive when a server resets a connection between its `connect` event and the first request on it.
 *
 * Node's `fetch` and `WebSocket` mark each connection's traffic class (`Socket.setTypeOfService`) before they write. macOS
 * answers `EINVAL` for any option set on a socket both ends of which are shut, and undici 7.30.1 and older, like early 8.x, let that
 * throw out of an event handler: an uncaught exception, which no caller of `fetch` can catch and which ends the process. A
 * restarting `notre serve` drops its unused connections exactly there. The mark is a hint, so only its refusal is dropped,
 * as undici does itself since 7.30.2 (Node 24.22.3) and #5547; the write that follows reports the reset as usual
 * (`ECONNRESET`, a WebSocket `error`), and the caller's own reconnect or typed error takes over.
 *
 * Called by the entry points and the test workers. Delete it once the Macs run a Node that carries the fix (24.22.3 or newer):
 * `connect-reset.test.ts` fails there from that day on (worklist ^n24t5s5k).
 */
export const surviveConnectReset = (): void => {
  if (installed) return
  installed = true
  subscribe('undici:client:connected', message => {
    if (typeof message !== 'object' || message === null || !('socket' in message)) return
    const { socket } = message
    if (typeof socket !== 'object' || socket === null || !('setTypeOfService' in socket) || typeof socket.setTypeOfService !== 'function') return
    const mark = socket.setTypeOfService.bind(socket)
    socket.setTypeOfService = (typeOfService: number) => {
      try {
        mark(typeOfService)
      } catch (error) {
        if (!isRefusedMark(error)) throw error
      }
      return socket
    }
  })
}

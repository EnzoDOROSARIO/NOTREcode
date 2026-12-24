// oxlint-disable-next-line no-restricted-imports -- a server that resets each connection as it arrives: Effect's servers offer no reset.
import { createServer } from 'node:net'
// oxlint-disable-next-line no-restricted-imports -- it runs beside the held main thread, which only another thread can do.
import { parentPort, workerData } from 'node:worker_threads'

/** Resets every connection and counts it in the shared `workerData` once its socket is gone. */
const resets = new Int32Array(workerData)
const server = createServer(socket => {
  socket.on('error', () => undefined)
  socket.on('close', () => {
    Atomics.add(resets, 0, 1)
    Atomics.notify(resets, 0)
  })
  socket.resetAndDestroy()
})
server.listen(0, '127.0.0.1', () => {
  const address = server.address()
  if (address instanceof Object) parentPort?.postMessage(address.port)
})

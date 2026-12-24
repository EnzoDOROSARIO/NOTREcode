// oxlint-disable-next-line no-restricted-imports -- the moment under test is this channel's: after `connect`, before the first write.
import { subscribe } from 'node:diagnostics_channel'
// oxlint-disable-next-line no-restricted-imports -- the server must reset the connection while this thread is held.
import { Worker } from 'node:worker_threads'
import { surviveConnectReset } from '../../src/connect-reset.ts'

/** Dials a server that resets each connection before the first write on it; prints how the dials ended and what nobody caught. */
const [kind, attempts, mode] = process.argv.slice(2)
if (mode === 'guarded') surviveConnectReset()

const shared = new SharedArrayBuffer(4)
const resets = new Int32Array(shared)
const server = new Worker(new URL('./connect-reset-server.ts', import.meta.url), { workerData: shared })
const port = await new Promise<unknown>(resolve => server.once('message', resolve))

let seen = 0
subscribe('undici:client:connected', () => {
  Atomics.wait(resets, 0, seen, 2_000)
  seen = Atomics.load(resets, 0)
})
const uncaught: Array<string> = []
process.on('uncaughtException', error => uncaught.push(error.message))

const dial = () =>
  kind === 'fetch'
    ? fetch(`http://127.0.0.1:${port}/`).then(
        () => false,
        () => true,
      )
    : new Promise<boolean>(resolve => {
        const socket = new WebSocket(`ws://127.0.0.1:${port}/`)
        socket.addEventListener('error', () => resolve(true))
        socket.addEventListener('open', () => resolve(false))
      })
let failed = 0
for (let attempt = 0; attempt < Number(attempts); attempt += 1) if (await dial()) failed += 1
console.log(JSON.stringify({ failed, uncaught }))
await server.terminate()
process.exit(0)

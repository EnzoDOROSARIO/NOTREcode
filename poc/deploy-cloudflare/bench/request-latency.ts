import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Context, Effect, Exit, Layer, Scope } from 'effect'
import { HttpServer } from 'effect/http'
import { unstable_startWorker } from 'wrangler'
import { buildWorker } from '../src/build-worker.ts'
import { nodeServerLayer } from '../src/node-server.ts'

const requests = 500
type Send = (path: string, body: string) => Promise<Response>

const measure = async (profile: string, send: Send) => {
  const timings: Array<number> = []
  for (let index = 0; index < requests; index++) {
    const started = performance.now()
    const response = await send('/invoke/threads.create', JSON.stringify({ title: `t${index}`, project: 'bench' }))
    await response.arrayBuffer()
    timings.push(performance.now() - started)
  }
  const listStarted = performance.now()
  const listed: Array<unknown> = await (await send('/invoke/threads.list', JSON.stringify({ project: 'bench' }))).json()
  const listMs = performance.now() - listStarted
  timings.sort((left, right) => left - right)
  const at = (quantile: number) => (timings[Math.floor(quantile * (timings.length - 1))] ?? 0).toFixed(2)
  console.log(`${profile}: ${requests} sequential threads.create p50=${at(0.5)}ms p99=${at(0.99)}ms; threads.list(${listed.length}) ${listMs.toFixed(1)}ms`)
}

const directory = mkdtempSync(join(tmpdir(), 'maocode-bench-'))
const scope = Effect.runSync(Scope.make())
const services = await Effect.runPromise(Layer.buildWithScope(nodeServerLayer({ databasePath: join(directory, 'bench.db'), port: 0 }), scope))
const address = Context.get(services, HttpServer.HttpServer).address
const base = `http://127.0.0.1:${address._tag === 'UnixPathAddress' ? 0 : address.port}`
await measure('node (NodeHttpServer + @effect/sql-sqlite-node)', (path, body) => fetch(`${base}${path}`, { method: 'POST', body }))
await Effect.runPromise(Scope.close(scope, Exit.void))

const bundle = await buildWorker({ minify: true })
console.log(`bundle ${bundle.bytes} B (${bundle.gzipBytes} B gzip) in ${bundle.milliseconds}ms`)
const startedAt = performance.now()
const worker = await unstable_startWorker({
  config: fileURLToPath(new URL('../wrangler.jsonc', import.meta.url)),
  dev: { server: { port: 0 }, inspector: false, persist: join(directory, 'workerd'), logLevel: 'warn' },
})
await worker.ready
console.log(`workerd ready in ${Math.round(performance.now() - startedAt)}ms (cold)`)
const url = String(await worker.url)
await measure('workerd (Worker -> DO SQLite, via local HTTP)', (path, body) => fetch(new URL(path, url), { method: 'POST', body }))
await worker.dispose()
rmSync(directory, { recursive: true, force: true })

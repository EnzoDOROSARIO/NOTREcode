import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { unstable_startWorker } from 'wrangler'
import { buildWorker } from '../src/build-worker.ts'
import { startNodeServer } from '../src/node-server.ts'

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
const node = startNodeServer({ databasePath: join(directory, 'bench.db'), port: 0 })
const base = `http://127.0.0.1:${await node.listening}`
await measure('node (node:http + node:sqlite)', (path, body) => fetch(`${base}${path}`, { method: 'POST', body }))
await node.close()

await buildWorker({ minify: true })
const worker = await unstable_startWorker({
  config: fileURLToPath(new URL('../wrangler.jsonc', import.meta.url)),
  dev: { server: { port: 0 }, inspector: false, persist: join(directory, 'workerd'), logLevel: 'warn' },
})
await worker.ready
const url = String(await worker.url)
await measure('workerd (Worker -> DO SQLite, via local HTTP)', (path, body) => fetch(new URL(path, url), { method: 'POST', body }))
await worker.dispose()
rmSync(directory, { recursive: true, force: true })

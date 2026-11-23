/**
 * Boot time of the local profile (config, SQLite, kernel with the built-ins, recovery forked) on a fresh home.
 * `node packages/runtime/bench/boot.ts [runs] [pluginLoad]`; pluginLoad is `off` (one-shot CLI) or `once` (plugin host).
 * The first boot of a process includes module evaluation and migrations; later boots reuse the home (warm).
 */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { NodeServices } from '@effect/platform-node'
import { ConfigProvider, Effect, Layer } from 'effect'

const runs = Number(process.argv[2] ?? 20)
const pluginLoad = process.argv[3] === 'once' ? 'once' : 'off'
const home = mkdtempSync(join(tmpdir(), 'maocode-boot-'))

const importStart = performance.now()
const { local, Runtime } = await import('../src/index.ts')
const importMillis = performance.now() - importStart

const bootOnce = Effect.gen(function* () {
  const runtime = yield* Runtime
  return (yield* runtime.info).bootMillis ?? Number.NaN
}).pipe(
  Effect.provide(
    local({ project: null, pluginLoad }).pipe(
      Layer.provide(Layer.mergeAll(NodeServices.layer, ConfigProvider.layer(ConfigProvider.fromEnv({ env: { MAOCODE_HOME: home } })))),
    ),
  ),
)

const samples: Array<number> = []
for (let index = 0; index < runs; index++) {
  const start = performance.now()
  const reported = await Effect.runPromise(bootOnce)
  samples.push(performance.now() - start)
  if (index === 0) console.log(`first boot: ${samples[0]?.toFixed(1)} ms wall, ${reported} ms reported (migrations, first module evaluation)`)
}
rmSync(home, { recursive: true, force: true })

const warm = samples.slice(1).toSorted((a, b) => a - b)
const at = (q: number) => warm[Math.min(warm.length - 1, Math.floor(q * warm.length))]?.toFixed(1)
console.log(`import @maocode/runtime: ${importMillis.toFixed(1)} ms`)
console.log(`warm boot (pluginLoad=${pluginLoad}, ${warm.length} runs): median ${at(0.5)} ms, p95 ${at(0.95)} ms, min ${warm[0]?.toFixed(1)} ms`)

/**
 * Bookkeeping the plugin host keeps across hot reloads.
 *
 *   node --expose-gc verification/bench/perf-hunt/reload-defect-map.ts [reloads=100]
 *
 * Each round saves a new version of a plugin whose impl throws, calls it once, and prints how many defect counters the
 * host retains plus the heap after GC. A host that keeps a counter per version ever served grows by one entry per save;
 * one that keeps a counter per served version stays flat. JSON line, no timing assertion.
 */
import * as NodeServices from '@effect/platform-node/NodeServices'
import { contribute } from '@notrecode/kernel/contribution'
import { makeKernel } from '@notrecode/kernel/kernel'
import { defineOperation } from '@notrecode/kernel/operation'
import { definePlugin } from '@notrecode/kernel/plugin'
import { makePluginHost } from '../../../packages/plugin-host/src/index.ts'
import * as Digest from 'effect/crypto/Digest'
import { Effect, FileSystem, Layer, Path, Schema } from 'effect'

const reloads = Number(process.argv[2] ?? 100)

const explode = defineOperation({ id: 'hunt.explode', kind: 'query', input: Schema.Struct({}), output: Schema.String })

const basePlugin = definePlugin({
  id: 'base',
  version: '1.0.0',
  operations: [explode],
  setup: Effect.succeed([contribute(explode).impl({ name: 'default', strength: 'default', run: () => Effect.succeed('calm') })]),
})

const pluginSource = (token: string) => `
import { contribute } from '@notrecode/kernel/contribution'
import { defineOperation } from '@notrecode/kernel/operation'
import { definePlugin } from '@notrecode/kernel/plugin'
import { Effect, Schema } from 'effect'

// The same operation id the base declares: a contribution binds to it by id.
const explode = defineOperation({ id: 'hunt.explode', kind: 'query', input: Schema.Struct({}), output: Schema.String })

export default definePlugin({
  id: 'bomber',
  version: '1.0.${token}',
  setup: Effect.succeed([
    contribute(explode).impl({ name: 'bomb', run: () => Effect.sync(() => { throw new Error('boom ${token}') }) }),
  ]),
})
`

const heapMb = () => {
  // oxlint-disable-next-line antislop/no-passthrough-variable -- `--expose-gc` adds `gc` at runtime and no type declares it
  const withGc: typeof globalThis & { readonly gc?: () => void } = globalThis
  withGc.gc?.()
  return Math.round((process.memoryUsage().heapUsed / 1_048_576) * 100) / 100
}

const program = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const root = path.join(import.meta.dirname, '.runtime', `defects-${process.pid}`)
  const sources = [{ name: 'installation', directory: path.join(root, 'installation') }]
  yield* fs.makeDirectory(sources[0]!.directory, { recursive: true })
  yield* Effect.addFinalizer(() => Effect.ignore(fs.remove(root, { recursive: true })))
  const file = path.join(sources[0]!.directory, 'bomber.plugin.ts')
  const kernel = yield* makeKernel([basePlugin])
  const host = yield* makePluginHost({ kernel, sources, historyDirectory: path.join(root, 'history'), base: [basePlugin] })

  const start = heapMb()
  const sizes: Array<number> = []
  for (let round = 0; round < reloads; round++) {
    yield* fs.writeFileString(file, pluginSource(String(round)))
    yield* host.reload
    yield* Effect.exit(kernel.invoke(explode, {}))
    sizes.push((yield* host.defects).size)
  }

  const end = heapMb()
  return {
    reloads,
    defectEntries: sizes.at(-1) ?? 0,
    defectEntriesAtQuarter: sizes[Math.floor(reloads / 4) - 1] ?? 0,
    heapMbGrowth: Math.round((end - start) * 100) / 100,
    kbPerReload: reloads === 0 ? 0 : Math.round(((end - start) * 1024 * 100) / reloads) / 100,
  }
}).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeServices.layer, Digest.layerWebCrypto)))

Effect.runPromise(program).then(result => console.log(JSON.stringify(result)))

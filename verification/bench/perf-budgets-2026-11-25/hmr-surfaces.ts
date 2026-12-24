/**
 * Hot reload per surface: how long a long-lived surface takes to show a plugin the kernel now serves.
 *
 *   node verification/bench/perf-budgets-2026-11-25/hmr-surfaces.ts [samples=5] [mcp|tui|all]
 *
 * The floor is `hmr.ts` (file save → a new generation serves, < 500 ms). These two measure what a surface does with that
 * generation, from the write to the moment its own output changes: an MCP client's `notifications/tools/list_changed`
 * followed by a `tools/list` that holds the new tool, and a TUI palette frame that lists it. Neither polls or sleeps: each
 * sample waits on the client's notification queue or on the next frame the loop draws.
 *
 * The TUI half drives the terminal through `apps/tui/test/harness.ts` (the same keypress and frame driver its tests use),
 * so its numbers are the model and render loop's, not a PTY's. Both halves use a scratch home under /tmp, so nothing
 * touches a real installation, and the plugin files import notrecode and Effect by absolute file URL, so they resolve like
 * an installed plugin without writing into the repo. Appends JSON lines to results/hmr-surfaces.jsonl.
 */
import * as NodeServices from '@effect/platform-node/NodeServices'
import { makeKernel } from '../../../packages/kernel/src/kernel.ts'
import { definePlugin } from '../../../packages/kernel/src/plugin.ts'
import { makePluginHost } from '../../../packages/plugin-host/src/index.ts'
import { layerEnvSecrets } from '../../../packages/runtime-contracts/src/secrets.ts'
import { localConnection } from '../../../packages/sdk/src/index.ts'
import { SqlitePlatform } from '../../../packages/storage/src/platform-sqlite.ts'
import { mcpPlugin, mcpRegistrations } from '../../../plugins/mcp/src/index.ts'
import { Clock, ConfigProvider, Console, Effect, FileSystem, Layer, Option, Path, PubSub, Queue } from 'effect'
import * as Digest from 'effect/crypto/Digest'
import * as Terminal from 'effect/Terminal'
import { McpProtocol, McpTest } from 'effect/ai'
import { makeFrames, makeTestTerminal } from '../../../apps/tui/test/harness.ts'
import { runTui } from '../../../apps/tui/src/runtime.ts'
import { WallClock } from '@notrecode/runtime-contracts/wall-clock'

const ordered = (values: ReadonlyArray<number>) => values.toSorted((left, right) => left - right)
const medianOf = (values: ReadonlyArray<number>) => {
  const sorted = ordered(values)
  const middle = Math.floor(sorted.length / 2)
  return sorted.length === 0 ? Number.NaN : sorted.length % 2 === 0 ? ((sorted[middle - 1] ?? 0) + (sorted[middle] ?? 0)) / 2 : (sorted[middle] ?? Number.NaN)
}
const round = (value: number) => Math.round(value * 10) / 10
/** One surface's numbers: what it followed, and how long each save took to show up. */
interface SurfaceRecord {
  readonly entry: string
  readonly samples: number
  readonly medianMs: number
  readonly minMs: number
  readonly maxMs: number
  readonly samplesMs: ReadonlyArray<number>
}

const stats = (values: ReadonlyArray<number>) => ({
  medianMs: round(medianOf(values)),
  minMs: round(ordered(values)[0] ?? Number.NaN),
  maxMs: round(ordered(values)[values.length - 1] ?? Number.NaN),
  samplesMs: values.map(value => round(value)),
})

const kernelUrl = (module: string) => import.meta.resolve(`../../../packages/kernel/src/${module}.ts`)
const exposureUrl = import.meta.resolve('@notrecode/runtime-contracts/exposure')
const effectUrl = import.meta.resolve('effect')

/** A plugin file exposing one tool, which a save adds to the catalog of a running surface. */
const pluginSource = (operation: string) => `import { contribute } from '${kernelUrl('contribution')}'
import { defineOperation } from '${kernelUrl('operation')}'
import { definePlugin } from '${kernelUrl('plugin')}'
import { exposeTools } from '${exposureUrl}'
import { Effect, Schema } from '${effectUrl}'

const ping = defineOperation({
  id: '${operation}',
  kind: 'query',
  description: 'A tool one save adds.',
  input: Schema.Struct({}),
  output: Schema.String,
})

export default definePlugin({
  id: 'bench-surface',
  version: '1.0.0',
  operations: [ping],
  setup: Effect.succeed([
    contribute(ping).impl({ name: 'pong', run: () => Effect.succeed('pong') }),
    exposeTools({ name: 'bench-surface', entries: [{ _tag: 'Tool', operation: '${operation}' }] }),
  ]),
})
`

/** What the MCP plugin's own setup needs: in-memory SQLite, the Node process spawner, and env secrets. */
const mcpServices = Layer.mergeAll(
  SqlitePlatform.node({ filename: ':memory:' }),
  NodeServices.layer,
  layerEnvSecrets().pipe(Layer.provide(ConfigProvider.layer(ConfigProvider.fromEnv({ env: {} })))),
)

const local = { id: 'bench', kind: 'human' as const }

/** Waits for one notification and reports how far off it is; anything but the expected method is a failure, not a sample. */
const nextNotification = (client: McpTest.Client, method: string) =>
  Effect.repeat(Queue.take(client.notifications), { until: notification => notification.method === method })

/** A save → the client's `list_changed` → a `tools/list` that holds the tool. Upload the tool name a save added. */
const mcpScenario = (samples: number, scratch: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const plugins = path.join(scratch, 'mcp', 'plugins')
    const history = path.join(scratch, 'mcp', 'history')
    yield* fs.makeDirectory(plugins, { recursive: true })
    const file = path.join(plugins, 'surface.plugin.ts')
    /** The plugins the kernel keeps serving whatever the source holds: `tools.list` and the other operations MCP reads. */
    const plugins_ = [definePlugin({ id: 'base', version: '1.0.0', setup: Effect.succeed([]) }), mcpPlugin({ defaultExposures: false })]
    const kernel = yield* makeKernel(plugins_)
    const host = yield* makePluginHost({ kernel, base: plugins_, sources: [{ name: 'bench', directory: plugins }], historyDirectory: history })
    const client = yield* McpTest.makeClient(mcpRegistrations({ kernel, onBehalfOf: local }), { protocols: [McpProtocol.v2025_11_25] })
    // Subscribe before the first save: a reload outcome from a warmup must not be mistaken for the next one.
    const outcomes = yield* host.subscribe
    yield* Effect.forkScoped(host.watch)
    const listed = (operation: string) => Effect.map(client.listTools(), tools => tools.tools.some(tool => tool.name === operation))
    /** Outcomes queue on the subscription: drop what the previous sample left. */
    const drain = PubSub.take(outcomes).pipe(Effect.timeoutOption('2 millis'), Effect.repeat({ until: Option.isNone }))

    const waitForTool = (operation: string) =>
      Effect.gen(function* () {
        for (let attempt = 0; attempt < 20; attempt++) {
          yield* nextNotification(client, 'notifications/tools/list_changed').pipe(Effect.timeoutOption('150 millis'))
          if (yield* listed(operation)) return
        }
        return yield* Effect.die(new Error(`tools/list never listed ${operation}`))
      })

    // A warmup save: `fs.watch` gives no ready signal, so the first write only arms it.
    yield* fs.writeFileString(file, pluginSource('bench.ping-warmup'))
    yield* waitForTool('bench.ping-warmup')

    const measured: Array<number> = []
    for (let sample = 0; sample < samples; sample++) {
      const operation = `bench.ping-${sample}`
      yield* drain
      const started = yield* Clock.currentTimeMillis
      yield* fs.writeFileString(file, pluginSource(operation))
      yield* waitForTool(operation)
      measured.push((yield* Clock.currentTimeMillis) - started)
    }

    return { entry: 'plugin save → MCP client lists the new tool (list_changed + tools/list)', samples: measured.length, ...stats(measured) }
  }).pipe(Effect.provide(mcpServices))

/** A save → the next TUI frame whose palette lists the new tool. The palette stays open across the generation. */
const tuiScenario = (samples: number, scratch: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const home = path.join(scratch, 'tui', 'home')
    const plugins = path.join(home, 'plugins')
    yield* fs.makeDirectory(plugins, { recursive: true })
    const file = path.join(plugins, 'surface.plugin.ts')
    const connection = localConnection({ home, project: null, pluginLoad: 'watch', capabilities: [] })
    yield* Effect.addFinalizer(() => connection.close)
    const term = yield* makeTestTerminal({ columns: 100, rows: 30 })
    const frames = yield* makeFrames
    yield* runTui({ connection, color: 'none', onFrame: frames.onFrame }).pipe(Effect.provideService(Terminal.Terminal, term.terminal), Effect.forkScoped)
    yield* frames.until(seen => seen.model.connection === 'ready')
    // One palette, filtered to the bench tools, opened before the first save and left open: every sample adds a row to it.
    yield* term.press('ctrl+p')
    yield* term.type('bench.ping')

    const waitForFrame = (operation: string) => frames.until(seen => seen.model.overlay._tag === 'Palette' && seen.text.includes(operation))

    // A warmup save, so the plugin host's watcher is armed and the first generation is not a sample.
    yield* fs.writeFileString(file, pluginSource('bench.ping-warmup'))
    yield* waitForFrame('bench.ping-warmup')

    const measured: Array<number> = []
    for (let sample = 0; sample < samples; sample++) {
      const operation = `bench.ping-${sample}`
      const started = yield* Clock.currentTimeMillis
      yield* fs.writeFileString(file, pluginSource(operation))
      yield* waitForFrame(operation)
      measured.push((yield* Clock.currentTimeMillis) - started)
    }

    return { entry: 'plugin save → TUI palette frame lists the new tool', samples: measured.length, ...stats(measured) }
  }).pipe(Effect.provide(NodeServices.layer))

const program = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const args = globalThis.process?.argv.slice(2) ?? []
  const samples = Number(args[0] ?? '5')
  const which = args[1] ?? 'all'
  const here = path.dirname(yield* path.fromFileUrl(new URL(import.meta.url)))
  const scratch = path.join('/tmp', 'notre-perf-budgets-2026-11-25', 'work', `surfaces-${WallClock.currentTimeMillis()}`)
  yield* fs.makeDirectory(scratch, { recursive: true })
  yield* Effect.addFinalizer(() => Effect.ignore(fs.remove(scratch, { recursive: true })))

  const records: Array<SurfaceRecord> = []
  if (which !== 'tui') records.push(yield* mcpScenario(samples, scratch))
  if (which !== 'mcp') records.push(yield* tuiScenario(samples, scratch))

  yield* fs.makeDirectory(path.join(here, 'results'), { recursive: true })
  for (const record of records) {
    const line = JSON.stringify({ at: new Date(yield* Clock.currentTimeMillis).toISOString(), ...record })
    yield* Console.log(line)
    yield* fs.writeFileString(path.join(here, 'results', 'hmr-surfaces.jsonl'), `${line}\n`, { flag: 'a' })
  }
}).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeServices.layer, Digest.layerWebCrypto)))

await Effect.runPromise(program)

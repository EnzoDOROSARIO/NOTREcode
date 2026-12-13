import * as NodeServices from '@effect/platform-node/NodeServices'
import { makeKernel } from '@notrecode/kernel/kernel'
import { Clock, Console, Effect, FileSystem, Path, Random, Schema } from 'effect'
import * as Digest from 'effect/crypto/Digest'
import { makePluginHost, type ReloadOutcome } from '../../../src/index.ts'
import { probe } from './probe.ts'

/**
 * The child that answers what a running process cannot ask itself: are retired plugin generations collectable?
 *
 * It boots a kernel and the plugin host on one source directory, then hot-swaps a trusted in-process plugin
 * `swaps` times. The kernel and the host stay live, exactly as they do in a long-lived `notre serve`: only the retired
 * generations must be free. Each swap's `setup` allocates a token (`./probe.ts`) that nothing but that generation's
 * contribution refers to, so a token the collector reaches proves the generation around it was released.
 *
 * Run: `node --expose-gc packages/plugin-host/test/fixtures/generation-collect/child.ts [--swaps 50]`. It prints one JSON
 * line. The ESM module record of a swapped file cannot be unloaded (that is the language, not a holder), so what this
 * measures is what notrecode holds: the setup state, contributions and scopes of each retired generation.
 */

class CollectFailed extends Schema.TaggedError<CollectFailed>()('CollectFailed', {
  reason: Schema.String,
  hint: Schema.String.pipe(
    Schema.withConstructorDefault(
      Effect.succeed('Run the child by hand to see the full stack: node --expose-gc packages/plugin-host/test/fixtures/generation-collect/child.ts'),
    ),
  ),
}) {}

/** The plugin a swap serves: one operation whose answer names the version that allocated it. */
const pluginSource = (version: string, probeUrl: string) => `
import { contribute } from '@notrecode/kernel/contribution'
import { defineOperation } from '@notrecode/kernel/operation'
import { definePlugin } from '@notrecode/kernel/plugin'
import { Effect, Schema } from 'effect'
import { probe } from '${probeUrl}'

const ping = defineOperation({ id: 'generation-collect.ping', kind: 'query', input: Schema.Struct({}), output: Schema.String })

export default definePlugin({
  id: 'generation-collect',
  version: '${version}',
  operations: [ping],
  setup: Effect.sync(() => {
    const token = probe.track('${version}')
    return [contribute(ping).impl({ name: 'v', run: () => Effect.succeed(token.version) })]
  }),
})
`

const swapsOf = (args: ReadonlyArray<string>) => {
  const index = args.indexOf('--swaps')
  const parsed = Number(index === -1 ? undefined : args[index + 1])
  return Number.isInteger(parsed) && parsed > 1 ? parsed : 50
}

/** One macrotask: `FinalizationRegistry` cleanup callbacks are queued as a task, never as a microtask. */
// oxlint-disable-next-line notrecode/no-wall-clock-in-tests -- a zero-delay macrotask, not a wait: no Effect primitive yields to the task queue
const turn = Effect.promise(() => new Promise<void>(resolve => setTimeout(resolve, 0)))

/**
 * A forced full collection, then one turn for the cleanup callbacks to run. Repeated until every retired token is
 * collected or the rounds run out: V8 collecting an unreachable object is not something a test can wait on a signal for.
 */
const collect = (expected: number) =>
  Effect.gen(function* () {
    for (let round = 0; round < 30 && probe.collected().length < expected; round++) {
      globalThis.gc?.()
      yield* turn
    }
  })

const run = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  if (globalThis.gc === undefined)
    return yield* new CollectFailed({
      reason: 'the child needs the V8 GC hook to force a collection',
      hint: 'Run it with `node --expose-gc`; the child, never the process that starts it, is the one that needs the hook.',
    })
  const swaps = swapsOf(global.process.argv)
  // Inside this package, so the plugin files resolve `@notrecode/kernel` and `effect` like an installed plugin does.
  const root = path.join(import.meta.dirname, '.runtime', `${yield* Clock.currentTimeMillis}-${(yield* Random.next).toString(36).slice(2)}`)
  const source = path.join(root, 'installation')
  const file = path.join(source, 'collect.plugin.ts')
  const probeUrl = (yield* Effect.orDie(path.toFileUrl(path.join(import.meta.dirname, 'probe.ts')))).href
  yield* fs.makeDirectory(source, { recursive: true })
  return yield* Effect.ensuring(
    Effect.gen(function* () {
      const kernel = yield* makeKernel([])
      const host = yield* makePluginHost({
        kernel,
        sources: [{ name: 'installation', directory: source }],
        historyDirectory: path.join(root, 'history'),
        base: [],
      })
      for (let index = 1; index <= swaps; index++) {
        const version = `1.0.${index}`
        yield* fs.writeFileString(file, pluginSource(version, probeUrl))
        const outcome: ReloadOutcome = yield* host.reload
        if (outcome._tag !== 'Reloaded')
          return yield* new CollectFailed({
            reason: `swap ${index} did not serve: ${outcome._tag}${'reason' in outcome ? ` (${outcome.reason})` : ''}`,
            hint: 'Fix why the fixture plugin stops loading; the test proves collection, not loading.',
          })
        const served = yield* kernel.invokeEncoded('generation-collect.ping', {})
        if (served !== version)
          return yield* new CollectFailed({
            reason: `swap ${index} served ${String(served)} instead of ${version}`,
            hint: 'Fix why the fixture plugin stops loading; the test proves collection, not loading.',
          })
      }
      const generation = yield* kernel.generation
      // Only the generations that retired are under test: the serving one keeps its token, and the kernel stays live.
      yield* collect(swaps - 1)
      const registered = probe.registered()
      const collected = new Set(probe.collected())
      const retained = registered.filter(version => !collected.has(version))
      yield* Console.log(JSON.stringify({ swaps, generation: generation.id, registered: registered.length, collected: collected.size, retained }))
    }),
    fs.remove(root, { recursive: true, force: true }).pipe(Effect.ignore),
  )
})

await Effect.runPromise(
  run.pipe(
    Effect.catchTag('CollectFailed', error =>
      Effect.gen(function* () {
        yield* Console.log(JSON.stringify({ failed: error.reason, hint: error.hint }))
        global.process.exitCode = 1
      }),
    ),
    Effect.scoped,
    Effect.provide(NodeServices.layer),
    Effect.provide(Digest.layerWebCrypto),
  ),
)

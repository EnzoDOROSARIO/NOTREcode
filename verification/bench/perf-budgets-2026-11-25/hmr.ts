/**
 * Local plugin HMR: edit a trusted plugin file on disk, time until the new generation serves it.
 *
 *   node verification/bench/perf-budgets-2026-11-25/hmr.ts [reloads=10]
 *
 * The budget is plans/03-harness.md "Performance budgets": local plugin HMR < 500 ms. This measures the real path the
 * runtime uses (`makePluginHost` with `fs.watch`, 30 ms debounce, make-before-break import + kernel swap), from
 * `writeFileString` to the `Reloaded` outcome. It also reports the floor (`host.reload` called directly, no watcher), so
 * a slow edit pass can be told apart from a slow watch. The plugin file lives under a scratch directory in /tmp, so
 * nothing touches a real installation, and it imports kernel and Effect by absolute file URL, so it resolves like an
 * installed plugin without writing into the repo. Appends JSON lines to `results/hmr.jsonl`.
 */
import * as NodeServices from '@effect/platform-node/NodeServices'
import { Clock, Console, Effect, FileSystem, Layer, Option, Path, PubSub } from 'effect'
import * as Digest from 'effect/crypto/Digest'
import { makeKernel } from '../../../packages/kernel/src/kernel.ts'
import { definePlugin } from '../../../packages/kernel/src/plugin.ts'
import { makePluginHost } from '../../../packages/plugin-host/src/index.ts'

const ordered = (values: ReadonlyArray<number>) => values.toSorted((left, right) => left - right)
const medianOf = (values: ReadonlyArray<number>) => {
  const sorted = ordered(values)
  const middle = Math.floor(sorted.length / 2)
  return sorted.length === 0 ? Number.NaN : sorted.length % 2 === 0 ? ((sorted[middle - 1] ?? 0) + (sorted[middle] ?? 0)) / 2 : (sorted[middle] ?? Number.NaN)
}
const round = (value: number) => Math.round(value * 10) / 10
const stats = (values: ReadonlyArray<number>) => ({
  medianMs: round(medianOf(values)),
  minMs: round(ordered(values)[0] ?? Number.NaN),
  maxMs: round(ordered(values)[values.length - 1] ?? Number.NaN),
  samplesMs: values.map(value => round(value)),
})

const pluginSource = ({
  kernelUrl,
  effectUrl,
  version,
}: {
  kernelUrl: string
  effectUrl: string
  version: string
}) => `import { definePlugin } from '${kernelUrl}'
import { Effect } from '${effectUrl}'
import { WallClock } from '@notrecode/runtime-contracts/wall-clock'

export default definePlugin({ id: 'bench', version: '${version}', setup: Effect.succeed([]) })
`

const program = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const reloads = Number(globalThis.process?.argv[2] ?? '10')
  const here = path.dirname(yield* path.fromFileUrl(new URL(import.meta.url)))
  const repo = path.resolve(here, '../../..')
  // Scratch lives under /tmp, never in the committed working copy.
  const root = path.join('/tmp/notre-perf-budgets-2026-11-25', 'work', `hmr-${WallClock.currentTimeMillis()}`)
  const plugins = path.join(root, 'plugins')
  const history = path.join(root, 'history')
  yield* fs.makeDirectory(plugins, { recursive: true })
  yield* Effect.addFinalizer(() => Effect.ignore(fs.remove(root, { recursive: true })))
  const file = path.join(plugins, 'bench.plugin.ts')
  const kernelUrl = import.meta.resolve('../../../packages/kernel/src/plugin.ts')
  const effectUrl = import.meta.resolve('effect')

  const base = definePlugin({ id: 'base', version: '1.0.0', setup: Effect.succeed([]) })
  const kernel = yield* makeKernel([base])
  const host = yield* makePluginHost({
    kernel,
    base: [base],
    sources: [{ name: 'bench', directory: plugins }],
    historyDirectory: history,
    debounce: '30 millis',
  })
  // Subscribe before acting: the outcomes of the reloads below arrive on this subscription.
  const outcomes = yield* host.subscribe
  const write = (version: string) => fs.writeFileString(file, pluginSource({ kernelUrl, effectUrl, version }))
  const expectReloaded = (effect: Effect.Effect<Awaited<ReturnType<typeof host.reload>>, never, never>) =>
    effect.pipe(
      Effect.flatMap(outcome =>
        outcome._tag === 'Reloaded' ? Effect.succeed(outcome) : Effect.die(new Error(`expected Reloaded, got ${outcome._tag}: ${JSON.stringify(outcome)}`)),
      ),
    )
  // Baseline: the first load of the process (not on probation, no watcher yet).
  yield* write('1.0.0')
  yield* expectReloaded(host.reload)

  // The floor: import + check + kernel swap, no watcher.
  const manual: number[] = []
  for (let round = 0; round < reloads; round++) {
    yield* write(`1.1.${round}`)
    const started = yield* Clock.currentTimeMillis
    yield* expectReloaded(host.reload)
    manual.push((yield* Clock.currentTimeMillis) - started)
  }

  // HMR end to end: save with the watcher running, time until the new generation serves. The first save only arms
  // `fs.watch` (no ready signal), so it is a discarded warmup; every measured save is one write and one wait.
  yield* Effect.forkScoped(host.watch)
  const waitForReload = Effect.gen(function* () {
    for (let attempt = 0; attempt < 20; attempt++) {
      const outcome = yield* PubSub.take(outcomes).pipe(Effect.timeoutOption('150 millis'))
      if (Option.isNone(outcome)) continue
      if (outcome.value._tag === 'Unchanged') continue
      if (outcome.value._tag !== 'Reloaded')
        return yield* Effect.die(new Error(`expected Reloaded, got ${outcome.value._tag}: ${JSON.stringify(outcome.value)}`))
      return outcome.value
    }
    return yield* Effect.die(new Error('no reload outcome after 20 takes'))
  })
  yield* write('2.0.warmup')
  yield* waitForReload
  /** Outcomes queue on the subscription; an old one must not be mistaken for the edit just made. */
  const drain = PubSub.take(outcomes).pipe(Effect.timeoutOption('2 millis'), Effect.repeat({ until: Option.isNone }))
  const generationVersion = (id: string) => Effect.map(kernel.generation, generation => generation.plugins.find(plugin => plugin.id === id)?.version)
  const watched: number[] = []
  for (let round = 0; round < reloads; round++) {
    const version = `2.1.${round}`
    yield* drain
    const started = yield* Clock.currentTimeMillis
    yield* write(version)
    yield* waitForReload
    const served = yield* generationVersion('bench')
    if (served?.startsWith(`${version}+`) !== true) yield* Effect.die(new Error(`the new generation does not serve ${version}: ${served ?? 'no bench plugin'}`))
    watched.push((yield* Clock.currentTimeMillis) - started)
  }

  const manualRecord = {
    at: new Date(yield* Clock.currentTimeMillis).toISOString(),
    entry: 'local plugin reload without the watcher (host.reload)',
    reloads,
    ...stats(manual),
  }
  const record = { at: manualRecord.at, entry: 'local plugin HMR (file save → new generation serves)', reloads, ...stats(watched) }
  yield* fs.makeDirectory(path.join(here, 'results'), { recursive: true })
  for (const line of [JSON.stringify(record), JSON.stringify(manualRecord)]) {
    yield* Console.log(line)
    yield* fs.writeFileString(path.join(here, 'results', 'hmr.jsonl'), `${line}\n`, { flag: 'a' })
  }
  yield* Console.log(`repo ${repo}`)
}).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeServices.layer, Digest.layerWebCrypto)))

await Effect.runPromise(program)

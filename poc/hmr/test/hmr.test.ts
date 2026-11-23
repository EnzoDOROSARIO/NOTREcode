import { NodeServices } from '@effect/platform-node'
import { assert, describe, it } from '@effect/vitest'
import { makeKernel } from '@maocode/kernel'
import { Effect, FileSystem, Fiber, Layer, Option, Path, Queue, Stream } from 'effect'
import * as Digest from 'effect/crypto/Digest'
import { basePlugin, greet, ticker } from '../src/contracts.ts'
import { makeHotPlugins, pluginsHistory, pluginsRevert, type ReloadOutcome } from '../src/hot-plugins.ts'

const platform = Layer.mergeAll(NodeServices.layer, Digest.layerWebCrypto)

/**
 * fs.watch arms asynchronously and gives no ready signal, so an edit can land before it. Re-apply the edit until the
 * watcher reports an outcome: a bounded wait on a signal, not a sleep.
 */
const untilOutcome = <E, R>(edit: Effect.Effect<void, E, R>, outcomes: Queue.Queue<ReloadOutcome>) =>
  edit.pipe(
    // A save can fire the watcher twice; the second pass sees the same content and reports Unchanged. Skip those.
    Effect.andThen(Effect.timeoutOption(Effect.repeat(Queue.take(outcomes), { until: outcome => outcome._tag !== 'Unchanged' }), '100 millis')),
    Effect.flatMap(outcome => (Option.isSome(outcome) ? Effect.succeed(outcome.value) : Effect.fail('no outcome yet' as const))),
    Effect.retry({ times: 20 }),
  )

interface Version {
  readonly greeting: string
  readonly delayMillis?: number
  readonly tick?: string
  /** Throw from the implementation: a bug, not a typed failure. */
  readonly broken?: boolean
}

const pluginSource = (version: Version) => `
import { contribute, definePlugin } from '@maocode/kernel'
import { Effect } from 'effect'
import { greet, ticker } from '../../../src/contracts.ts'

export default definePlugin({
  id: 'greeter',
  version: '${version.greeting}',
  setup: Effect.succeed([
    contribute(greet).impl({
      name: 'custom',
      run: input => ${version.broken ? `Effect.sync(() => { throw new Error('bug in ${version.greeting}') })` : `Effect.as(Effect.sleep('${version.delayMillis ?? 0} millis'), '${version.greeting} ' + input.name)`},
    }),
    contribute(ticker).finalize({ name: 'label', map: value => Effect.succeed(value + ' (${version.tick ?? version.greeting})') }),
  ]),
})
`

/** A plugin directory inside the package (so plugin imports resolve) plus a history directory, both fresh per test. */
const workspace = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const root = path.join(import.meta.dirname, '..', '.runtime', `${Date.now()}-${Math.random().toString(36).slice(2)}`)
  const directory = path.join(root, 'plugins')
  yield* fs.makeDirectory(directory, { recursive: true })
  yield* Effect.addFinalizer(() => Effect.ignore(fs.remove(root, { recursive: true })))
  const write = (version: Version) => fs.writeFileString(path.join(directory, 'greeter.plugin.ts'), pluginSource(version))
  return { directory, history: path.join(root, 'history'), write }
})

describe('server plugin hot reload', () => {
  it.live('an edited plugin file becomes a new generation while in-flight calls and live subscriptions keep working', () =>
    Effect.gen(function* () {
      const ws = yield* workspace
      yield* ws.write({ greeting: 'hi', delayMillis: 200, tick: 'v1' })
      const kernel = yield* makeKernel([basePlugin])
      const hot = yield* makeHotPlugins({ kernel, directory: ws.directory, historyDirectory: ws.history, base: [basePlugin] })
      const firstLoad = yield* hot.reload
      assert.strictEqual(firstLoad._tag, 'Reloaded', JSON.stringify(firstLoad))
      assert.strictEqual(yield* kernel.invoke(greet, { name: 'ada' }), 'hi ada')

      const ticks = yield* Queue.unbounded<string>()
      const subscription = yield* kernel.stream(ticker, {}).pipe(
        Stream.runForEach(value => Queue.offer(ticks, value)),
        Effect.forkChild,
      )
      assert.strictEqual(yield* Queue.take(ticks), 'tick (v1)')

      const outcomes = yield* Queue.unbounded<ReloadOutcome>()
      const watcher = yield* hot.watch.pipe(
        Stream.runForEach(outcome => Queue.offer(outcomes, outcome)),
        Effect.forkChild,
      )
      // startImmediately runs the call up to its first await, so its plan is resolved before the edit lands.
      const inflight = yield* Effect.forkChild(kernel.invoke(greet, { name: 'old' }), { startImmediately: true })
      const reloaded = yield* untilOutcome(ws.write({ greeting: 'bonjour', tick: 'v2' }), outcomes)
      assert.strictEqual(reloaded._tag, 'Reloaded')
      assert.strictEqual(yield* kernel.invoke(greet, { name: 'ada' }), 'bonjour ada')
      assert.strictEqual(yield* Fiber.join(inflight), 'hi old', 'the in-flight call finished on the generation it started with')
      assert.strictEqual(yield* Queue.take(ticks), 'tick (v2)', 'the live subscription restarted on the new generation')

      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const broken = yield* untilOutcome(fs.writeFileString(path.join(ws.directory, 'greeter.plugin.ts'), 'export default {{{ not typescript'), outcomes)
      assert.strictEqual(broken._tag, 'Kept')
      assert.strictEqual(yield* kernel.invoke(greet, { name: 'ada' }), 'bonjour ada', 'a broken edit keeps the last good generation serving')

      yield* Fiber.interrupt(watcher)
      yield* Fiber.interrupt(subscription)
    }).pipe(Effect.provide(platform)),
  )

  it.live('a version that throws during probation is reverted automatically to the last good one; re-saving it is refused', () =>
    Effect.gen(function* () {
      const ws = yield* workspace
      yield* ws.write({ greeting: 'hi' })
      const kernel = yield* makeKernel([basePlugin])
      const hot = yield* makeHotPlugins({
        kernel,
        directory: ws.directory,
        historyDirectory: ws.history,
        base: [basePlugin],
        probation: { window: '2 seconds', maxDefects: 3 },
      })
      yield* hot.reload
      yield* ws.write({ greeting: 'oops', broken: true })
      assert.strictEqual((yield* hot.reload)._tag, 'Reloaded', 'a version that loads fine is accepted; only its behavior can condemn it')
      const reverted = yield* Effect.forkChild(Stream.runHead(Stream.filter(hot.events, outcome => outcome._tag === 'Reverted')), { startImmediately: true })
      for (let attempt = 0; attempt < 3; attempt++) assert.strictEqual((yield* Effect.exit(kernel.invoke(greet, { name: 'ada' })))._tag, 'Failure')
      assert.strictEqual(Option.getOrThrow(yield* Fiber.join(reverted))._tag, 'Reverted')
      assert.strictEqual(yield* kernel.invoke(greet, { name: 'ada' }), 'hi ada', 'the last good version serves again')

      const entries = yield* kernel.invoke(pluginsHistory, {})
      assert.deepStrictEqual(
        entries.map(entry => entry.status),
        ['good', 'reverted', 'active'],
      )
      assert.match(entries[1]?.reason ?? '', /3 defects during probation/)
      assert.strictEqual(entries[2]?.manifest, entries[0]?.manifest)

      const again = yield* hot.reload
      assert.strictEqual(again._tag, 'Kept', 'the file on disk is still the reverted version; it is not retried until it changes')
    }).pipe(Effect.provide(platform)),
  )

  it.live('an edit that keeps the declared version is still a new plan identity: reported as changed, and a pin on the old code drifts', () =>
    Effect.gen(function* () {
      const ws = yield* workspace
      yield* ws.write({ greeting: 'hi' })
      const kernel = yield* makeKernel([basePlugin])
      const hot = yield* makeHotPlugins({ kernel, directory: ws.directory, historyDirectory: ws.history, base: [basePlugin] })
      const first = yield* hot.reload
      assert.deepStrictEqual(first._tag === 'Reloaded' ? first.changes : undefined, { added: ['greeter', 'plugin-history'], removed: [], changed: [] })
      const pin = yield* kernel.pin
      yield* ws.write({ greeting: 'hi', delayMillis: 1 })
      const edited = yield* hot.reload
      assert.deepStrictEqual(edited._tag === 'Reloaded' ? edited.changes : undefined, { added: [], removed: [], changed: ['greeter'] })
      assert.strictEqual(yield* kernel.invoke(greet, { name: 'a' }, { pin }), 'hi a', 'the retained generation serves its pin')
      yield* pin.release
      assert.strictEqual((yield* Effect.flip(kernel.invoke(greet, { name: 'a' }, { pin })))._tag, 'PlanDrift')
    }).pipe(Effect.provide(platform)),
  )

  it.live('any previous version can be restored on demand, including after a restart', () =>
    Effect.gen(function* () {
      const ws = yield* workspace
      const boot = Effect.gen(function* () {
        const kernel = yield* makeKernel([basePlugin])
        const hot = yield* makeHotPlugins({ kernel, directory: ws.directory, historyDirectory: ws.history, base: [basePlugin] })
        yield* hot.reload
        return kernel
      })
      yield* ws.write({ greeting: 'v1' })
      const first = yield* boot
      yield* ws.write({ greeting: 'v2' })
      const hot = yield* makeHotPlugins({ kernel: first, directory: ws.directory, historyDirectory: ws.history, base: [basePlugin] })
      yield* hot.reload
      assert.strictEqual(yield* first.invoke(greet, { name: 'a' }), 'v2 a')

      // A fresh process: a new kernel and loader reading the same history. v1's modules are not in memory any more.
      const restarted = yield* boot
      assert.strictEqual(yield* restarted.invoke(greet, { name: 'a' }), 'v2 a')
      const entries = yield* restarted.invoke(pluginsHistory, {})
      const v1 = entries.find(entry => entry.status !== 'rejected')
      assert.isDefined(v1)
      const refused = yield* Effect.flip(restarted.invoke(pluginsRevert, { to: v1?.id ?? 0, restoreFiles: false }))
      assert.strictEqual(refused._tag, 'RevertUnavailable')
      const reverted = yield* restarted.invoke(pluginsRevert, { to: v1?.id ?? 0, restoreFiles: true })
      assert.isAbove(reverted.generation, 0)
      assert.strictEqual(yield* restarted.invoke(greet, { name: 'a' }), 'v1 a')
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      assert.include(yield* fs.readFileString(path.join(ws.directory, 'greeter.plugin.ts')), "version: 'v1'", 'the files on disk are v1 again')
    }).pipe(Effect.provide(platform)),
  )
})

import { mkdir, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { assert, describe, it } from '@effect/vitest'
import { makeKernel } from '@maocode/kernel'
import { Effect, Fiber, Queue, Stream } from 'effect'
import { basePlugin, greet, ticker } from '../src/contracts.ts'
import { reloadFrom, watchPlugins } from '../src/plugin-loader.ts'

const directory = join(import.meta.dirname, '..', '.runtime', 'plugins')

const pluginSource = (options: { readonly greeting: string; readonly delayMillis: number; readonly tick: string }) => `
import { contribute, definePlugin } from '@maocode/kernel'
import { Effect, Stream } from 'effect'
import { greet, ticker } from '../../src/contracts.ts'

export default definePlugin({
  id: 'greeter',
  version: '${options.greeting}',
  setup: Effect.succeed([
    contribute(greet).impl({
      name: 'custom',
      run: input => Effect.as(Effect.sleep('${options.delayMillis} millis'), '${options.greeting} ' + input.name),
    }),
    contribute(ticker).finalize({ name: 'label', map: value => Effect.succeed(value + ' (${options.tick})') }),
  ]),
})
`

const writePlugin = (source: string) => Effect.promise(() => writeFile(join(directory, 'greeter.plugin.ts'), source))

describe('server plugin hot reload', () => {
  it.live('an edited plugin file becomes a new generation while in-flight calls and live subscriptions keep working', () =>
    Effect.gen(function* () {
      yield* Effect.promise(() => rm(directory, { recursive: true, force: true }).then(() => mkdir(directory, { recursive: true })))
      yield* writePlugin(pluginSource({ greeting: 'hi', delayMillis: 200, tick: 'v1' }))
      const kernel = yield* makeKernel([basePlugin])
      const first = yield* reloadFrom(kernel, directory, [basePlugin])
      assert.strictEqual(first._tag, 'Reloaded')
      assert.strictEqual(yield* kernel.invoke(greet, { name: 'ada' }).pipe(Effect.timeout('1 second')), 'hi ada')

      const ticks = yield* Queue.unbounded<string>()
      const subscription = yield* kernel.stream(ticker, {}).pipe(
        Stream.runForEach(value => Queue.offer(ticks, value)),
        Effect.forkChild,
      )
      assert.strictEqual(yield* Queue.take(ticks), 'tick (v1)')

      const outcomes = yield* Queue.unbounded<{ readonly _tag: string; readonly millis?: number; readonly reason?: string }>()
      const watcher = yield* watchPlugins(kernel, directory, [basePlugin]).pipe(
        Stream.runForEach(outcome => Queue.offer(outcomes, outcome)),
        Effect.forkChild,
      )
      // fs.watch arms when the watcher fiber first runs; give it time rather than racing the first edit.
      yield* Effect.sleep('200 millis')

      const inflight = yield* Effect.forkChild(kernel.invoke(greet, { name: 'old' }))
      yield* Effect.sleep('50 millis')
      const editedAt = performance.now()
      yield* writePlugin(pluginSource({ greeting: 'bonjour', delayMillis: 0, tick: 'v2' }))
      const reloaded = yield* Queue.take(outcomes)
      const visibleAfter = performance.now() - editedAt
      assert.strictEqual(reloaded._tag, 'Reloaded')

      assert.strictEqual(yield* kernel.invoke(greet, { name: 'ada' }), 'bonjour ada')
      assert.strictEqual(yield* Fiber.join(inflight), 'hi old', 'the in-flight call finished on the generation it started with')
      assert.strictEqual(yield* Queue.take(ticks), 'tick (v2)', 'the live subscription restarted on the new generation without being torn down')

      yield* writePlugin('export default {{{ not typescript')
      const broken = yield* Queue.take(outcomes)
      assert.strictEqual(broken._tag, 'Kept')
      assert.strictEqual(yield* kernel.invoke(greet, { name: 'ada' }), 'bonjour ada', 'a broken edit keeps the last good generation serving')

      console.log(`edit → new generation serving: ${visibleAfter.toFixed(1)} ms (reload itself ${reloaded.millis?.toFixed(1)} ms)`)
      assert.isBelow(visibleAfter, 500)
      yield* Fiber.interrupt(watcher)
      yield* Fiber.interrupt(subscription)
    }),
  )
})

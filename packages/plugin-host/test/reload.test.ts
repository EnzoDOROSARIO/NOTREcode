import { assert, describe, it } from '@effect/vitest'
import { Deferred, Effect, Fiber, FileSystem, Latch, Queue, Random, Stream } from 'effect'
import { pluginsHistory, pluginsOutcomes } from '../src/index.ts'
import { born, gates, greet, ticker } from './fixtures.ts'
import { expectTag, platform, untilOutcome, workspace } from './workspace.ts'

describe.concurrent('plugin host reload', () => {
  it.live('a saved edit in any watched directory becomes a new generation; in-flight calls and live subscriptions keep working', () =>
    Effect.gen(function* () {
      const ws = yield* workspace
      yield* ws.write('installation', 'greeter.plugin.ts', { greeting: 'hi', delayMillis: 200, tick: 'v1' })
      const { kernel, host } = yield* ws.boot()
      yield* expectTag(yield* host.reload, 'Reloaded')
      assert.strictEqual(yield* kernel.invoke(greet, { name: 'ada' }), 'hi ada')

      const ticks = yield* Queue.unbounded<string>()
      const subscription = yield* kernel.stream(ticker, {}).pipe(
        Stream.runForEach(value => Queue.offer(ticks, value)),
        Effect.forkChild,
      )
      assert.strictEqual(yield* Queue.take(ticks), 'tick (v1)')

      const outcomes = yield* host.subscribe
      const watcher = yield* Effect.forkChild(host.watch)
      // startImmediately runs the call up to its first await, so its plan is resolved before the edit lands.
      const inflight = yield* Effect.forkChild(kernel.invoke(greet, { name: 'old' }), { startImmediately: true })
      yield* expectTag(yield* untilOutcome(ws.write('installation', 'greeter.plugin.ts', { greeting: 'bonjour', tick: 'v2' }), outcomes), 'Reloaded')
      assert.strictEqual(yield* kernel.invoke(greet, { name: 'ada' }), 'bonjour ada')
      assert.strictEqual(yield* Fiber.join(inflight), 'hi old', 'the in-flight call finished on the generation it started with')
      assert.strictEqual(yield* Queue.take(ticks), 'tick (v2)', 'the live subscription restarted on the new generation')

      const added = yield* expectTag(yield* untilOutcome(ws.write('project', 'born.plugin.ts', { id: 'born', born: true }), outcomes), 'Reloaded')
      assert.deepStrictEqual(added.changes.added, ['born'], 'the project directory is watched too')

      const fs = yield* FileSystem.FileSystem
      const broken = yield* untilOutcome(fs.writeFileString(ws.fileOf('installation', 'greeter.plugin.ts'), 'export default {{{ not typescript'), outcomes)
      assert.include((yield* expectTag(broken, 'Kept')).reason, 'installation/greeter.plugin.ts')
      assert.strictEqual(yield* kernel.invoke(greet, { name: 'ada' }), 'bonjour ada', 'a broken edit keeps the last good generation serving')

      yield* Fiber.interrupt(watcher)
      yield* Fiber.interrupt(subscription)
    }).pipe(Effect.provide(platform)),
  )

  it.live('only changed files are imported; unchanged plugins keep their module', () =>
    Effect.gen(function* () {
      const ws = yield* workspace
      yield* ws.write('installation', 'born.plugin.ts', { id: 'born', born: true })
      yield* ws.write('project', 'greeter.plugin.ts', { greeting: 'hi' })
      const { kernel, host } = yield* ws.boot()
      const first = yield* expectTag(yield* host.reload, 'Reloaded')
      assert.deepStrictEqual(first.imported, ['installation/born.plugin.ts', 'project/greeter.plugin.ts'])
      const token = yield* kernel.invoke(born, {})

      yield* ws.write('project', 'greeter.plugin.ts', { greeting: 'hey' })
      const edited = yield* expectTag(yield* host.reload, 'Reloaded')
      assert.deepStrictEqual(edited.imported, ['project/greeter.plugin.ts'])
      assert.deepStrictEqual(edited.changes, { added: [], removed: [], changed: ['greeter'] })
      assert.strictEqual(yield* kernel.invoke(born, {}), token, 'the unchanged plugin is the same module instance')
      assert.strictEqual(yield* kernel.invoke(greet, { name: 'a' }), 'hey a')

      yield* ws.remove('project', 'greeter.plugin.ts')
      const removed = yield* expectTag(yield* host.reload, 'Reloaded')
      assert.deepStrictEqual([removed.imported, removed.changes.removed], [[], ['greeter']])
      assert.strictEqual(yield* kernel.invoke(greet, { name: 'a' }), 'hello a')
      assert.strictEqual((yield* host.reload)._tag, 'Unchanged')
    }).pipe(Effect.provide(platform)),
  )

  it.live('an edit that keeps the declared version is still a new plan identity: reported as changed, and a pin on the old code drifts', () =>
    Effect.gen(function* () {
      const ws = yield* workspace
      yield* ws.write('installation', 'greeter.plugin.ts', { greeting: 'hi' })
      const { kernel, host } = yield* ws.boot()
      const first = yield* expectTag(yield* host.reload, 'Reloaded')
      assert.deepStrictEqual(first.changes, { added: ['greeter', 'plugin-host'], removed: [], changed: [] })
      assert.match((yield* kernel.generation).plugins.find(plugin => plugin.id === 'greeter')?.version ?? '', /^hi\+[0-9a-f]{12}$/)
      const pin = yield* kernel.pin
      yield* ws.write('installation', 'greeter.plugin.ts', { greeting: 'hi', delayMillis: 1 })
      const edited = yield* expectTag(yield* host.reload, 'Reloaded')
      assert.deepStrictEqual(edited.changes, { added: [], removed: [], changed: ['greeter'] })
      assert.strictEqual(yield* kernel.invoke(greet, { name: 'a' }, { pin }), 'hi a', 'the retained generation serves its pin')
      yield* pin.release
      assert.strictEqual((yield* Effect.flip(kernel.invoke(greet, { name: 'a' }, { pin })))._tag, 'PlanDrift')
    }).pipe(Effect.provide(platform)),
  )

  it.live('a failing check export, a failing setup or a duplicate plugin id keeps the previous version serving', () =>
    Effect.gen(function* () {
      const ws = yield* workspace
      yield* ws.write('installation', 'greeter.plugin.ts', { greeting: 'hi' })
      const { kernel, host } = yield* ws.boot()
      yield* expectTag(yield* host.reload, 'Reloaded')

      yield* ws.write('installation', 'greeter.plugin.ts', { greeting: 'checked', check: { fail: 'database unreachable' } })
      assert.include((yield* expectTag(yield* host.reload, 'Kept')).reason, 'check failed: database unreachable')
      assert.strictEqual(yield* kernel.invoke(greet, { name: 'a' }), 'hi a')

      yield* ws.write('installation', 'greeter.plugin.ts', { greeting: 'setup', setupFails: true })
      assert.include((yield* expectTag(yield* host.reload, 'Kept')).reason, 'setup failed for installation/greeter.plugin.ts')
      assert.strictEqual(yield* kernel.invoke(greet, { name: 'a' }), 'hi a')
      assert.isTrue(
        (yield* kernel.generation).plugins.some(plugin => plugin.version.startsWith('hi+')),
        'the previous plugin set serves again',
      )

      yield* ws.write('installation', 'greeter.plugin.ts', { greeting: 'hi' })
      yield* ws.write('project', 'greeter.plugin.ts', { greeting: 'twin' })
      assert.include((yield* expectTag(yield* host.reload, 'Kept')).reason, 'both define plugin greeter')
      assert.strictEqual(yield* kernel.invoke(greet, { name: 'a' }), 'hi a')

      const statuses = (yield* kernel.invoke(pluginsHistory, {})).map(entry => entry.status)
      assert.deepStrictEqual(statuses, ['active', 'rejected', 'rejected', 'rejected'])
    }).pipe(Effect.provide(platform)),
  )

  it.live('the recovery operations stay reachable when the first load fails', () =>
    Effect.gen(function* () {
      const ws = yield* workspace
      yield* ws.write('installation', 'greeter.plugin.ts', { greeting: 'hi', check: { fail: 'nope' } })
      const { kernel, host } = yield* ws.boot()
      yield* expectTag(yield* host.reload, 'Kept')
      assert.deepStrictEqual(
        (yield* kernel.invoke(pluginsHistory, {})).map(entry => entry.status),
        ['rejected'],
      )
    }).pipe(Effect.provide(platform)),
  )

  it.live('a history read waits for a reload in progress, so it never misses the entry of a swap', () =>
    Effect.gen(function* () {
      const ws = yield* workspace
      const name = `lock-${yield* Random.next}`
      const started = yield* Deferred.make<void>()
      const open = yield* Latch.make(false)
      gates.set(name, { started, open })
      yield* Effect.addFinalizer(() => Effect.sync(() => gates.delete(name)))
      yield* ws.write('installation', 'greeter.plugin.ts', { greeting: 'hi' })
      const { kernel, host } = yield* ws.boot()
      yield* expectTag(yield* host.reload, 'Reloaded')
      yield* ws.write('installation', 'greeter.plugin.ts', { greeting: 'gated', check: { gate: name } })
      const reload = yield* Effect.forkChild(host.reload)
      yield* Deferred.await(started)
      const read = yield* Effect.forkChild(kernel.invoke(pluginsHistory, {}), { startImmediately: true })
      yield* Latch.open(open)
      yield* expectTag(yield* Fiber.join(reload), 'Reloaded')
      assert.deepStrictEqual(
        (yield* Fiber.join(read)).map(entry => entry.status),
        ['good', 'active'],
        'the read waited for the swap and its entry',
      )
    }).pipe(Effect.provide(platform)),
  )

  it.live('plugins.outcomes streams every outcome with a sequence number across generation changes', () =>
    Effect.gen(function* () {
      const ws = yield* workspace
      yield* ws.write('installation', 'greeter.plugin.ts', { greeting: 'hi' })
      const { kernel, host } = yield* ws.boot()
      yield* expectTag(yield* host.reload, 'Reloaded')
      const events = yield* Queue.unbounded<{ readonly seq: number; readonly tag: string }>()
      yield* kernel.stream(pluginsOutcomes, {}).pipe(
        Stream.runForEach(event => Queue.offer(events, { seq: event.seq, tag: event.outcome._tag })),
        Effect.forkChild,
      )
      assert.deepStrictEqual(yield* Queue.take(events), { seq: 1, tag: 'Reloaded' }, 'starts with the recent outcomes')
      yield* ws.write('installation', 'greeter.plugin.ts', { greeting: 'hey' })
      yield* host.reload
      yield* host.reload
      // The subscription restarts on the new generation and replays recent outcomes; a subscriber drops the seqs it saw.
      const seen = new Map<number, string>()
      while (!seen.has(3)) {
        const event = yield* Queue.take(events)
        seen.set(event.seq, event.tag)
      }
      assert.deepStrictEqual(
        [...seen],
        [
          [1, 'Reloaded'],
          [2, 'Reloaded'],
          [3, 'Unchanged'],
        ],
      )
    }).pipe(Effect.provide(platform)),
  )
})

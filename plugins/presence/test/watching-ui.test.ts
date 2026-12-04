import { makeKernelWithBus } from '@maocode/events-bus/testing'
// @vitest-environment happy-dom
import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { contribute, definePlugin, type Invocation, withInvocation } from '@maocode/kernel'
import { toolsExposed } from '@maocode/mcp/contracts'
import { makePresencePlugin, presenceList } from '@maocode/presence'
import { SqlitePlatform } from '@maocode/storage-sqlite'
import { Effect, FileSystem, Layer, Path, Queue, type Schema } from 'effect'
import { appeared } from '../../../apps/web/test/fixtures/appeared.ts'
import { pluginSlots } from '../../../apps/web/test/fixtures/plugin-slots.ts'

/**
 * The watching chip in the thread header (`ui/watching.js`) on the plugin UI API, mounted as the page mounts it: it
 * heartbeats `presence.watch`, says why it cannot, and leaves while the tab is hidden (against the real plugin). The
 * producer's declaration is asserted in `presence.test.ts`.
 */

const alice: Invocation = { participant: { id: 'alice', kind: 'human' }, scope: {}, correlationId: 'corr-alice' }

const database = Layer.unwrap(
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    return SqlitePlatform.node({ filename: path.join(yield* fs.makeTempDirectoryScoped(), 'presence-ui.db') })
  }),
).pipe(Layer.provideMerge(NodeServices.layer))

const exposureBase = definePlugin({
  id: 'exposure-base',
  version: '1.0.0',
  operations: [toolsExposed],
  setup: Effect.succeed([contribute(toolsExposed).impl({ name: 'base', strength: 'default', run: () => Effect.succeed([]) })]),
})

const watcher = (participant: string) => ({
  participant,
  kind: participant.startsWith('run:') ? 'agent' : 'human',
  via: 'web',
  session: 's',
  name: null,
  runId: null,
  source: 'lease',
  since: 0,
  seenAt: 0,
  ageMillis: 0,
  stale: false,
})

const fakeView = {
  thread: 't1',
  watching: 3,
  heartbeatMillis: 60_000,
  ttlMillis: 30_000,
  joined: false,
  self: { participant: 'alice', session: 'web-x' },
  watchers: ['alice', 'bob', 'run:r1'].map(watcher),
}

type InvokeById = (operation: string, input: Schema.Json) => Effect.Effect<unknown, unknown>

const watching = { slot: 'thread.header.actions', id: 'presence.watching', module: 'ui/watching.js' }

/** The chip as the page hosts it, its calls going to `invokeById`. */
const chipOf = (invokeById: InvokeById) => pluginSlots({ plugin: 'presence', folder: 'plugins/presence', modules: [watching], fixtures: [], invokeById })

/** Makes the page's tab hidden or visible, as the browser does, and says so with `visibilitychange`. */
const setVisibility = (state: 'hidden' | 'visible') => {
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state })
  document.dispatchEvent(new Event('visibilitychange'))
}

describe('the watching chip on Effect UI', () => {
  it.live('heartbeats presence.watch for its thread and shows the count the answer gives', () =>
    Effect.gen(function* () {
      const calls: Array<{ readonly operation: string; readonly input: unknown }> = []
      const chip = yield* chipOf((operation, input) => {
        calls.push({ operation, input })
        return Effect.succeed(fakeView)
      })
      const shown = yield* chip.mount(watching, { threadId: 't1' })
      const button = yield* appeared(shown, '[data-presence="watching"] button')
      assert.strictEqual(button.getAttribute('aria-label'), '3 watching: bob, agent r1')
      assert.deepStrictEqual(calls[0]?.operation, 'presence.watch')
      assert.deepInclude(calls[0]?.input, { thread: 't1', via: 'web' })
    }).pipe(Effect.scoped, Effect.provide(database)),
  )

  it.live('says why it cannot read presence, with the step that retries', () =>
    Effect.gen(function* () {
      const chip = yield* chipOf(() => Effect.fail(new Error('connection lost')))
      const shown = yield* chip.mount(watching, { threadId: 't1' })
      const failed = yield* appeared(shown, '[data-presence="error"]')
      assert.strictEqual(failed.getAttribute('data-tip'), 'connection lost. Reopen the thread to retry.')
    }).pipe(Effect.scoped, Effect.provide(database)),
  )

  it.live('leaves when the tab is hidden and watches again when it is shown', () =>
    Effect.gen(function* () {
      const answered = yield* Queue.unbounded<string>()
      // The real plugin answers through its operations, as the page's calls do over the transport. Its own UI is off: the
      // chip is the module under test, served by the fixture.
      const kernel = yield* makeKernelWithBus([exposureBase, makePresencePlugin({ panel: false })])
      const chip = yield* chipOf((operation, input) =>
        kernel.invokeEncoded(operation, input).pipe(
          withInvocation(alice),
          Effect.tap(() => Queue.offer(answered, operation)),
        ),
      )
      const next = (operation: string) => Queue.take(answered).pipe(Effect.repeat({ until: taken => taken === operation }))
      const watchers = kernel.invoke(presenceList, { thread: 't1' }).pipe(Effect.map(view => view.watching))
      yield* Effect.addFinalizer(() => Effect.sync(() => Reflect.deleteProperty(document, 'visibilityState')))

      yield* chip.mount(watching, { threadId: 't1' })
      yield* next('presence.watch')
      assert.strictEqual(yield* watchers, 1)

      setVisibility('hidden')
      yield* next('presence.leave')
      assert.strictEqual(yield* watchers, 0, 'hiding the tab left at once')

      setVisibility('visible')
      yield* next('presence.watch')
      assert.strictEqual(yield* watchers, 1, 'showing the tab watched again')
    }).pipe(Effect.scoped, Effect.provide(database)),
  )
})

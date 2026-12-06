import { makeKernelWithBus } from '@maocode/events-bus/testing'
// @vitest-environment happy-dom
import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { contribute, definePlugin, type Invocation, withInvocation } from '@maocode/kernel'
import { toolsExposed } from '@maocode/mcp/contracts'
import { makePresencePlugin, presenceList } from '@maocode/presence'
import { SqlitePlatform } from '@maocode/storage-sqlite'
import { Duration, Effect, FileSystem, Layer, Path, Queue, Schedule, type Schema, Stream } from 'effect'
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
  focus: null,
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
type StreamById = (operation: string, input: Schema.Json) => Stream.Stream<unknown, unknown>

const watching = { slot: 'thread.header.actions', id: 'presence.watching', module: 'ui/watching.js' }

/** The chip as the page hosts it, its calls going to `invokeById` and its subscriptions to `streamById`. */
const chipOf = (invokeById: InvokeById, streamById?: StreamById) =>
  pluginSlots({
    plugin: 'presence',
    folder: 'plugins/presence',
    modules: [watching],
    fixtures: [],
    invokeById,
    streamById,
  })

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

  it.live('follows presence.changed for its thread: the turn that ended leaves the chip at once, with no heartbeat in between', () =>
    Effect.gen(function* () {
      const changes = yield* Queue.unbounded<unknown>()
      const followed: Array<{ readonly operation: string; readonly input: unknown }> = []
      // Only the first heartbeat answers: whatever the chip draws after it came from the stream.
      let watches = 0
      const chip = yield* chipOf(
        () => {
          watches += 1
          return watches === 1 ? Effect.succeed(fakeView) : Effect.never
        },
        (operation, input) => {
          followed.push({ operation, input })
          return Stream.fromQueue(changes)
        },
      )
      const shown = yield* chip.mount(watching, { threadId: 't1' })
      const button = yield* appeared(shown, '[data-presence="watching"] button')
      assert.strictEqual(button.getAttribute('aria-label'), '3 watching: bob, agent r1')
      assert.deepStrictEqual(followed, [{ operation: 'presence.changed', input: { thread: 't1' } }])

      // The run ended: presence sends the thread's view without it, and the chip draws it before any heartbeat.
      const { self: _self, joined: _joined, ...listed } = fakeView
      yield* Queue.offer(changes, { ...listed, watching: 2, watchers: ['alice', 'bob'].map(watcher) })
      yield* appeared(shown, '[data-presence="watching"] button[aria-label="2 watching: bob"]')

      yield* Queue.offer(changes, { ...listed, watching: 1, watchers: ['alice'].map(watcher) })
      yield* appeared(shown, '[data-presence="alone"]')
    }).pipe(Effect.scoped, Effect.provide(database)),
  )

  it.live('keeps heartbeating when the page cannot follow presence.changed', () =>
    Effect.gen(function* () {
      const chip = yield* chipOf(() => Effect.succeed(fakeView))
      const shown = yield* chip.mount(watching, { threadId: 't1' })
      const button = yield* appeared(shown, '[data-presence="watching"] button')
      assert.strictEqual(button.getAttribute('aria-label'), '3 watching: bob, agent r1', 'a refused stream is no error: the heartbeat still answers')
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

/** A click as a person makes it: `appeared` answers an `Element`, and only an `HTMLElement` can be clicked. */
const press = (element: Element) => {
  if (element instanceof HTMLElement) element.click()
}

describe('the watching chip says where everyone is (M1)', () => {
  const placed = (participant: string, focus: { readonly panel: string; readonly anchor: string | null } | null, stale = false) => ({
    ...watcher(participant),
    focus,
    stale,
  })

  const placedView = {
    ...fakeView,
    watching: 4,
    watchers: [
      watcher('alice'),
      placed('bob', { panel: 'thread', anchor: '12' }),
      placed('carol', { panel: 'thread', anchor: '9' }, true),
      placed('run:r1', { panel: 'edit', anchor: 'foo.ts' }),
    ],
  }

  it.live('the chip title and the popover rows read where each person and agent is, and a stale one is faded', () =>
    Effect.gen(function* () {
      const chip = yield* chipOf(() => Effect.succeed(placedView))
      const shown = yield* chip.mount(watching, { threadId: 't1' })
      const button = yield* appeared(shown, '[data-presence="watching"] button')
      const title = button.getAttribute('aria-label') ?? ''
      assert.include(title, 'bob · an earlier message')
      assert.include(title, 'agent r1 · edit · foo.ts')
      press(button)
      yield* appeared(shown, '[aria-label="Watching this thread"] li')
      const rows = [...shown.querySelectorAll('[aria-label="Watching this thread"] li [data-follow]')]
      const rowOf = (text: string) => rows.find(element => (element.textContent ?? '').includes(text))
      assert.include(rowOf('bob')?.textContent ?? '', 'bob · an earlier message')
      assert.include(rowOf('agent r1')?.textContent ?? '', 'agent r1 · edit · foo.ts')
      assert.strictEqual(rowOf('bob')?.getAttribute('style')?.includes('opacity:0.6'), false, 'the live row is not faded')
      assert.strictEqual(rowOf('carol')?.getAttribute('style')?.includes('opacity:0.6'), true, 'a stale watcher is faded')
    }).pipe(Effect.scoped, Effect.provide(database)),
  )

  it.live('the popover offers Hide where I am and writes the caller’s server preference', () =>
    Effect.gen(function* () {
      const calls: Array<{ readonly operation: string; readonly input: unknown }> = []
      const chip = yield* chipOf((operation, input) => {
        calls.push({ operation, input })
        if (operation === 'presence.visibility') return Effect.succeed({ where: true })
        if (operation === 'presence.setVisibility') return Effect.succeed(input)
        return Effect.succeed(placedView)
      })
      const shown = yield* chip.mount(watching, { threadId: 't1' })
      const button = yield* appeared(shown, '[data-presence="watching"] button')
      press(button)
      const toggle = yield* appeared(shown, '#presence-share-where')
      assert.strictEqual(toggle.getAttribute('aria-checked'), 'false', 'sharing is the default, so the switch is off')
      press(toggle)
      yield* appeared(shown, '#presence-share-where[aria-checked="true"]')
      const write = calls.find(call => call.operation === 'presence.setVisibility')
      assert.deepInclude(write?.input, { where: false }, 'hiding is what the switch turns on')
    }).pipe(Effect.scoped, Effect.provide(database)),
  )

  it.live('a heartbeat carries the topmost visible message of the thread as the focus', () =>
    Effect.gen(function* () {
      const scroller = document.createElement('div')
      scroller.id = 'thread-scroll'
      const topRow = document.createElement('div')
      topRow.setAttribute('data-message-id', 'm-1')
      const nextRow = document.createElement('div')
      nextRow.setAttribute('data-message-id', 'm-2')
      scroller.append(topRow, nextRow)
      document.body.append(scroller)
      const rect = (top: number, bottom: number) => new DOMRect(0, top, 100, bottom - top)
      const original = Element.prototype.getBoundingClientRect
      Element.prototype.getBoundingClientRect = function () {
        if (this === scroller) return rect(0, 400)
        if (this === topRow) return rect(-40, 4)
        if (this === nextRow) return rect(120, 180)
        return original.call(this)
      }
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => {
          Element.prototype.getBoundingClientRect = original
          scroller.remove()
        }),
      )
      const answered = yield* Queue.unbounded<{ readonly operation: string; readonly input: unknown }>()
      const chip = yield* chipOf((operation, input) => {
        Queue.offerUnsafe(answered, { operation, input })
        return Effect.succeed({ ...placedView, heartbeatMillis: 10 })
      })
      yield* chip.mount(watching, { threadId: 't1' })
      const first = yield* Queue.take(answered)
      assert.strictEqual(first.operation, 'presence.watch')
      assert.deepInclude(first.input, { focus: { panel: 'thread', anchor: 'm-1' } }, 'the row under the top edge is where the reader is')

      // Hiding the tab leaves at once and heartbeats nothing more; showing it again heartbeats the place again.
      setVisibility('hidden')
      const left = yield* Queue.take(answered).pipe(Effect.repeat({ until: taken => taken.operation === 'presence.leave' }))
      assert.strictEqual(left.operation, 'presence.leave')
      setVisibility('visible')
      const again = yield* Queue.take(answered).pipe(Effect.repeat({ until: taken => taken.operation === 'presence.watch' }))
      assert.deepInclude(again.input, { focus: { panel: 'thread', anchor: 'm-1' } })
    }).pipe(Effect.scoped, Effect.provide(database)),
  )
})

describe('the watching chip’s rows follow someone (M2)', () => {
  it.live('a row is a button that runs page.presence.follow with that person or agent run; the viewer’s own row is not offered', () =>
    Effect.gen(function* () {
      const chip = yield* chipOf(() => Effect.succeed({ ...fakeView, watchers: [watcher('alice'), { ...watcher('bob'), name: 'Bob' }, watcher('run:r1')] }))
      const shown = yield* chip.mount(watching, { threadId: 't1' })
      press(yield* appeared(shown, '[data-presence="watching"] button'))
      const bob = yield* appeared(shown, '[aria-label="Watching this thread"] button[data-follow="bob"]')
      assert.strictEqual(bob.getAttribute('aria-label'), 'Follow Bob')
      assert.isNotNull(shown.querySelector('button[data-follow="run:r1"]'), 'an agent run is followed with the same command (D3)')
      assert.isNull(shown.querySelector('button[data-follow="alice"]'), 'the viewer never follows itself')
      press(bob)
      const asked = yield* Effect.sync(() => chip.events.length).pipe(
        Effect.repeat({ until: length => length > 0, schedule: Schedule.spaced(Duration.millis(10)) }),
        Effect.timeout(Duration.seconds(5)),
        Effect.map(() => chip.events.at(-1)),
      )
      assert.deepStrictEqual(asked, { _tag: 'RunCommand', command: 'presence.follow', input: { participant: 'bob', name: 'Bob' } })
    }).pipe(Effect.scoped, Effect.provide(database)),
  )
})

describe('a place reads as words, not as an id', () => {
  it.live('a message the page draws is named by its position in the thread; one it does not draw is an earlier message', () =>
    Effect.gen(function* () {
      const scroller = document.createElement('div')
      scroller.id = 'thread-scroll'
      for (const id of ['m-a', 'm-b', 'm-b', 'm-c']) {
        const row = document.createElement('div')
        row.setAttribute('data-message-id', id)
        scroller.append(row)
      }
      document.body.append(scroller)
      yield* Effect.addFinalizer(() => Effect.sync(() => scroller.remove()))
      const placed = (participant: string, anchor: string) => ({ ...watcher(participant), focus: { panel: 'thread', anchor } })
      const chip = yield* chipOf(() => Effect.succeed({ ...fakeView, watchers: [watcher('alice'), placed('bob', 'm-c'), placed('carol', 'm-gone')] }))
      const shown = yield* chip.mount(watching, { threadId: 't1' })
      const title = (yield* appeared(shown, '[data-presence="watching"] button')).getAttribute('aria-label') ?? ''
      assert.include(title, 'bob · message 3', 'two rows of one message count once')
      assert.include(title, 'carol · an earlier message')
      assert.notInclude(title, 'm-c')
    }).pipe(Effect.scoped, Effect.provide(database)),
  )
})

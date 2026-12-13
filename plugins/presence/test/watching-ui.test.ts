import { makeKernelWithBus } from '@notrecode/events-bus/testing'
// @vitest-environment happy-dom
import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { contribute, definePlugin, type Invocation, withInvocation } from '@notrecode/kernel'
import { toolsExposed } from '@notrecode/mcp/contracts'
import { makePresencePlugin, presenceList } from '@notrecode/presence'
import { SqlitePlatform } from '@notrecode/storage-sqlite'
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
      const button = yield* appeared(shown, '#presence-chip')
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
      const button = yield* appeared(shown, '#presence-chip')
      assert.strictEqual(button.getAttribute('aria-label'), '3 watching: bob, agent r1')
      assert.deepStrictEqual(followed, [{ operation: 'presence.changed', input: { thread: 't1' } }])

      // The run ended: presence sends the thread's view without it, and the chip draws it before any heartbeat.
      const { self: _self, joined: _joined, ...listed } = fakeView
      yield* Queue.offer(changes, { ...listed, watching: 2, watchers: ['alice', 'bob'].map(watcher) })
      yield* appeared(shown, '#presence-chip[aria-label="2 watching: bob"]')

      yield* Queue.offer(changes, { ...listed, watching: 1, watchers: ['alice'].map(watcher) })
      yield* appeared(shown, '[data-presence="alone"]')
    }).pipe(Effect.scoped, Effect.provide(database)),
  )

  it.live('keeps heartbeating when the page cannot follow presence.changed', () =>
    Effect.gen(function* () {
      const chip = yield* chipOf(() => Effect.succeed(fakeView))
      const shown = yield* chip.mount(watching, { threadId: 't1' })
      const button = yield* appeared(shown, '#presence-chip')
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

describe('an agent says which machine and whose installation it runs on (owner round 41)', () => {
  const notrecode = (origin: { readonly machine: string | null; readonly owner: string | null }) => ({
    ...watcher('run:r1'),
    runId: 'r1',
    name: 'notrecode',
    origin,
  })
  const here = (origin: { readonly machine: string | null; readonly owner: string | null }) => ({
    ...fakeView,
    watching: 2,
    watchers: [watcher('alice'), notrecode(origin)],
  })

  it.live('the avatar stack’s hover card and its people-list row read the agent, its machine and whose installation it runs on', () =>
    Effect.gen(function* () {
      const chip = yield* chipOf(() => Effect.succeed(here({ machine: 'mac-1', owner: 'alex' })))
      const shown = yield* chip.mount(watching, { threadId: 't1' })
      const stack = yield* appeared(shown, '#presence-chip')
      assert.strictEqual(stack.getAttribute('data-tip'), 'notrecode · on mac-1 · alex')
      press(stack)
      const row = yield* appeared(shown, '[aria-label="Watching this thread"] button[data-follow="run:r1"]')
      assert.include(row.textContent ?? '', 'notrecode · on mac-1 · alex', 'the people list names the same origin')
    }).pipe(Effect.scoped, Effect.provide(database)),
  )

  it.live('the follow tag reads the same: pressing the agent’s row says who it follows, not just its name', () =>
    Effect.gen(function* () {
      const chip = yield* chipOf(() => Effect.succeed(here({ machine: 'mac-1', owner: 'alex' })))
      const shown = yield* chip.mount(watching, { threadId: 't1' })
      press(yield* appeared(shown, '#presence-chip'))
      press(yield* appeared(shown, '[aria-label="Watching this thread"] button[data-follow="run:r1"]'))
      const asked = yield* Effect.sync(() => chip.events.length).pipe(
        Effect.repeat({ until: length => length > 0, schedule: Schedule.spaced(Duration.millis(10)) }),
        Effect.timeout(Duration.seconds(5)),
        Effect.map(() => chip.events.at(-1)),
      )
      assert.deepStrictEqual(asked, { _tag: 'RunCommand', command: 'presence.follow', input: { participant: 'run:r1', name: 'notrecode · on mac-1 · alex' } })
    }).pipe(Effect.scoped, Effect.provide(database)),
  )

  it.live('an agent the reader’s own installation runs for that person reads “you”, as presence answered it', () =>
    Effect.gen(function* () {
      const chip = yield* chipOf(() => Effect.succeed(here({ machine: 'mac-1', owner: 'you' })))
      const shown = yield* chip.mount(watching, { threadId: 't1' })
      const stack = yield* appeared(shown, '#presence-chip')
      assert.strictEqual(stack.getAttribute('data-tip'), 'notrecode · on mac-1 · you')
    }).pipe(Effect.scoped, Effect.provide(database)),
  )

  it.live('an origin presence could not read says nothing rather than an id', () =>
    Effect.gen(function* () {
      const chip = yield* chipOf(() => Effect.succeed(here({ machine: null, owner: null })))
      const shown = yield* chip.mount(watching, { threadId: 't1' })
      const stack = yield* appeared(shown, '#presence-chip')
      assert.strictEqual(stack.getAttribute('data-tip'), 'notrecode')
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
      const button = yield* appeared(shown, '#presence-chip')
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
      const button = yield* appeared(shown, '#presence-chip')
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
      press(yield* appeared(shown, '#presence-chip'))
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

/**
 * Owner round 40 (Figma, Zed, Google Docs): who is here is a stack of avatars in their profile colours, no "N watching"
 * words. Owner round 52 (Linear, Figma, Google Docs avatar stacks): the stack and its "+N" are one button, one hit area
 * with no separate caret, that opens the people list; a row of the list follows, the followed one wears a ring and a
 * second press stops.
 */
describe('the header’s avatar stack is one control', () => {
  const people = { ...fakeView, watchers: [watcher('alice'), { ...watcher('bob'), name: 'Bob' }, watcher('run:r1')] }
  const answer: InvokeById = operation =>
    operation === 'participants.resolve' ? Effect.succeed({ profiles: [{ participant: 'bob', name: 'Bob', color: 'green' }] }) : Effect.succeed(people)
  const lastEvent = (chip: { readonly events: ReadonlyArray<unknown> }, count: number) =>
    Effect.sync(() => chip.events.length).pipe(
      Effect.repeat({ until: length => length >= count, schedule: Schedule.spaced(Duration.millis(10)) }),
      Effect.timeout(Duration.seconds(5)),
      Effect.map(() => chip.events.at(-1)),
    )

  it.live('the avatars sit inside the one button that opens the list: no other button, no caret', () =>
    Effect.gen(function* () {
      const chip = yield* chipOf(answer)
      const shown = yield* chip.mount(watching, { threadId: 't1' })
      const stack = yield* appeared(shown, '#presence-chip [data-presence="avatars"] [data-color="green"]')
      const button = yield* appeared(shown, '#presence-chip')
      assert.strictEqual(stack.closest('button'), button, 'an avatar is part of the stack’s button, not a button of its own')
      assert.strictEqual(shown.querySelectorAll('button').length, 1, 'one hit area in the header')
      assert.notInclude(shown.textContent ?? '', '▾', 'no loose caret beside the avatars')
      assert.include(stack.getAttribute('style') ?? '', 'var(--notre-color-success)')
      assert.isNotNull(shown.querySelector('#presence-chip [data-shape="square"]'), 'an agent run is in the stack too (D3)')
      assert.notInclude(shown.textContent ?? '', 'watching', 'no "N watching" words in the header')
      assert.strictEqual(button.getAttribute('aria-expanded'), 'false')
      press(button)
      const follow = yield* appeared(document.body, 'button[data-follow="bob"]')
      assert.strictEqual(button.getAttribute('aria-expanded'), 'true')
      press(follow)
      assert.deepStrictEqual(yield* lastEvent(chip, 1), {
        _tag: 'RunCommand',
        command: 'presence.follow',
        input: { participant: 'bob', name: 'Bob', color: 'green' },
      })
    }).pipe(Effect.scoped, Effect.provide(database)),
  )

  it.live('the followed avatar is marked in the stack, and its row stops following', () =>
    Effect.gen(function* () {
      document.documentElement.setAttribute('data-following', 'bob')
      yield* Effect.addFinalizer(() => Effect.sync(() => document.documentElement.removeAttribute('data-following')))
      const chip = yield* chipOf(answer)
      const shown = yield* chip.mount(watching, { threadId: 't1' })
      yield* appeared(shown, '#presence-chip [data-followed="true"][data-color="green"]')
      press(yield* appeared(shown, '#presence-chip'))
      const row = yield* appeared(document.body, 'button[data-follow="bob"][aria-pressed="true"]')
      assert.strictEqual(row.getAttribute('aria-label'), 'Stop following Bob')
      press(row)
      assert.deepStrictEqual(yield* lastEvent(chip, 1), { _tag: 'RunCommand', command: 'presence.unfollow', input: {} })
      // The shell ends the follow: the mark goes with it.
      document.documentElement.setAttribute('data-following', '')
      yield* Effect.sync(() => shown.querySelector('#presence-chip [data-followed="true"]')).pipe(
        Effect.repeat({ until: mark => mark === null, schedule: Schedule.spaced(Duration.millis(10)) }),
        Effect.timeout(Duration.seconds(5)),
      )
    }).pipe(Effect.scoped, Effect.provide(database)),
  )

  it.live('a person is a circle with initials, an agent a 6 px square that says what it is doing (council round 40)', () =>
    Effect.gen(function* () {
      const waiting = { ...watcher('run:r1'), runId: 'r1', activity: 'waiting-approval' }
      const chip = yield* chipOf(() => Effect.succeed({ ...people, watchers: [watcher('alice'), { ...watcher('bob'), name: 'Bob' }, waiting] }))
      const shown = yield* chip.mount(watching, { threadId: 't1' })
      const agent = yield* appeared(shown, '#presence-chip [data-shape="square"]')
      const bob = shown.querySelector('#presence-chip [data-shape="circle"]')
      assert.strictEqual(bob?.textContent, 'BO', 'initials, never colour alone')
      assert.strictEqual(agent.getAttribute('data-activity'), 'waiting-approval')
      assert.isNotNull(agent.querySelector('[data-part="activity"]'), 'a status mark on the square')
      assert.include(shown.querySelector('#presence-chip')?.getAttribute('aria-label') ?? '', 'agent r1')
    }).pipe(Effect.scoped, Effect.provide(database)),
  )

  it.live('an agent is named by its agent and wears its glyph in its tone, never "Agent" or "AG" (D47)', () =>
    Effect.gen(function* () {
      const didi = {
        ...watcher('run:r1'),
        runId: 'r1',
        name: 'Didi',
        source: 'run',
        activity: 'running',
        agent: { id: 'didi', name: 'Didi', glyph: 'flask', tone: 2 },
      }
      const plain = {
        ...watcher('run:r2'),
        runId: 'r2',
        name: 'notrecode',
        source: 'run',
        activity: 'running',
        agent: { id: 'default', name: 'notrecode', glyph: '', tone: null },
      }
      const chip = yield* chipOf(() => Effect.succeed({ ...people, watchers: [watcher('alice'), didi, plain] }))
      const shown = yield* chip.mount(watching, { threadId: 't1' })
      const square = yield* appeared(shown, '#presence-chip [data-watcher="run:r1"]')
      assert.include(shown.querySelector('#presence-chip')?.getAttribute('aria-label') ?? '', 'Didi')
      assert.strictEqual(square.getAttribute('data-tone'), '2')
      assert.isNotNull(square.querySelector('[data-part="glyph"][data-glyph="flask"]'), 'the agent’s glyph, not initials')
      assert.notInclude(square.textContent ?? '', 'AG')
      const initialed = yield* appeared(shown, '#presence-chip [data-watcher="run:r2"]')
      assert.strictEqual(initialed.textContent, 'N', 'no glyph: its name’s first letter, as the agent directory’s tile')
      assert.match(initialed.getAttribute('data-tone') ?? '', /^[0-5]$/u, 'no chosen tone: the directory’s hashed slot')
      assert.include(shown.querySelector('#presence-chip')?.getAttribute('data-tip') ?? '', 'notrecode')
      for (const node of shown.querySelectorAll('[data-tip]')) assert.notMatch(node.getAttribute('data-tip') ?? '', /^Agent\b/u)
    }).pipe(Effect.scoped, Effect.provide(database)),
  )

  it.live('the person followed reads "Bob is following you"; the follower’s heartbeat says whom it follows', () =>
    Effect.gen(function* () {
      document.documentElement.setAttribute('data-following', 'bob')
      yield* Effect.addFinalizer(() => Effect.sync(() => document.documentElement.removeAttribute('data-following')))
      const calls: Array<{ readonly operation: string; readonly input: unknown }> = []
      // Bob has two tabs and only the first follows alice: naming each person once must not drop the tab that follows.
      const followedBy = {
        ...fakeView,
        watchers: [
          watcher('alice'),
          { ...watcher('bob'), session: 's2', name: 'Bob', following: 'alice' },
          { ...watcher('bob'), name: 'Bob', following: null },
        ],
      }
      const chip = yield* chipOf((operation, input) => {
        calls.push({ operation, input })
        return operation === 'participants.resolve' ? Effect.succeed({ profiles: [] }) : Effect.succeed(followedBy)
      })
      const shown = yield* chip.mount(watching, { threadId: 't1' })
      const notice = yield* appeared(shown, '[data-presence="followed-by"]')
      assert.strictEqual(notice.textContent, 'Bob is following you')
      assert.deepInclude(calls.find(call => call.operation === 'presence.watch')?.input, { following: 'bob' }, 'this tab follows bob, and says so')
    }).pipe(Effect.scoped, Effect.provide(database)),
  )

  it.live('past three people the stack shows three faces and +N, inside the same button', () =>
    Effect.gen(function* () {
      const crowd = { ...fakeView, watchers: ['alice', 'bob', 'carol', 'dan', 'eve', 'fay'].map(watcher) }
      const chip = yield* chipOf(() => Effect.succeed(crowd))
      const shown = yield* chip.mount(watching, { threadId: 't1' })
      const extra = yield* appeared(shown, '#presence-chip [data-part="presence-extra"]')
      assert.strictEqual(shown.querySelectorAll('#presence-chip [data-presence="avatars"] > span').length, 3)
      assert.strictEqual(extra.textContent, '+2')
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
      const title = (yield* appeared(shown, '#presence-chip')).getAttribute('aria-label') ?? ''
      assert.include(title, 'bob · message 3', 'two rows of one message count once')
      assert.include(title, 'carol · an earlier message')
      assert.notInclude(title, 'm-c')
    }).pipe(Effect.scoped, Effect.provide(database)),
  )
})

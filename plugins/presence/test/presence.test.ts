import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { createRegistry, slotItemKey } from '@maocode/docklayout'
import { type UiContribution, uiContributions } from '@maocode/docklayout/contracts'
import { layoutPlugin } from '@maocode/docklayout/plugin'
import { PluginUi } from '@maocode/docklayout/sources'
import { contribute, CurrentInvocation, defineOperation, definePlugin, type Invocation, type KernelShape, makeKernel, withInvocation } from '@maocode/kernel'
import { agent as agentCaller } from '@maocode/kernel-test/invocation'
import { toolsExposed } from '@maocode/mcp/contracts'
import { makeMembersPlugin } from '@maocode/members'
import { membersAdd, orgsCreate, threadsUnshare } from '@maocode/members/contracts'
import { makeParticipantsPlugin, participantsSetFor } from '@maocode/participants'
import { makePresencePlugin, presenceChanged, presenceLeave, presenceList, presenceWatch } from '@maocode/presence'
import { node } from '@maocode/storage-sqlite/node'
import { threadsPlugin } from '@maocode/threads'
import { messagesSend, messagesWatch, threadsCreate } from '@maocode/threads/contracts'
import { Effect, Fiber, FileSystem, Layer, Option, Path, Queue, Schema, Stream } from 'effect'
import { SqlClient } from 'effect/sql'
import { TestClock } from 'effect/testing'

const as = (id: string): Invocation => ({ participant: { id, kind: 'human' }, scope: {}, correlationId: `corr-${id}` })
const root = as('root')
const alice = as('alice')
const bob = as('bob')

const database = Layer.unwrap(
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    return node({ filename: path.join(yield* fs.makeTempDirectoryScoped(), 'presence.db') })
  }),
).pipe(Layer.provideMerge(NodeServices.layer))

const leaseRows = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient
  const tables = yield* sql<{ readonly name: string }>`SELECT name FROM sqlite_master WHERE name = 'presence_leases'`
  if (tables.length === 0) return undefined
  return (yield* sql<{ readonly rows: number }>`SELECT COUNT(*) AS rows FROM presence_leases`)[0]?.rows
})

/** A runs.list with one active agent run, the shape the runs plugin answers, so presence lists the run as an agent. */
const runsList = defineOperation({
  id: 'runs.list',
  kind: 'query',
  input: Schema.Struct({
    threadId: Schema.optionalKey(Schema.String),
    states: Schema.optionalKey(Schema.Array(Schema.String)),
    limit: Schema.optionalKey(Schema.Number),
  }),
  output: Schema.Array(
    Schema.Struct({
      runId: Schema.String,
      kind: Schema.String,
      threadId: Schema.NullOr(Schema.String),
      state: Schema.String,
      createdAt: Schema.Number,
      updatedAt: Schema.Number,
    }),
  ),
})
const oneActiveRun = definePlugin({
  id: 'runs-fixture',
  version: '1.0.0',
  operations: [runsList],
  setup: Effect.succeed([
    contribute(runsList).impl({
      name: 'fixture',
      strength: 'default',
      run: input =>
        Effect.succeed(
          input.threadId === 't1' && input.states?.includes('running') === true
            ? [{ runId: 'r1', kind: 'agent.turn', threadId: 't1', state: 'running', createdAt: 1_000, updatedAt: 4_000 }]
            : [],
        ),
    }),
  ]),
})

/** Runs one Command a chip returned; the visibility Command never resolves without a document, so each is run alone. */
const runCommand = <A>(command: { readonly effect: Effect.Effect<A> } | undefined) =>
  command === undefined ? Effect.die(new Error('the chip returned no command here')) : command.effect

/** The `tools.exposed` base the mcp plugin provides, so the exposure marks load without it. */
const exposureBase = definePlugin({
  id: 'exposure-base',
  version: '1.0.0',
  operations: [toolsExposed],
  setup: Effect.succeed([contribute(toolsExposed).impl({ name: 'base', strength: 'default', run: () => Effect.succeed([]) })]),
})

/**
 * The producer asks for the Effect UI body (`version: 2`, mounted in apps/web/test/thread-header-slots.effect.test.ts);
 * the same module still answers the v1 Foldkit body, which is what a rollback of that declaration serves and what this
 * headless test drives.
 */
const asRolledBack = (entries: ReadonlyArray<UiContribution>): ReadonlyArray<UiContribution> =>
  entries.map(entry => {
    assert.deepNestedInclude(entry, { 'source.version': 2 }, `${entry.id} asks for the Effect UI body`)
    return entry.source._tag === 'Module' ? { ...entry, source: { _tag: 'Module', path: entry.source.path } } : entry
  })

describe('presence leases', () => {
  it.effect('a heartbeat lists its watcher, a second watcher sees two, two tabs of one person count once, leave removes it', () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(10_000)
      const kernel = yield* makeKernel([makePresencePlugin()])
      const first = yield* kernel.invoke(presenceWatch, { thread: 't1', via: 'web', session: 'tab-a', name: 'Alice' }).pipe(withInvocation(alice))
      assert.deepInclude(first, { thread: 't1', watching: 1, joined: true, heartbeatMillis: 10_000, ttlMillis: 30_000 })
      assert.deepStrictEqual(first.self, { participant: 'alice', session: 'tab-a' })
      assert.deepInclude(first.watchers[0], {
        participant: 'alice',
        kind: 'human',
        via: 'web',
        name: 'Alice',
        source: 'lease',
        since: 10_000,
        ageMillis: 0,
        stale: false,
      })

      yield* TestClock.adjust(2_000)
      const second = yield* kernel.invoke(presenceWatch, { thread: 't1', via: 'cli' }).pipe(withInvocation(bob))
      assert.strictEqual(second.watching, 2)
      const seen = yield* kernel.invoke(presenceList, { thread: 't1' }).pipe(withInvocation(alice))
      assert.deepStrictEqual(
        seen.watchers.map(watcher => [watcher.participant, watcher.via, watcher.ageMillis]),
        [
          ['bob', 'cli', 0],
          ['alice', 'web', 2_000],
        ],
      )

      const renewed = yield* kernel.invoke(presenceWatch, { thread: 't1', via: 'web', session: 'tab-a' }).pipe(withInvocation(alice))
      assert.isFalse(renewed.joined, 'a renewal is not a join')
      assert.strictEqual(renewed.watchers.find(watcher => watcher.participant === 'alice')?.since, 10_000, 'a renewal keeps since')
      yield* kernel.invoke(presenceWatch, { thread: 't1', via: 'web', session: 'tab-b' }).pipe(withInvocation(alice))
      const tabs = yield* kernel.invoke(presenceList, { thread: 't1' })
      assert.deepInclude(tabs, { watching: 2 })
      assert.lengthOf(tabs.watchers, 3)
      assert.deepStrictEqual(yield* kernel.invoke(presenceList, { thread: 't2' }).pipe(Effect.map(view => view.watching)), 0, 'threads are kept apart')

      assert.deepStrictEqual(yield* kernel.invoke(presenceLeave, { thread: 't1' }).pipe(withInvocation(bob)), { thread: 't1', left: true })
      assert.isFalse((yield* kernel.invoke(presenceLeave, { thread: 't1' }).pipe(withInvocation(bob))).left)
      assert.deepStrictEqual(
        (yield* kernel.invoke(presenceList, { thread: 't1' })).watchers.map(watcher => watcher.participant),
        ['alice', 'alice'],
      )
    }).pipe(Effect.provide(database)),
  )

  it.effect('renews in the same millisecond and just before expiry, then joins again at expiry', () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(10_000)
      const kernel = yield* makeKernel([makePresencePlugin({ ttlMillis: 3_000 })])
      const heartbeat = kernel.invoke(presenceWatch, { thread: 't1' }).pipe(withInvocation(alice))

      assert.isTrue((yield* heartbeat).joined)
      assert.isFalse((yield* heartbeat).joined, 'a same-millisecond heartbeat is a renewal')

      yield* TestClock.adjust(2_999)
      const renewed = yield* heartbeat
      assert.isFalse(renewed.joined)
      assert.deepInclude(renewed.watchers[0], { since: 10_000, seenAt: 12_999 })

      yield* TestClock.adjust(3_000)
      const rejoined = yield* heartbeat
      assert.isTrue(rejoined.joined)
      assert.deepInclude(rejoined.watchers[0], { since: 15_999, seenAt: 15_999 })
    }).pipe(Effect.provide(database)),
  )

  it.effect('a lease turns stale after a missed heartbeat, disappears on read once expired, and the read deletes it', () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(0)
      const kernel = yield* makeKernel([makePresencePlugin({ ttlMillis: 3_000, staleAfterMillis: 1_500, heartbeatMillis: 1_000 })])
      yield* kernel.invoke(presenceWatch, { thread: 't1' }).pipe(withInvocation(alice))
      yield* TestClock.adjust(2_000)
      yield* kernel.invoke(presenceWatch, { thread: 't1' }).pipe(withInvocation(bob))
      const stale = yield* kernel.invoke(presenceList, { thread: 't1' })
      assert.deepStrictEqual(
        stale.watchers.map(watcher => [watcher.participant, watcher.stale]),
        [
          ['bob', false],
          ['alice', true],
        ],
      )
      yield* TestClock.adjust(1_000)
      const expired = yield* kernel.invoke(presenceList, { thread: 't1' })
      assert.deepStrictEqual(
        expired.watchers.map(watcher => watcher.participant),
        ['bob'],
      )
      assert.strictEqual(yield* leaseRows, 1, 'the read deleted the expired row')
      const rejoined = yield* kernel.invoke(presenceWatch, { thread: 't1' }).pipe(withInvocation(alice))
      assert.isTrue(rejoined.joined)
      assert.strictEqual(rejoined.watchers.find(watcher => watcher.participant === 'alice')?.since, 3_000, 'a new lease starts a new since')
    }).pipe(Effect.provide(database)),
  )

  it.effect('a heartbeat sweeps other threads at most once per sweep interval', () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(0)
      const kernel = yield* makeKernel([makePresencePlugin({ ttlMillis: 1_000, sweepEveryMillis: 5_000 })])
      yield* kernel.invoke(presenceWatch, { thread: 'abandoned' }).pipe(withInvocation(alice))
      yield* TestClock.adjust(2_000)
      yield* kernel.invoke(presenceWatch, { thread: 'busy' }).pipe(withInvocation(bob))
      assert.strictEqual(yield* leaseRows, 2, 'the first heartbeat swept at 0; the next sweep is not due before 5 000')
      yield* TestClock.adjust(3_000)
      yield* kernel.invoke(presenceWatch, { thread: 'busy' }).pipe(withInvocation(bob))
      assert.strictEqual(yield* leaseRows, 1, 'the due sweep removed the abandoned thread’s lease')
    }).pipe(Effect.provide(database)),
  )

  it.effect('an active agent run is listed as an agent watcher with its run id, once even when the agent also heartbeats', () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(5_000)
      const kernel = yield* makeKernel([oneActiveRun, makePresencePlugin()])
      const listed = yield* kernel.invoke(presenceList, { thread: 't1' })
      assert.deepStrictEqual(listed.watchers, [
        {
          participant: 'run:r1',
          kind: 'agent',
          via: 'agent',
          session: 'r1',
          name: 'agent.turn',
          runId: 'r1',
          source: 'run',
          since: 1_000,
          seenAt: 4_000,
          ageMillis: 1_000,
          stale: false,
        },
      ])
      const agent = agentCaller('agent:coder', { scope: { thread: 't1' }, correlationId: 'run-r1' })
      const announced = yield* kernel.invoke(presenceWatch, { runId: 'r1' }).pipe(withInvocation(agent))
      assert.deepStrictEqual(
        announced.watchers.map(watcher => [watcher.participant, watcher.kind, watcher.via, watcher.runId, watcher.source]),
        [['agent:coder', 'agent', 'agent', 'r1', 'lease']],
      )
      assert.strictEqual(yield* leaseRows, 1, 'listing the run wrote nothing; only the agent’s own heartbeat did')
      const without = yield* makeKernel([oneActiveRun, makePresencePlugin({ includeRuns: false })])
      assert.deepStrictEqual(
        (yield* without.invoke(presenceList, { thread: 't1' }).pipe(withInvocation(alice))).watchers.map(watcher => watcher.source),
        ['lease'],
      )
    }).pipe(Effect.provide(database)),
  )

  it.effect('costs nothing while nobody watches: boot, thread work and agents write no presence row or table', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernel([threadsPlugin, oneActiveRun, makePresencePlugin()])
      const thread = yield* kernel.invoke(threadsCreate, { title: 'Quiet' })
      yield* kernel.invoke(messagesSend, { thread: thread.id, parts: [{ _tag: 'Text', text: 'hello' }] })
      const sql = yield* SqlClient.SqlClient
      assert.isUndefined(yield* leaseRows, 'no presence table until someone heartbeats or reads')
      assert.lengthOf(yield* sql`SELECT id FROM _migrations WHERE plugin = 'presence'`, 0)
      yield* kernel.invoke(presenceList, { thread: thread.id })
      assert.strictEqual(yield* leaseRows, 0, 'a read creates the table but writes no row')
    }).pipe(Effect.provide(database)),
  )

  it.effect('rejects a call without a thread outside a thread, with a recovery hint', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernel([makePresencePlugin()])
      const error = yield* Effect.flip(kernel.invoke(presenceList, {}))
      assert.strictEqual(error._tag, 'PresenceInputInvalid')
      assert.include(error._tag === 'PresenceInputInvalid' ? error.hint : '', 'mao presence list')
    }).pipe(Effect.provide(database)),
  )
})

/** Opens a `messages.watch` as `who` until the scope closes; resolves once the snapshot arrived, so it is registered. */
const watchThread = (kernel: KernelShape, thread: string, who: Invocation) =>
  Effect.gen(function* () {
    const events = yield* Queue.unbounded<unknown>()
    yield* kernel.stream(messagesWatch, { thread }).pipe(
      Stream.provideService(CurrentInvocation, who),
      Stream.runForEach(event => Queue.offer(events, event)),
      Effect.forkScoped,
    )
    yield* Queue.take(events)
  })

describe('presence.list folds the threads plugin’s live views', () => {
  it.live('merges open messages.watch subscribers by source, lists a subscriber that heartbeats once, and says attended or unattended', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernel([threadsPlugin, makePresencePlugin()])
      const thread = yield* kernel.invoke(threadsCreate, { title: 'Live' })
      const agent = agentCaller('claude', { correlationId: 'agent' })
      yield* Effect.scoped(
        Effect.gen(function* () {
          yield* watchThread(kernel, thread.id, agent)
          const agentsOnly = yield* kernel.invoke(presenceList, { thread: thread.id })
          assert.deepInclude(agentsOnly, { state: 'unattended', watching: 1 })
          assert.deepInclude(agentsOnly.watchers[0], { participant: 'claude', kind: 'agent', source: 'subscription' })

          yield* watchThread(kernel, thread.id, bob)
          yield* watchThread(kernel, thread.id, alice)
          yield* kernel.invoke(presenceWatch, { thread: thread.id, via: 'web' }).pipe(withInvocation(alice))
          const merged = yield* kernel.invoke(presenceList, { thread: thread.id })
          assert.strictEqual(merged.state, 'attended')
          assert.deepStrictEqual(
            merged.watchers.map(watcher => [watcher.participant, watcher.source]),
            [
              ['alice', 'lease'],
              ['claude', 'subscription'],
              ['bob', 'subscription'],
            ],
          )
          assert.strictEqual(merged.watching, 3)
        }),
      )
      const closed = yield* kernel.invoke(presenceList, { thread: thread.id })
      assert.deepStrictEqual(
        closed.watchers.map(watcher => watcher.source),
        ['lease'],
        'closed views leave; the heartbeat lease stays until it expires',
      )
    }).pipe(Effect.provide(database)),
  )

  it.effect('asks for subscribers only when the threads plugin is loaded', () =>
    Effect.gen(function* () {
      let asked = 0
      const presenceGet = defineOperation({
        id: 'presence.get',
        kind: 'query',
        input: Schema.Struct({ thread: Schema.String }),
        output: Schema.Struct({ thread: Schema.String, state: Schema.String, watchers: Schema.Array(Schema.Json) }),
      })
      const counting = definePlugin({
        id: 'presence-get-counter',
        version: '1.0.0',
        operations: [presenceGet],
        setup: Effect.succeed([
          contribute(presenceGet).impl({
            name: 'counter',
            strength: 'default',
            run: input =>
              Effect.sync(() => {
                asked += 1
                return { thread: input.thread, state: 'unattended', watchers: [] }
              }),
          }),
        ]),
      })
      const kernel = yield* makeKernel([counting, makePresencePlugin()])
      const view = yield* kernel.invoke(presenceList, { thread: 't1' })
      assert.strictEqual(view.state, 'unattended')
      assert.strictEqual(asked, 0, 'no threads.get registered: no subscriber query')
    }).pipe(Effect.provide(database)),
  )
})

describe('presence on private threads (members loaded)', () => {
  it.effect('someone who cannot read a private thread neither sees nor joins its presence; a reader does', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernel([threadsPlugin, makeMembersPlugin({ owners: ['root'] }), makePresencePlugin()])
      yield* kernel.invoke(orgsCreate, { id: 'acme', name: 'Acme' }).pipe(withInvocation(root))
      yield* kernel.invoke(membersAdd, { org: 'acme', participant: 'alice', role: 'member' }).pipe(withInvocation(root))
      yield* kernel.invoke(membersAdd, { org: 'acme', participant: 'bob', role: 'member' }).pipe(withInvocation(root))
      const thread = yield* kernel.invoke(threadsCreate, { title: 'Secret' }).pipe(withInvocation(alice))
      yield* kernel.invoke(presenceWatch, { thread: thread.id }).pipe(withInvocation(alice))
      assert.strictEqual((yield* kernel.invoke(presenceList, { thread: thread.id }).pipe(withInvocation(bob))).watching, 1, 'shared: bob sees alice')

      yield* kernel.invoke(threadsUnshare, { thread: thread.id }).pipe(withInvocation(alice))
      const denied = yield* Effect.flip(kernel.invoke(presenceList, { thread: thread.id }).pipe(withInvocation(bob)))
      assert.strictEqual(denied._tag, 'PresenceDenied')
      assert.include(denied._tag === 'PresenceDenied' ? denied.hint : '', 'threads share')
      assert.strictEqual((yield* Effect.flip(kernel.invoke(presenceWatch, { thread: thread.id }).pipe(withInvocation(bob))))._tag, 'PresenceDenied')
      assert.strictEqual(
        (yield* Effect.flip(Stream.runHead(kernel.stream(presenceChanged, { thread: thread.id }).pipe(Stream.provideService(CurrentInvocation, bob)))))._tag,
        'PresenceDenied',
      )
      const readers = yield* kernel.invoke(presenceList, { thread: thread.id }).pipe(withInvocation(alice))
      assert.deepStrictEqual(
        readers.watchers.map(watcher => watcher.participant),
        ['alice'],
        'bob’s refused heartbeat left no lease',
      )
    }).pipe(Effect.provide(database)),
  )
})

describe('presence.changed', () => {
  it.effect('sends the view first, then a new view on join and leave, and nothing on a renewal', () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(10_000)
      const kernel = yield* makeKernel([makePresencePlugin()])
      const views = yield* Queue.unbounded<number>()
      yield* kernel.stream(presenceChanged, { thread: 't1' }).pipe(
        Stream.runForEach(view => Queue.offer(views, view.watching)),
        Effect.forkScoped,
      )
      assert.strictEqual(yield* Queue.take(views), 0)
      yield* kernel.invoke(presenceWatch, { thread: 't1' }).pipe(withInvocation(alice))
      assert.strictEqual(yield* Queue.take(views), 1)
      const renewal = yield* kernel.invoke(presenceWatch, { thread: 't1' }).pipe(withInvocation(alice))
      assert.isFalse(renewal.joined)
      yield* kernel.invoke(presenceWatch, { thread: 't2' }).pipe(withInvocation(bob))
      yield* kernel.invoke(presenceWatch, { thread: 't1' }).pipe(withInvocation(bob))
      assert.strictEqual(yield* Queue.take(views), 2, 'the renewal and the other thread sent nothing before bob joined')
      yield* kernel.invoke(presenceLeave, { thread: 't1' }).pipe(withInvocation(alice))
      assert.strictEqual(yield* Queue.take(views), 1)
    }).pipe(Effect.scoped, Effect.provide(database)),
  )
})

describe('watching chip (Foldkit module in the thread header)', () => {
  it.live('is contributed to thread.header.actions, heartbeats presence.watch and shows the count the answer gives', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernel([exposureBase, layoutPlugin(), makePresencePlugin()])
      const entries = yield* kernel.invoke(uiContributions, {})
      assert.deepInclude(
        entries.map(entry => ({ id: entry.id, plugin: entry.plugin })),
        { id: 'presence.watching', plugin: 'presence' },
      )
      const calls: Array<{ readonly operation: string; readonly input: unknown }> = []
      const fakeView = {
        thread: 't1',
        watching: 3,
        heartbeatMillis: 7_000,
        ttlMillis: 30_000,
        joined: false,
        self: { participant: 'alice', session: 'web-x' },
        watchers: ['alice', 'bob', 'run:r1'].map(participant => ({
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
        })),
      }
      const registry = createRegistry()
      PluginUi.registerContributions({
        registry,
        entries: asRolledBack(entries),
        builtins: {},
        invoke: (operation, input) => kernel.invoke(operation, input),
        invokeById: (operation, input) => {
          calls.push({ operation, input })
          return Effect.succeed(fakeView)
        },
      })
      const body = yield* Effect.promise(() => registry.load(slotItemKey({ slot: 'thread.header.actions', id: 'presence.watching' })))
      assert.isDefined(body)
      const started = Option.getOrThrow(body?.init({ threadId: 't1' }) ?? Option.none())
      assert.deepInclude(started.state, { open: false, view: null, error: null })
      const seen = yield* runCommand(started.commands[0])
      assert.deepStrictEqual(calls[0]?.operation, 'presence.watch')
      assert.deepInclude(calls[0]?.input, { thread: 't1', via: 'web' })
      const shown = Option.getOrThrow(body?.update(started.state, seen, { threadId: 't1' }) ?? Option.none())
      assert.deepNestedInclude(shown, { 'state.view.watching': 3 })
      assert.lengthOf(shown.commands, 1, 'the next heartbeat is scheduled')
      assert.strictEqual(shown.commands[0]?.name, 'PresenceWatch')
      assert.isTrue(Option.isNone(body?.update(shown.state, { _tag: 'Seen', view: 3 }, { threadId: 't1' }) ?? Option.none()), 'a foreign message is refused')

      const broken = createRegistry()
      PluginUi.registerContributions({
        registry: broken,
        entries: asRolledBack(entries),
        builtins: {},
        invoke: (operation, input) => (operation.id === 'ui.module' ? kernel.invoke(operation, input) : Effect.fail(new Error('connection lost'))),
      })
      const offline = yield* Effect.promise(() => broken.load(slotItemKey({ slot: 'thread.header.actions', id: 'presence.watching' })))
      const first = Option.getOrThrow(offline?.init({ threadId: 't1' }) ?? Option.none())
      const failed = yield* runCommand(first.commands[0])
      assert.deepStrictEqual(failed, { _tag: 'Failed', error: 'connection lost. Reopen the thread to retry.' })
    }).pipe(Effect.scoped, Effect.provide(database)),
  )

  it.live('leaves when the tab is hidden or the page unloads and watches again when it is shown', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernel([exposureBase, layoutPlugin(), makePresencePlugin()])
      const entries = yield* kernel.invoke(uiContributions, {})
      const calls: Array<{ readonly operation: string; readonly input: unknown }> = []
      const registry = createRegistry()
      PluginUi.registerContributions({
        registry,
        entries: asRolledBack(entries),
        builtins: {},
        invoke: (operation, input) => kernel.invoke(operation, input),
        // The real plugin answers through its operations, as the page would over the transport.
        invokeById: (operation, input) => {
          calls.push({ operation, input })
          return kernel.invokeEncoded(operation, input).pipe(withInvocation(alice))
        },
      })
      const body = yield* Effect.promise(() => registry.load(slotItemKey({ slot: 'thread.header.actions', id: 'presence.watching' })))
      const input = { threadId: 't1' }
      const started = Option.getOrThrow(body?.init(input) ?? Option.none())
      assert.deepStrictEqual(
        started.commands.map(command => command.name),
        ['PresenceWatch', 'PresenceAwaitVisibility'],
      )
      const seen = yield* runCommand(started.commands[0])
      const shown = Option.getOrThrow(body?.update(started.state, seen, input) ?? Option.none())
      assert.strictEqual((yield* kernel.invoke(presenceList, { thread: 't1' })).watching, 1)

      // The visibility command resolves from the document's own events.
      const page = Object.assign(new EventTarget(), { visibilityState: 'visible' })
      const previous = Object.getOwnPropertyDescriptor(globalThis, 'document')
      Object.defineProperty(globalThis, 'document', { value: page, configurable: true })
      const hiddenMessage = yield* Effect.gen(function* () {
        const waiting = yield* Effect.forkChild(runCommand(started.commands[1]), { startImmediately: true })
        page.visibilityState = 'hidden'
        page.dispatchEvent(new Event('visibilitychange'))
        return yield* Fiber.join(waiting)
      }).pipe(
        Effect.ensuring(
          Effect.sync(() =>
            previous === undefined ? Reflect.deleteProperty(globalThis, 'document') : Object.defineProperty(globalThis, 'document', previous),
          ),
        ),
      )
      assert.deepStrictEqual(hiddenMessage, { _tag: 'Hidden' })

      const hidden = Option.getOrThrow(body?.update(shown.state, hiddenMessage, input) ?? Option.none())
      assert.nestedPropertyVal(hidden, 'state.hidden', true)
      assert.deepStrictEqual(
        hidden.commands.map(command => command.name),
        ['PresenceLeave', 'PresenceAwaitVisibility'],
      )
      yield* runCommand(hidden.commands[0])
      assert.deepInclude(calls.at(-1), { operation: 'presence.leave' })
      assert.strictEqual((yield* kernel.invoke(presenceList, { thread: 't1' })).watching, 0, 'hiding the tab left at once')

      const late = Option.getOrThrow(body?.update(hidden.state, seen, input) ?? Option.none())
      assert.deepStrictEqual(
        late.commands.map(command => command.name),
        ['PresenceLeave'],
        'a heartbeat landing after hide leaves again and schedules none',
      )

      const back = Option.getOrThrow(body?.update(hidden.state, { _tag: 'Shown' }, input) ?? Option.none())
      assert.nestedPropertyVal(back, 'state.hidden', false)
      assert.deepStrictEqual(
        back.commands.map(command => command.name),
        ['PresenceWatch', 'PresenceAwaitVisibility'],
      )
      yield* runCommand(back.commands[0])
      assert.strictEqual((yield* kernel.invoke(presenceList, { thread: 't1' })).watching, 1, 'showing the tab watched again')
    }).pipe(Effect.scoped, Effect.provide(database)),
  )

  it('keeps every input JSON-Schema encodable, so agents and MCP get the operations as tools', () => {
    for (const operation of [presenceWatch, presenceList, presenceLeave]) {
      const document = Schema.toJsonSchemaDocument(operation.input)
      assert.isTrue(Schema.is(Schema.Record(Schema.String, Schema.Json))(document.schema), operation.id)
    }
  })
})

describe('presence names', () => {
  const guest: Invocation = { participant: { id: 'guest:inv_abc:1', kind: 'human' }, scope: {}, correlationId: 'corr-guest' }

  it.effect('names a nameless watcher from its profile, and keeps the raw id without the participants plugin', () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(10_000)
      const kernel = yield* makeKernel([makeParticipantsPlugin(), makePresencePlugin()])
      // An invitation names its guest: the row the Invite sheet wrote, which is not a name the transport carries.
      yield* kernel.invoke(participantsSetFor, { participant: 'guest:inv_abc:1', name: 'Bea' }).pipe(withInvocation(root))
      const beat = yield* kernel.invoke(presenceWatch, { thread: 't1', via: 'web' }).pipe(withInvocation(guest))
      assert.strictEqual(beat.watchers[0]?.name, 'Bea', 'the chip and every caret label read the invited name')

      // A lease that carries its own name keeps it, and a server without participants still lists the raw id.
      yield* kernel.invoke(presenceWatch, { thread: 't1', via: 'cli', name: 'Alice' }).pipe(withInvocation(alice))
      assert.deepStrictEqual(
        (yield* kernel.invoke(presenceList, { thread: 't1' })).watchers.map(watcher => [watcher.participant, watcher.name]),
        [
          ['alice', 'Alice'],
          ['guest:inv_abc:1', 'Bea'],
        ],
      )
      const bare = yield* makeKernel([makePresencePlugin()])
      const alone = yield* bare.invoke(presenceWatch, { thread: 't2', via: 'cli' }).pipe(withInvocation(bob))
      assert.isNull(alone.watchers[0]?.name ?? null, 'a server without participants keeps the raw id')
    }).pipe(Effect.provide(database)),
  )
})

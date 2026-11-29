import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { createRegistry, slotItemKey } from '@maocode/docklayout'
import { type UiContribution, uiContributions } from '@maocode/docklayout/contracts'
import { layoutPlugin } from '@maocode/docklayout/plugin'
import { PluginUi } from '@maocode/docklayout/sources'
import { makeKernel, withInvocation } from '@maocode/kernel'
import { human } from '@maocode/kernel-test/invocation'
import { makeServerClientsPlugin, ServerConnections } from '@maocode/server-clients'
import { node } from '@maocode/storage-sqlite/node'
import { makeConnectionRegistry } from '@maocode/transport'
import { Duration, Effect, Layer, Option, Schedule, Schema } from 'effect'

/**
 * The `server-clients` web surface: the status-bar chip (`statusbar.items`) and the Clients panel. The producer asks for
 * the Effect UI body (`version: 2`) and both modules still answer the v1 Foldkit body, which is what a rollback of that
 * declaration serves and what this headless file drives — against the real plugin and a real `ConnectionRegistry`
 * through the page's `invokeById` path, so the operations' answers reach the chip and the panel without a browser.
 */

const alice = human('alice')

const database = Layer.mergeAll(node({ filename: ':memory:' }), NodeServices.layer)

type Kernel = Effect.Success<ReturnType<typeof makeKernel>>
type InvokeById = (operation: string, input: Schema.Json) => Effect.Effect<unknown, unknown>

/** The page's call by operation id, as the signed-in owner: an `@admin` token on a serving installation. */
const asOwner =
  (kernel: Kernel): InvokeById =>
  (operation, input) =>
    kernel.invokeEncoded(operation, input).pipe(withInvocation(alice))

/**
 * The producer asks for the Effect UI body on both modules; the v1 Foldkit body each module still answers is what a page
 * without the v2 API hosts, so dropping the declaration is what this file's bodies run as.
 */
const asRolledBack = (entries: ReadonlyArray<UiContribution>): ReadonlyArray<UiContribution> =>
  entries.map(entry => {
    assert.deepNestedInclude(entry, { 'source.version': 2 }, `${entry.id} asks for the Effect UI body`)
    return entry.source._tag === 'Module' ? { ...entry, source: { _tag: 'Module', path: entry.source.path } } : entry
  })

/** One loaded body, the way the layout hosts it: its own state per instance and its view rendered to text. */
const load = (kernel: Kernel, options: { readonly slot?: string; readonly id: string }, invokeById: InvokeById) =>
  Effect.gen(function* () {
    const entries = yield* kernel.invoke(uiContributions, {})
    const registry = createRegistry()
    PluginUi.registerContributions({
      registry,
      entries: asRolledBack(entries),
      builtins: {},
      invoke: (operation, input) => kernel.invoke(operation, input),
      invokeById,
    })
    const key = options.slot === undefined ? options.id : slotItemKey({ slot: options.slot, id: options.id })
    const body = yield* Effect.promise(() => registry.load(key))
    if (body === undefined) return yield* Effect.die(new Error(`${options.id} did not load`))
    return body
  })

type Body = Effect.Success<ReturnType<typeof load>>

type Answer = {
  readonly state: unknown
  readonly commands: ReadonlyArray<{ readonly effect: Effect.Effect<unknown> }>
}

/** A body instance: its first answer, and one step that runs the next Command the answer scheduled. */
const startedOf = (body: Body, input: Schema.Json) => {
  const start: Answer = Option.getOrThrow(body.init(input))
  const apply = (answer: Answer, message: Schema.Json): Answer => Option.getOrThrow(body.update(answer.state, message, input))
  const step = (answer: Answer) =>
    Effect.gen(function* () {
      const command = answer.commands[0]
      if (command === undefined) return yield* Effect.die(new Error('the body scheduled no command here'))
      return apply(answer, Schema.decodeUnknownSync(Schema.Json)(yield* command.effect))
    })
  return { start, apply, step }
}

/** The chip's state: the answer it last showed, and whether it stopped asking. */
type ChipState = {
  readonly view: { readonly clients: ReadonlyArray<unknown>; readonly remote: number; readonly activeTurns: number } | null
  readonly blocked: boolean
  readonly open: boolean
}
type PanelState = {
  readonly tab: 'live' | 'history'
  readonly live: {
    readonly serving: boolean
    readonly hint: string | null
    readonly clients: ReadonlyArray<{
      readonly id: string
      readonly participant: { readonly id: string }
      readonly client: { readonly name?: string | undefined; readonly host?: string | undefined } | null
      readonly remoteAddress: string | null
      readonly inFlight: ReadonlyArray<{ readonly operation: string; readonly thread: string | null }>
      readonly calls: number
      readonly closedAt: number | null
    }>
    readonly remote: number
    readonly activeTurns: number
  } | null
  readonly history: ReadonlyArray<{ readonly id: string; readonly closedAt: number | null }> | null
  readonly error: string | null
}

// SAFETY: hosted() decoded the state with the module's own State schema before update/view saw it, so its fields are
// the ones the module declares above.
const chipState = (answer: Answer) => answer.state as ChipState
// SAFETY: same for the panel: its decodeState ran before the body was hosted.
const panelState = (answer: Answer) => answer.state as PanelState

/** The plugin persists through a fiber, so a read retries until the row it needs is there (10 ms, 5 s cap). */
const eventually = <A, E, R>(read: Effect.Effect<A, E, R>, done: (value: A) => boolean) =>
  read.pipe(Effect.repeat({ until: done, schedule: Schedule.spaced(Duration.millis(10)) }), Effect.timeout(Duration.seconds(5)))

/** Two remote sessions (relay is always remote) and one loopback web session; the first holds an agent turn in flight. */
const openRemoteSessions = (registry: Effect.Success<ReturnType<typeof makeConnectionRegistry>>) => {
  const first = registry.open({
    id: 'relay-a',
    transport: 'relay',
    participant: { id: 'alice', kind: 'human' },
    client: { kind: 'web', name: 'maocode web', host: 'mac-studio' },
    remoteAddress: 'relay:did:a',
  })
  const second = registry.open({
    id: 'relay-b',
    transport: 'relay',
    participant: { id: 'bob', kind: 'human' },
    client: { kind: 'cli', name: 'mao', host: 'worker-a', user: 'bob' },
    remoteAddress: 'relay:did:b',
  })
  registry.open({ id: 'web', transport: 'websocket', participant: { id: 'owner', kind: 'human' }, remoteAddress: '127.0.0.1' })
  first.started({ requestId: 's1', operation: 'agent.run', kind: 'invoke', input: { thread: 't1' } })
  return { first, second }
}

/** What a page whose token lacks `@admin` gets back: the transport's wire error, not a silently empty answer. */
const denied: InvokeById = () =>
  Effect.fail({
    _tag: 'OperationDenied',
    operationId: 'server.clients',
    required: '@admin',
    message: 'server.clients needs @admin',
    hint: 'Add "@admin" to server.expose for this token.',
  })

describe('server clients web surface', () => {
  it.live('contributes the chip to statusbar.items and a Clients panel kind that can repeat', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernel([layoutPlugin(), makeServerClientsPlugin()])
      const entries = yield* kernel.invoke(uiContributions, {})
      const summary = entries.map(entry =>
        entry._tag === 'SlotItem'
          ? { _tag: entry._tag, plugin: entry.plugin, slot: entry.slot, id: entry.id }
          : { _tag: entry._tag, plugin: entry.plugin, id: entry.id, title: entry.title, multiple: entry.multiple },
      )
      assert.deepInclude(summary, { _tag: 'SlotItem', plugin: 'server-clients', slot: 'statusbar.items', id: 'server-clients.remote' })
      assert.deepInclude(summary, { _tag: 'PanelKind', plugin: 'server-clients', id: 'server-clients.clients', title: 'Clients', multiple: true })
    }).pipe(Effect.provide(database)),
  )

  it.live('the chip stays hidden with nothing remote connected, shows "<remote> remote · <turns> running" with two remote sessions and one turn', () =>
    Effect.gen(function* () {
      const quiet = yield* makeConnectionRegistry()
      quiet.open({ id: 'web', transport: 'websocket', participant: { id: 'owner', kind: 'human' }, remoteAddress: '127.0.0.1' })
      const quietKernel = yield* makeKernel([layoutPlugin(), makeServerClientsPlugin()]).pipe(Effect.provideService(ServerConnections, quiet))
      const quietChip = startedOf(yield* load(quietKernel, { slot: 'statusbar.items', id: 'server-clients.remote' }, asOwner(quietKernel)), { pollMillis: 0 })
      const quietAnswer = yield* quietChip.step(quietChip.start)
      assert.isNull(chipState(quietAnswer).view, 'nothing remote connected: the status bar shows nothing')
      assert.lengthOf(quietAnswer.commands, 1, 'the chip keeps asking while a client could connect')

      const registry = yield* makeConnectionRegistry()
      const kernel = yield* makeKernel([layoutPlugin(), makeServerClientsPlugin()]).pipe(Effect.provideService(ServerConnections, registry))
      const { first } = openRemoteSessions(registry)
      const chip = startedOf(yield* load(kernel, { slot: 'statusbar.items', id: 'server-clients.remote' }, asOwner(kernel)), { pollMillis: 0 })
      const seen = yield* chip.step(chip.start)
      assert.strictEqual(chipState(seen).view?.remote, 2)
      assert.strictEqual(chipState(seen).view?.activeTurns, 1)

      // The list carries who, where and what runs, and the chip opens it on click (the phone's read of the answer).
      const opened = chip.apply(seen, { _tag: 'Toggled' })
      assert.isTrue(chipState(opened).open)
      assert.strictEqual(chipState(opened).view?.clients.length, 3, 'two remote sessions and the page itself')

      // The turn ends: the next answer counts nothing running (the poll the last answer scheduled runs again).
      const poll = seen.commands[0]
      if (poll === undefined) assert.fail('the chip scheduled no next poll')
      first.ended('s1')
      const after = chip.apply(opened, Schema.decodeUnknownSync(Schema.Json)(yield* poll.effect))
      assert.strictEqual(chipState(after).view?.remote, 2)
      assert.strictEqual(chipState(after).view?.activeTurns, 0)
    }).pipe(Effect.provide(database)),
  )

  it.live('the chip renders nothing when the caller lacks @admin, and stops asking', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernel([layoutPlugin(), makeServerClientsPlugin()])
      const chip = startedOf(yield* load(kernel, { slot: 'statusbar.items', id: 'server-clients.remote' }, denied), { pollMillis: 0 })
      const failed = yield* chip.step(chip.start)
      assert.isNull(chipState(failed).view, 'a denial is not an error in the status bar')
      assert.isTrue(chipState(failed).blocked)
      assert.lengthOf(failed.commands, 0, 'a denied chip does not poll again')
    }).pipe(Effect.provide(database)),
  )

  it.live(
    'the panel lists who, what client, where, since when and the in-flight calls, and two instances keep their own tab',
    () =>
      Effect.gen(function* () {
        const registry = yield* makeConnectionRegistry()
        const kernel = yield* makeKernel([layoutPlugin(), makeServerClientsPlugin()]).pipe(Effect.provideService(ServerConnections, registry))
        const { first, second } = openRemoteSessions(registry)
        const body = yield* load(kernel, { id: 'server-clients.clients' }, asOwner(kernel))
        const one = startedOf(body, { pollMillis: 0 })
        const two = startedOf(body, { pollMillis: 0 })
        const live = yield* one.step(one.start)
        const other = yield* two.step(two.start)
        const shown = panelState(live)
        assert.strictEqual(shown.live?.remote, 2)
        assert.strictEqual(shown.live?.activeTurns, 1)
        const aliceRow = shown.live?.clients.find(session => session.participant.id === 'alice')
        assert.strictEqual(aliceRow?.client?.name, 'maocode web')
        assert.strictEqual(aliceRow?.client?.host, 'mac-studio')
        assert.deepStrictEqual(
          aliceRow?.inFlight.map(call => [call.operation, call.thread]),
          [['agent.run', 't1']],
        )
        const pageRow = shown.live?.clients.find(session => session.participant.id === 'owner')
        assert.strictEqual(pageRow?.remoteAddress, '127.0.0.1', 'a client that did not say what it is shows its address')

        // Switching one instance to History leaves the other on the live tab (rule 7).
        const toHistory = one.apply(live, { _tag: 'TabSelected', tab: 'history' })
        assert.strictEqual(panelState(toHistory).tab, 'history')
        assert.strictEqual(panelState(other).tab, 'live')
        assert.deepStrictEqual(panelState(other), shown, 'the untouched instance still shows the live list')

        // A closed session is in the history the tab reads.
        first.close()
        second.close()
        const history = yield* eventually(one.step(toHistory), answer => (panelState(answer).history ?? []).some(session => session.closedAt !== null))
        const closed = (panelState(history).history ?? []).filter(session => session.closedAt !== null)
        assert.deepStrictEqual(
          closed.map(session => session.id).sort(),
          ['relay-a', 'relay-b'],
          'both closed remote sessions are in the history tab; the open page session is not closed',
        )
      }).pipe(Effect.provide(database)),
    // SQLite writes through the plugin's queue, so the history tab waits for the rows a close records.
    15_000,
  )

  it.live('a denied panel says how to recover instead of showing an empty list', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernel([layoutPlugin(), makeServerClientsPlugin()])
      const body = yield* load(kernel, { id: 'server-clients.clients' }, denied)
      const panel = startedOf(body, { pollMillis: 0 })
      const failed = yield* panel.step(panel.start)
      assert.strictEqual(panelState(failed).error, 'Add "@admin" to server.expose for this token, or run mao server clients on the server.')
      assert.lengthOf(failed.commands, 0, 'a denied panel does not poll again')
    }).pipe(Effect.provide(database)),
  )
})

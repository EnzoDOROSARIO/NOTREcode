import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { createRegistry, slotItemKey } from '@maocode/docklayout'
import { type UiContribution, uiContributions } from '@maocode/docklayout/contracts'
import { layoutPlugin } from '@maocode/docklayout/plugin'
import { PluginUi } from '@maocode/docklayout/sources'
import { contribute, definePlugin, makeKernel } from '@maocode/kernel'
import { toolsExposed } from '@maocode/mcp/contracts'
import { portalsPlugin } from '@maocode/portals'
import { node } from '@maocode/storage-sqlite/node'
import { Effect, FileSystem, Layer, Option, Path, Schema } from 'effect'

/**
 * The status-bar count of a thread's open portals (`portals.status`, `plugins/portals/ui/portals-status.js`): the plugin
 * contributes it to `statusbar.items`, and the chip polls `portals.list` for the thread the shell passes, counts only
 * the portals still open, and draws nothing for a thread with none — or for a caller who may not read the list.
 */

const owner = { id: 'alice', kind: 'human' } as const

const database = Layer.unwrap(
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    return node({ filename: path.join(yield* fs.makeTempDirectoryScoped(), 'portals-ui.db') })
  }),
).pipe(Layer.provideMerge(NodeServices.layer))

/** `tools.exposed` with no entries: the base every plugin's `exposeTools` adds to, as presence's UI test has it. */
const exposureBase = definePlugin({
  id: 'exposure-base',
  version: '1.0.0',
  operations: [toolsExposed],
  setup: Effect.succeed([contribute(toolsExposed).impl({ name: 'base', strength: 'default', run: () => Effect.succeed([]) })]),
})

const portal = (id: string, change: { readonly status?: string; readonly expiresAt?: number; readonly port?: number; readonly title?: string } = {}) => ({
  id,
  thread: 't1',
  owner: 'alice',
  port: change.port ?? 5173,
  process: 'dev',
  title: change.title ?? 'Web dev server',
  createdAt: 1_700_000_000_000,
  expiresAt: change.expiresAt ?? 1_700_028_800_000,
  closedAt: change.status === 'closed' ? 1_700_000_050_000 : null,
  status: change.status ?? 'open',
})

/** The chip's state as the page decodes it: the body's own types are erased (a plugin module, not the shell's code). */
const Status = Schema.Struct({
  state: Schema.Struct({
    threadId: Schema.String,
    portals: Schema.NullOr(Schema.Array(Schema.Struct({ id: Schema.String }))),
    hidden: Schema.Boolean,
    open: Schema.Boolean,
  }),
  commands: Schema.Array(Schema.Struct({ name: Schema.String })),
})
const Seen = Schema.Struct({ _tag: Schema.Literal('Seen'), portals: Schema.Array(Schema.Struct({ id: Schema.String })) })

const decode = <A>(schema: Schema.ConstraintDecoder<A>, value: unknown): A => Option.getOrThrow(Schema.decodeUnknownOption(schema)(value))

/**
 * The producer asks for the Effect UI body (`version: 2`, mounted by the page's slot host); the same module still answers
 * the v1 Foldkit body, which is what a rollback of that declaration serves and what the cases below drive headlessly.
 */
const asRolledBack = (entries: ReadonlyArray<UiContribution>): ReadonlyArray<UiContribution> =>
  entries.map(entry => {
    assert.deepNestedInclude(entry, { 'source.version': 2 }, `${entry.id} asks for the Effect UI body`)
    return entry.source._tag === 'Module' ? { ...entry, source: { _tag: 'Module', path: entry.source.path } } : entry
  })

/** Runs one Command a chip returned: the poll sleeps first, so each runs alone. */
const runCommand = <A>(command: { readonly effect: Effect.Effect<A> } | undefined) =>
  command === undefined ? Effect.die(new Error('the chip returned no command here')) : command.effect

describe('the portals status item', () => {
  it.live('is contributed to statusbar.items by the plugin', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernel([exposureBase, layoutPlugin(), portalsPlugin({ owner, gateway: false })])
      const entries = yield* kernel.invoke(uiContributions, {})
      assert.deepInclude(
        entries.map(entry => ({ id: entry.id, plugin: entry.plugin, slot: entry._tag === 'SlotItem' ? entry.slot : undefined })),
        { id: 'portals.status', plugin: 'portals', slot: 'statusbar.items' },
      )
    }).pipe(Effect.scoped, Effect.provide(database)),
  )

  it.live('counts the thread’s open portals, keeps polling, and hides when the thread closes or the read is denied', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernel([exposureBase, layoutPlugin(), portalsPlugin({ owner, gateway: false })])
      const entries = yield* kernel.invoke(uiContributions, {})
      const calls: Array<{ readonly operation: string; readonly input: unknown }> = []
      const registry = createRegistry()
      PluginUi.registerContributions({
        registry,
        entries: asRolledBack(entries),
        builtins: {},
        // The page reads the chip's module through `ui.module`; only the portal read is answered below.
        invoke: (operation, input) => kernel.invoke(operation, input),
        invokeById: (operation, input) => {
          calls.push({ operation, input })
          return Effect.succeed([portal('ptl_a'), portal('ptl_b', { title: 'Storybook', port: 6006 }), portal('ptl_c', { status: 'closed' })])
        },
      })
      const body = yield* Effect.promise(() => registry.load(slotItemKey({ slot: 'statusbar.items', id: 'portals.status' })))
      assert.isDefined(body)
      // The slot hands its input to the view and starts the chip from a mount keyed by the thread, so `init` only sets
      // the hidden state; the thread the shell passed starts the timer.
      const started = Option.getOrThrow(body?.init({ threadId: 't1' }) ?? Option.none())
      assert.deepStrictEqual(decode(Status, started), {
        state: { threadId: '', portals: null, hidden: true, open: false },
        commands: [],
      })
      const running = Option.getOrThrow(body?.update(started.state, { _tag: 'Starting', threadId: 't1' }, { threadId: 't1' }) ?? Option.none())
      assert.deepStrictEqual(
        decode(Status, running).commands.map(command => command.name),
        ['PortalsStatusPoll'],
      )
      const seen = yield* runCommand(running.commands[0])
      assert.deepStrictEqual(calls, [{ operation: 'portals.list', input: { thread: 't1' } }])
      assert.deepStrictEqual(
        decode(Seen, seen).portals.map(entry => entry.id),
        ['ptl_a', 'ptl_b'],
        'a closed portal is not in the status bar',
      )
      const shown = Option.getOrThrow(body?.update(running.state, seen, { threadId: 't1' }) ?? Option.none())
      assert.strictEqual(decode(Status, shown).state.portals?.length, 2)
      assert.deepStrictEqual(
        decode(Status, shown).commands.map(command => command.name),
        ['PortalsStatusPoll'],
        'the chip keeps polling while the thread is open',
      )

      // A thread that is not open has no portals to count: nothing is drawn and nothing is asked.
      const closed = Option.getOrThrow(body?.update(shown.state, { _tag: 'Starting', threadId: '' }, { threadId: '' }) ?? Option.none())
      assert.deepStrictEqual(decode(Status, closed).state, { threadId: '', portals: null, hidden: true, open: false })
      assert.deepStrictEqual(decode(Status, closed).commands, [])

      // A caller whose token cannot read the list stops asking instead of showing an error in the status bar.
      const denied = Option.getOrThrow(body?.update(shown.state, { _tag: 'Failed', denied: true }, { threadId: 't1' }) ?? Option.none())
      assert.deepStrictEqual(decode(Status, denied).state, { threadId: 't1', portals: null, hidden: true, open: false })
      assert.deepStrictEqual(decode(Status, denied).commands, [])
    }).pipe(Effect.scoped, Effect.provide(database)),
  )
})

import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { contribute, defineOperation, definePlugin, makeKernel, type KernelShape } from '@maocode/kernel'
import { temporaryDatabase } from '@maocode/kernel-test/database'
import { Effect, Layer, PubSub, Ref, Schema, Stream } from 'effect'
import { triggersCheck, triggersPlugin, triggersSource, triggersSources } from '../src/index.ts'

/** A fresh SQLite file per test, from a temp directory the scope removes. */
const database = temporaryDatabase('maocode.sqlite')

/**
 * `plugins.outcomes` and `plugins.history` in `@maocode/plugin-host`'s shape, so the source is proven against the
 * events the host really publishes — including a history entry beside every outcome.
 */
const Changes = Schema.Struct({ added: Schema.Array(Schema.String), removed: Schema.Array(Schema.String), changed: Schema.Array(Schema.String) })
const Outcome = Schema.Union([
  Schema.TaggedStruct('Reloaded', {
    entry: Schema.Number,
    generation: Schema.Number,
    millis: Schema.Number,
    changes: Changes,
    imported: Schema.Array(Schema.String),
  }),
  Schema.TaggedStruct('Unchanged', { entry: Schema.optionalKey(Schema.Number) }),
  Schema.TaggedStruct('Kept', { entry: Schema.optionalKey(Schema.Number), generation: Schema.Number, reason: Schema.String }),
  Schema.TaggedStruct('Reverted', {
    from: Schema.optionalKey(Schema.Number),
    target: Schema.optionalKey(Schema.Number),
    entry: Schema.Number,
    generation: Schema.Number,
    reason: Schema.String,
    plugins: Schema.Array(Schema.String),
  }),
])
type Outcome = typeof Outcome.Type
const PluginEvent = Schema.Struct({ seq: Schema.Number, outcome: Outcome })
const HistoryEntry = Schema.Struct({
  id: Schema.Number,
  at: Schema.Number,
  manifest: Schema.String,
  files: Schema.Record(Schema.String, Schema.String),
  status: Schema.Literals(['active', 'good', 'rejected', 'reverted']),
})
type HistoryEntry = typeof HistoryEntry.Type

const pluginsOutcomes = defineOperation({
  id: 'plugins.outcomes',
  kind: 'subscription',
  description: 'Fixture: the plugin reload outcomes a test publishes; starts with the recent ones, like the host.',
  input: Schema.Struct({}),
  output: PluginEvent,
})

const pluginsHistory = defineOperation({
  id: 'plugins.history',
  kind: 'query',
  description: 'Fixture: the plugin versions the test host tried to serve, newest last.',
  input: Schema.Struct({}),
  output: Schema.Array(HistoryEntry),
})

interface Host {
  readonly outcomes: PubSub.PubSub<typeof PluginEvent.Type>
  readonly history: Ref.Ref<ReadonlyArray<HistoryEntry>>
  readonly published: Ref.Ref<number>
}

const makeHost = Effect.gen(function* () {
  return {
    outcomes: yield* PubSub.unbounded<typeof PluginEvent.Type>({ replay: 16 }),
    history: yield* Ref.make<ReadonlyArray<HistoryEntry>>([]),
    published: yield* Ref.make(0),
  } satisfies Host
})

const fixtureHost = (host: Host) =>
  definePlugin({
    id: 'fixture-plugin-host',
    version: '1.0.0',
    operations: [pluginsOutcomes, pluginsHistory],
    setup: Effect.succeed([
      contribute(pluginsOutcomes).impl({ name: 'fixture', run: () => Stream.fromPubSub(host.outcomes) }),
      contribute(pluginsHistory).impl({ name: 'fixture', run: () => Ref.get(host.history) }),
    ]),
  })

/**
 * One plugin reload as the host records it: the history entry first (stamped `at`), then the outcome. `seq` and the
 * history id are the same number here, so a test can name either.
 */
const publish = (host: Host, at: number, outcome: (entry: number) => Outcome) =>
  Effect.gen(function* () {
    const id = yield* Ref.updateAndGet(host.published, previous => previous + 1)
    yield* Ref.update(host.history, entries => [...entries, { id, at, manifest: `manifest-${id}`, files: {}, status: 'good' as const }])
    yield* PubSub.publish(host.outcomes, { seq: id, outcome: outcome(id) })
  })

/** The event at `index`, so a short stream fails the assertion that asked for it instead of the index access. */
const at = <A>(events: ReadonlyArray<A>, index: number): A => {
  const event = events[index]
  if (event === undefined) throw new Error(`expected an event at ${index}, got ${events.length}`)
  return event
}

const plugins = (host: Host) => [triggersPlugin({ reconcileInterval: '1 day', restartDelay: '1 day' }), fixtureHost(host)]

const collect = (
  kernel: KernelShape,
  config: typeof Schema.Json.Type,
  options: { readonly cursor: typeof Schema.Json.Type; readonly createdAt: number },
  count: number,
) =>
  kernel.stream(triggersSource, { triggerId: 'probe', type: 'plugin', config, cursor: options.cursor, createdAt: options.createdAt }).pipe(
    Stream.take(count),
    Stream.runCollect,
    Effect.map(events => [...events]),
  )

const reverted =
  (reason: string, plugins: ReadonlyArray<string>) =>
  (entry: number): Outcome => ({ _tag: 'Reverted', entry, generation: entry + 1, reason, plugins })

describe('the plugin source', () => {
  it.effect('is listed by triggers.sources and validated by triggers.check', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernel(plugins(yield* makeHost))
      const source = (yield* kernel.invoke(triggersSources, {})).find(entry => entry.type === 'plugin')
      assert.isDefined(source, 'triggers.sources lists the plugin source')
      assert.include(JSON.stringify(source?.config), 'Reverted', 'its JSON Schema names the outcomes it watches')

      assert.deepStrictEqual(yield* kernel.invoke(triggersCheck, { type: 'plugin', config: { on: ['Reverted'] } }), {
        summary: 'plugin Reverted',
        once: false,
        operations: [],
      })
      assert.strictEqual(
        (yield* kernel.invoke(triggersCheck, { type: 'plugin', config: { on: ['Reverted', 'Kept'], plugin: '@maocode/web' } })).summary,
        'plugin Reverted,Kept of @maocode/web',
      )

      for (const config of [{ on: ['Exploded'] }, { on: [] }, { on: ['Kept'], plugin: '@maocode/web' }]) {
        const refused = yield* Effect.result(kernel.invoke(triggersCheck, { type: 'plugin', config }))
        assert.strictEqual(refused._tag, 'Failure', `${JSON.stringify(config)} is refused`)
      }
    }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeServices.layer, database))),
  )

  it.effect('a Reverted outcome fires once and a Reloaded one does not, unless it is watched', () =>
    Effect.gen(function* () {
      const host = yield* makeHost
      const kernel = yield* makeKernel(plugins(host))
      yield* publish(host, 1_000_010, entry => ({
        _tag: 'Reloaded',
        entry,
        generation: 2,
        millis: 3,
        changes: { added: ['@maocode/web'], removed: [], changed: [] },
        imported: [],
      }))
      yield* publish(host, 1_000_020, reverted('two defects during probation', ['@maocode/web']))
      yield* publish(host, 1_000_030, reverted('a person asked for the previous version', ['@maocode/web']))

      const events = yield* collect(kernel, { on: ['Reverted'] }, { cursor: null, createdAt: 1_000_000 }, 2)
      assert.deepStrictEqual(
        events.map(event => event.key),
        ['plugin:2', 'plugin:3'],
        'the Reloaded outcome is not watched',
      )
      const first = at(events, 0)
      assert.deepInclude(first, { subject: 'plugin:@maocode/web', cursor: { seq: 2, entry: 2 } })
      assert.match(first.summary, /^plugin Reverted @maocode\/web: two defects during probation$/)
      assert.deepInclude(first.data, { seq: 2 })
    }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeServices.layer, database))),
  )

  it.effect('history older than the trigger never fires it', () =>
    Effect.gen(function* () {
      const host = yield* makeHost
      const kernel = yield* makeKernel(plugins(host))
      yield* publish(host, 1_000_000 - 60_000, reverted('probation defects, long before the trigger existed', ['@maocode/web']))
      yield* publish(host, 1_000_010, reverted('after the trigger was created', ['@maocode/web']))

      const events = yield* collect(kernel, { on: ['Reverted'] }, { cursor: null, createdAt: 1_000_000 }, 1)
      assert.deepStrictEqual(
        events.map(event => event.key),
        ['plugin:2'],
        'the outcome from before the trigger is a baseline, not a fire',
      )
    }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeServices.layer, database))),
  )

  it.effect('a restart from the cursor does not refire an outcome it handled, and a new process still fires', () =>
    Effect.gen(function* () {
      const host = yield* makeHost
      const kernel = yield* makeKernel(plugins(host))
      const createdAt = 1_000_000
      yield* publish(host, createdAt - 60_000, reverted('before the trigger', ['@maocode/web']))
      yield* publish(host, createdAt + 10, reverted('after the trigger', ['@maocode/web']))
      const first = at(yield* collect(kernel, { on: ['Reverted'] }, { cursor: null, createdAt }, 1), 0)
      assert.deepStrictEqual(first.cursor, { seq: 2, entry: 2 })

      yield* publish(host, createdAt + 20, reverted('while the trigger watched', ['@maocode/web']))
      const restarted = yield* collect(kernel, { on: ['Reverted'] }, { cursor: first.cursor ?? null, createdAt }, 1)
      assert.deepStrictEqual(
        restarted.map(event => event.key),
        ['plugin:3'],
        'the replayed outcomes are already handled',
      )

      // `plugins.outcomes` numbers its events per process: the cursor of a process that published more than this one
      // must not swallow an outcome a newer history entry proves is new.
      yield* publish(host, createdAt + 30, reverted('in a fresh process', ['@maocode/web']))
      const fresh = yield* collect(kernel, { on: ['Reverted'] }, { cursor: { seq: 9, entry: 3 }, createdAt }, 1)
      assert.deepStrictEqual(
        fresh.map(event => event.key),
        ['plugin:4'],
      )
    }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeServices.layer, database))),
  )

  it.effect('plugin: only outcomes that name it count', () =>
    Effect.gen(function* () {
      const host = yield* makeHost
      const kernel = yield* makeKernel(plugins(host))
      yield* publish(host, 1_000_010, reverted('another plugin', ['@maocode/other']))
      yield* publish(host, 1_000_020, entry => ({
        _tag: 'Reloaded',
        entry,
        generation: 2,
        millis: 3,
        changes: { added: [], removed: [], changed: ['@maocode/web'] },
        imported: [],
      }))
      yield* publish(host, 1_000_030, reverted('this one', ['@maocode/web']))

      const events = yield* collect(kernel, { on: ['Reloaded', 'Reverted'], plugin: '@maocode/web' }, { cursor: null, createdAt: 1_000_000 }, 2)
      assert.deepStrictEqual(
        events.map(event => event.key),
        ['plugin:2', 'plugin:3'],
      )
    }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeServices.layer, database))),
  )
})

import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { contribute, definePlugin, type KernelShape, makeKernel, type Plugin } from '@maocode/kernel'
import { SqlitePlatform } from '@maocode/storage-sqlite'
import { triggersPlugin, triggersSource } from '@maocode/triggers'
import { Effect, FileSystem, Layer, Path, Ref, Schema, Stream } from 'effect'
import { type AccountView, accountsList, type Quota } from '../src/contracts.ts'
import { accountQuotaSource } from '../src/quota-source.ts'

const account = (id: string) => ({
  id,
  kind: 'claude' as const,
  displayName: 'Claude Max',
  host: 'local',
  profileDir: null,
  secret: null,
  provider: null,
  enabled: true,
  priority: 0,
  labels: [],
  allowExtraUsage: false,
  createdAt: 0,
})

const quota = (
  id: string,
  changes: {
    readonly remainingPercent: number | null
    readonly checkedAt: number
    readonly exhausted?: boolean
    readonly exhaustedUntil?: number
    readonly state?: 'known' | 'unknown'
  },
): Quota => ({
  account: id,
  state: changes.state ?? 'known',
  windows: [],
  extraUsage: null,
  exhausted: changes.exhausted ?? false,
  exhaustedUntil: changes.exhaustedUntil ?? null,
  remainingPercent: changes.remainingPercent,
  reason: null,
  checkedAt: changes.checkedAt,
})

const view = (accountId: string, reading: Quota | null): AccountView => ({ account: account(accountId), auth: null, quota: reading })

/**
 * A stand-in for the `accounts.list` the source reads: the next answer per call, the last one repeated. It contributes
 * only the query, so no account CLI can run and nothing is stored.
 */
const fixture = (answers: ReadonlyArray<ReadonlyArray<AccountView>>): Effect.Effect<Plugin> =>
  Effect.map(Ref.make(0), calls =>
    definePlugin({
      id: 'fixture-quota',
      version: '1.0.0',
      operations: [accountsList],
      setup: Effect.succeed([
        contribute(accountsList).impl({
          name: 'fixture',
          run: () =>
            Effect.map(
              Ref.updateAndGet(calls, count => count + 1),
              count => answers[Math.min(count - 1, answers.length - 1)] ?? [],
            ),
        }),
        ...accountQuotaSource,
      ]),
    }),
  )

/** A kernel on a fresh SQLite file: triggers (which owns the source registry) plus the fixture answers. */
const kernel = (answers: ReadonlyArray<ReadonlyArray<AccountView>>) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const root = yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-quota-source-' })
    const services = yield* Layer.build(Layer.mergeAll(NodeServices.layer, SqlitePlatform.node({ filename: path.join(root, 'maocode.sqlite') })))
    const answersPlugin = yield* fixture(answers)
    return yield* makeKernel([triggersPlugin({ reconcileInterval: '1 day', restartDelay: '1 day' }), answersPlugin]).pipe(Effect.provideContext(services))
  })

const stream = (built: KernelShape, config: typeof Schema.Json.Type) =>
  built.stream(triggersSource, { triggerId: 'probe', type: 'accounts.quota', config, cursor: null, createdAt: 0 })

const checkpoints = <A extends { readonly checkpoint?: boolean }>(events: ReadonlyArray<A>) => events.filter(event => event.checkpoint !== true)

describe('the accounts.quota source', () => {
  it.live('fires on low, exhausted and recovered, reading the recorded quota of accounts.list', () => {
    const answers = [
      [view('claude-1', quota('claude-1', { remainingPercent: 50, checkedAt: 1_000 }))],
      [view('claude-1', quota('claude-1', { remainingPercent: 5, checkedAt: 2_000 }))],
      [view('claude-1', quota('claude-1', { remainingPercent: 0, exhausted: true, exhaustedUntil: 9_000, checkedAt: 3_000 }))],
      [view('claude-1', quota('claude-1', { remainingPercent: 80, checkedAt: 4_000 }))],
    ]
    return Effect.gen(function* () {
      const built = yield* kernel(answers)
      const events = yield* stream(built, { everyMs: 10 }).pipe(
        Stream.filter(event => event.checkpoint !== true),
        Stream.take(3),
        Stream.runCollect,
        Effect.map(collected => [...collected]),
      )
      assert.deepStrictEqual(
        events.map(event => event.summary),
        ['claude-1 quota low (5% left)', 'claude-1 quota exhausted (0% left)', 'claude-1 quota recovered (80% left)'],
      )
      assert.deepStrictEqual(
        events.map(event => event.key),
        ['quota:claude-1:low:2000', 'quota:claude-1:exhausted:3000', 'quota:claude-1:recovered:4000'],
      )
      for (const event of events) assert.strictEqual(event.subject, 'account:claude-1')
      assert.deepInclude(events[1]?.data ?? {}, { account: 'claude-1', event: 'exhausted', remainingPercent: 0, exhaustedUntil: 9_000 })
    }).pipe(Effect.provide(NodeServices.layer), Effect.orDie)
  })

  it.live('never fires for an account whose quota is unknown or never read', () => {
    const answers = [[view('claude-1', quota('claude-1', { remainingPercent: null, state: 'unknown', checkedAt: 1_000 })), view('codex-1', null)]]
    return Effect.gen(function* () {
      const built = yield* kernel(answers)
      const events = yield* stream(built, { everyMs: 10 }).pipe(
        Stream.take(3),
        Stream.runCollect,
        Effect.map(collected => [...collected]),
      )
      assert.deepStrictEqual(
        checkpoints(events).map(event => event.summary),
        [],
      )
    }).pipe(Effect.provide(NodeServices.layer), Effect.orDie)
  })
})

import { assert, describe, it } from '@effect/vitest'
import { CallerGrant, definePlugin, type KernelShape } from '@maocode/kernel'
import { Effect, Schema } from 'effect'
import { runKind, runsFork, runsList, runsStart } from '../src/index.ts'
import { bootKernel, platform, scratch } from './fixtures.ts'

/**
 * `runs.start` sits in the `@default` exposure group, so every client may call it. What it starts is what costs: a kind
 * that spends the owner's model accounts (`agent.turn`) declares its start operation, and a caller granted only
 * `runs.start` cannot start it. Without that, a paired device or a `@default` token reaches the owner's accounts.
 */

/** A kind that spends the owner's accounts, like `agent.turn`: it declares the operation a caller must be granted. */
const gatedKind = 'fixture.gated'

/** A kind that only records what it was asked: no start operation, so any exposed caller may start it. */
const plainKind = 'fixture.plain'

const Output = Schema.Struct({ ok: Schema.Boolean })

const gatedPlugin = definePlugin({
  id: 'fixture-gated',
  version: '1.0.0',
  setup: Effect.succeed([
    ...runKind({
      kind: gatedKind,
      description: 'Spends the owner’s accounts: only a caller granted agent.run may start it.',
      input: Schema.Struct({}),
      output: Output,
      startOperation: 'agent.run',
      run: () => Effect.succeed({ ok: true }),
    }),
    ...runKind({
      kind: plainKind,
      description: 'Records what it was asked; nothing of the owner’s is spent.',
      input: Schema.Struct({}),
      output: Output,
      run: () => Effect.succeed({ ok: true }),
    }),
  ]),
})

/** One kernel with the runs engine and the fixture kinds; `use` calls it as a caller granted `granted` when given. */
const session = <A, E>(options: { readonly granted?: ReadonlyArray<string>; readonly use: (kernel: KernelShape) => Effect.Effect<A, E, never> }) =>
  Effect.scoped(
    Effect.gen(function* () {
      const dirs = yield* scratch
      const kernel = yield* bootKernel({ db: dirs.db, plugins: [gatedPlugin] })
      const caller =
        options.granted === undefined ? options.use(kernel) : options.use(kernel).pipe(Effect.provideService(CallerGrant, new Set(options.granted)))
      return yield* caller
    }),
  ).pipe(Effect.provide(platform))

const started = (kernel: KernelShape, kind: string, runId: string) => kernel.invoke(runsStart, { kind, input: {}, runId })

describe('runs.start checks a kind against the caller’s grant', () => {
  it.effect('a caller with no grant starts anything: the person at the keyboard is unrestricted', () =>
    session({
      use: kernel =>
        Effect.gen(function* () {
          const run = yield* started(kernel, gatedKind, 'local-gated')
          assert.strictEqual(run.state, 'completed')
        }),
    }),
  )

  it.effect('a caller granted runs.start but not the kind’s start operation is refused, and the refusal says how to grant it', () =>
    session({
      granted: ['runs.start', 'runs.get'],
      use: kernel =>
        Effect.gen(function* () {
          const refused = yield* Effect.flip(started(kernel, gatedKind, 'restricted-gated'))
          assert.strictEqual(refused._tag, 'OperationDenied')
          if (refused._tag !== 'OperationDenied') return
          assert.include(refused.reason, gatedKind)
          assert.include(refused.reason, 'agent.run', 'names the operation to grant')
          assert.include(refused.reason, 'mao pair --expose agent.run', 'names how to grant it to a device')
          assert.include(refused.reason, 'server.expose', 'names how to grant it to a token')
          // The refusal happens at admit: nothing was started or journaled.
          assert.deepStrictEqual(yield* kernel.invoke(runsList, {}), [])
        }),
    }),
  )

  it.effect('a caller granted the kind’s start operation starts it', () =>
    session({
      granted: ['runs.start', 'agent.run'],
      use: kernel =>
        Effect.gen(function* () {
          const run = yield* started(kernel, gatedKind, 'granted-gated')
          assert.strictEqual(run.state, 'completed')
        }),
    }),
  )

  it.effect('forking a run of the kind starts nothing for a caller without its start operation either', () =>
    session({
      use: kernel =>
        Effect.gen(function* () {
          const source = yield* started(kernel, gatedKind, 'fork-source')
          assert.strictEqual(source.runId, 'fork-source')
          assert.strictEqual((yield* kernel.invoke(runsList, {})).length, 1)
          const refused = yield* Effect.flip(
            kernel.invoke(runsFork, { runId: 'fork-source', through: 0 }).pipe(Effect.provideService(CallerGrant, new Set(['runs.start', 'runs.fork']))),
          )
          assert.strictEqual(refused._tag, 'OperationDenied')
          if (refused._tag !== 'OperationDenied') return
          assert.include(refused.reason, 'agent.run')
          assert.include(refused.hint ?? '', 'mao pair --expose agent.run')
        }),
    }),
  )

  it.effect('a kind that declares no start operation stays startable by a restricted caller: it spends nothing', () =>
    session({
      granted: ['runs.start'],
      use: kernel =>
        Effect.gen(function* () {
          const run = yield* started(kernel, plainKind, 'restricted-plain')
          assert.strictEqual(run.state, 'completed')
        }),
    }),
  )
})

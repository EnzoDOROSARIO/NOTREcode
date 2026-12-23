import { assert, describe, it } from '@effect/vitest'
import { contribute, Verdict } from '@notrecode/kernel/contribution'
import { CallerGrant } from '@notrecode/kernel/invocation'
import { type KernelShape } from '@notrecode/kernel/kernel-service'
import { definePlugin } from '@notrecode/kernel/plugin'
import { SqlitePlatform } from '@notrecode/storage/platform-sqlite'
import { Effect, Ref, Schema } from 'effect'
import { SqlClient } from 'effect/sql'
import { activity, awaitEvent, runChild, runKind } from '../src/authoring.ts'
import { runsChildren, runsCompensate, runsFork, runsGet, runsKinds, runsList, runsResume, runsRetry, runsSkip, runsStart } from '../src/index.ts'
import { bootKernel, platform, scratch } from './fixtures.ts'

/**
 * `runs.start` sits in the `@default` exposure group, so every client may call it. What it starts is what costs: a kind
 * that spends the owner's model accounts (`agent.turn`) declares its start operation, and a caller granted only
 * `runs.start` cannot start it. Without that, a paired device or a `@default` token reaches the owner's accounts.
 */

/** A kind that spends the owner's accounts, like `agent.turn`: it declares the operation a caller must be granted. */
const gatedKind = 'fixture.gated'

/** A kind that neither reads nor writes the owner's resources: it declares `startOperation: null`, any exposed caller may start it. */
const plainKind = 'fixture.plain'

/** A kind whose plugin forgot to declare a start operation: a restricted caller must not start it (fail closed). */
const undeclaredKind = 'fixture.undeclared'

/** A gated kind that parks on an event: `runs.resume` re-drives it, so the gate must cover resume too. */
const holdKind = 'fixture.gated-hold'

/** A gated kind that fails once: `runs.retry` re-drives it, so the gate must cover retry too. */
const failKind = 'fixture.gated-fail'

/** A parent kind that starts nothing itself: its body starts a gated child with `runChild`. */
const parentKind = 'fixture.parent'

const Output = Schema.Struct({ ok: Schema.Boolean })

const gatedPlugin = definePlugin({
  id: 'fixture-gated',
  version: '1.0.0',
  setup: Effect.gen(function* () {
    // One failure per kernel: the first drive of `failKind` fails, and its retry succeeds.
    const failures = yield* Ref.make(1)

    return [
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
        description: 'Records what it was asked; declares null because any exposed caller may start it.',
        input: Schema.Struct({}),
        output: Output,
        startOperation: null,
        run: () => Effect.succeed({ ok: true }),
      }),
      ...runKind({
        kind: undeclaredKind,
        description: 'Its plugin declares no start operation, which every kind must do.',
        input: Schema.Struct({}),
        output: Output,
        run: () => Effect.succeed({ ok: true }),
      }),
      ...runKind({
        kind: holdKind,
        description: 'Parks on an event, so resuming it re-drives the kind.',
        input: Schema.Struct({}),
        output: Output,
        startOperation: 'agent.run',
        run: () => Effect.as(awaitEvent('hold'), { ok: true }),
      }),
      ...runKind({
        kind: failKind,
        description: 'Fails once, then succeeds: retrying it re-drives the kind.',
        input: Schema.Struct({}),
        output: Output,
        startOperation: 'agent.run',
        run: () =>
          Effect.gen(function* () {
            const left = yield* Ref.getAndUpdate(failures, count => Math.max(0, count - 1))
            return yield* activity('step', left > 0 ? Effect.fail(new Error('boom once, then retryable')) : Effect.succeed({ ok: true }), { output: Output })
          }),
      }),
      ...runKind({
        kind: parentKind,
        description: 'Starts a gated child run with runChild: the child creation is the spending step.',
        input: Schema.Struct({}),
        output: Output,
        startOperation: null,
        run: () => runChild(gatedKind, {}, { input: Schema.Struct({}), output: Output }),
      }),
    ]
  }),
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
          assert.include(refused.reason, 'notre pair --expose agent.run', 'names how to grant it to a device')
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
          assert.include(refused.hint ?? '', 'notre pair --expose agent.run')
        }),
    }),
  )

  it.effect('a kind declaring `startOperation: null` is explicitly safe: any exposed caller starts it', () =>
    session({
      granted: ['runs.start'],
      use: kernel =>
        Effect.gen(function* () {
          const run = yield* started(kernel, plainKind, 'restricted-plain')
          assert.strictEqual(run.state, 'completed')
        }),
    }),
  )

  it.effect('a kind that declares no start operation is refused for a granted caller (fail closed) and allowed for the owner', () =>
    session({
      use: kernel =>
        Effect.gen(function* () {
          const refused = yield* Effect.flip(
            started(kernel, undeclaredKind, 'restricted-undeclared').pipe(Effect.provideService(CallerGrant, new Set(['runs.start']))),
          )
          assert.strictEqual(refused._tag, 'OperationDenied')
          if (refused._tag !== 'OperationDenied') return
          assert.include(refused.reason, undeclaredKind)
          assert.include(refused.reason, 'declares no startOperation')
          assert.include(refused.reason, 'startOperation: null', 'names the explicit safe declaration')
          assert.include(refused.reason, 'the plugin that registers it must name the operation', 'tells the plugin what to declare')
          // Nothing was journaled by the refused start.
          assert.deepStrictEqual(yield* kernel.invoke(runsList, {}), [])
          // The owner at the keyboard carries no grant: the kind stays startable for them.
          assert.strictEqual((yield* started(kernel, undeclaredKind, 'owner-undeclared')).state, 'completed')
        }),
    }),
  )

  it.effect('runs.resume re-drives a run of the kind only for a caller granted its start operation, never for the owner alone', () =>
    session({
      use: kernel =>
        Effect.gen(function* () {
          // The owner starts the run at the keyboard: no grant, so the kind check passes.
          const parked = yield* started(kernel, holdKind, 'resume-hold')
          assert.strictEqual(parked.state, 'waiting')
          const resume = kernel.invoke(runsResume, { runId: 'resume-hold' })
          const restricted = new Set(['runs.start', 'runs.resume', 'runs.get'])
          const refused = yield* Effect.flip(resume.pipe(Effect.provideService(CallerGrant, restricted)))
          assert.strictEqual(refused._tag, 'OperationDenied')
          if (refused._tag !== 'OperationDenied') return
          assert.include(refused.reason, holdKind)
          assert.include(refused.reason, 'agent.run', 'names the operation to grant')
          assert.include(refused.reason, 'notre pair --expose agent.run', 'names how to grant it to a device')
          assert.include(refused.reason, 'server.expose', 'names how to grant it to a token')
          assert.include(refused.hint ?? '', 'operations.explain', 'points at how to inspect the guard')
          // Refused before the run moved: it still waits for its event.
          assert.strictEqual((yield* kernel.invoke(runsGet, { runId: 'resume-hold' })).state, 'waiting')
          // The owner at the keyboard (no grant) and a caller granted the kind's start operation both resume it.
          assert.strictEqual((yield* resume).state, 'waiting')
          const granted = yield* resume.pipe(Effect.provideService(CallerGrant, new Set(['runs.resume', 'agent.run'])))
          assert.strictEqual(granted.state, 'waiting')
        }),
    }),
  )

  it.effect('runs.retry re-drives a failed run of the kind only for a caller granted its start operation', () =>
    session({
      use: kernel =>
        Effect.gen(function* () {
          const failed = yield* started(kernel, failKind, 'retry-fail')
          assert.strictEqual(failed.state, 'failed')
          const retry = kernel.invoke(runsRetry, { runId: 'retry-fail' })
          const refused = yield* Effect.flip(retry.pipe(Effect.provideService(CallerGrant, new Set(['runs.start', 'runs.retry', 'runs.get']))))
          assert.strictEqual(refused._tag, 'OperationDenied')
          if (refused._tag !== 'OperationDenied') return
          assert.include(refused.reason, failKind)
          assert.include(refused.reason, 'agent.run')
          // Nothing ran: the failed run is untouched.
          assert.strictEqual((yield* kernel.invoke(runsGet, { runId: 'retry-fail' })).state, 'failed')
          // The owner at the keyboard retries it; the kind's one failure is spent, so this drive completes.
          assert.strictEqual((yield* retry).state, 'completed')
        }),
    }),
  )

  it.effect('runs.skip refuses a restricted caller and permits the owner', () =>
    session({
      use: kernel =>
        Effect.gen(function* () {
          assert.strictEqual((yield* started(kernel, failKind, 'skip-fail')).state, 'failed')
          const skip = kernel.invoke(runsSkip, { runId: 'skip-fail', activity: 'step', value: { ok: true } })
          const refused = yield* Effect.flip(skip.pipe(Effect.provideService(CallerGrant, new Set(['runs.skip']))))
          assert.strictEqual(refused._tag, 'OperationDenied')
          if (refused._tag !== 'OperationDenied') return
          assert.include(refused.reason, 'agent.run')
          assert.include(refused.reason, 'notre pair --expose agent.run')
          assert.strictEqual((yield* kernel.invoke(runsGet, { runId: 'skip-fail' })).state, 'failed')
          assert.strictEqual((yield* skip).state, 'completed')
        }),
    }),
  )

  it.effect('runs.compensate runs the kind’s undo activities only for a caller granted its start operation', () =>
    session({
      use: kernel =>
        Effect.gen(function* () {
          assert.strictEqual((yield* started(kernel, failKind, 'compensate-fail')).state, 'failed')
          const compensate = kernel.invoke(runsCompensate, { runId: 'compensate-fail', confirm: true })
          const refused = yield* Effect.flip(compensate.pipe(Effect.provideService(CallerGrant, new Set(['runs.compensate', 'runs.get']))))
          assert.strictEqual(refused._tag, 'OperationDenied')
          if (refused._tag !== 'OperationDenied') return
          assert.include(refused.reason, failKind)
          assert.include(refused.reason, 'agent.run')
          assert.include(refused.reason, 'notre pair --expose agent.run')
          assert.strictEqual((yield* kernel.invoke(runsGet, { runId: 'compensate-fail' })).compensation?.state, undefined, 'nothing was undone')
          const granted = yield* compensate.pipe(Effect.provideService(CallerGrant, new Set(['runs.compensate', 'agent.run'])))
          assert.strictEqual(granted.compensation?.state, 'done')
        }),
    }),
  )

  it.effect('a caller granted the kind’s start operation retries a failed run of it', () =>
    session({
      use: kernel =>
        Effect.gen(function* () {
          const failed = yield* started(kernel, failKind, 'retry-granted')
          assert.strictEqual(failed.state, 'failed')
          const retried = yield* kernel
            .invoke(runsRetry, { runId: 'retry-granted' })
            .pipe(Effect.provideService(CallerGrant, new Set(['runs.retry', 'agent.run'])))
          assert.strictEqual(retried.state, 'completed')
        }),
    }),
  )

  it.effect('a resume of an unknown run answers RunNotFound for a restricted caller, not a denial about the kind', () =>
    session({
      use: kernel =>
        Effect.gen(function* () {
          const missing = yield* Effect.flip(
            kernel.invoke(runsResume, { runId: 'no-such-run' }).pipe(Effect.provideService(CallerGrant, new Set(['runs.resume']))),
          )
          assert.strictEqual(missing._tag, 'RunNotFound')
        }),
    }),
  )

  it.effect('runChild refuses a gated child for a restricted caller, before writing the child run', () =>
    session({
      granted: ['runs.start', 'runs.get', 'runs.children'],
      use: kernel =>
        Effect.gen(function* () {
          // The parent kind declares no start operation, so the parent's own admit guard passes; the child is what spends.
          const parent = yield* started(kernel, parentKind, 'child-restricted')
          assert.strictEqual(parent.state, 'failed')
          assert.include(parent.reason ?? '', gatedKind, 'names the child kind')
          assert.include(parent.reason ?? '', 'agent.run', 'names the operation to grant')
          assert.include(parent.reason ?? '', 'notre pair --expose agent.run', 'names how to grant it')
          // The child was never created: nothing of the owner's was spent.
          assert.deepStrictEqual(yield* kernel.invoke(runsChildren, { runId: 'child-restricted' }), [])
        }),
    }),
  )

  it.effect('a restricted caller is refused, with a retry hint, when the run kinds cannot be read', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const dirs = yield* scratch
        const unreadableKinds = definePlugin({
          id: 'fixture-unreadable-kinds',
          version: '1.0.0',
          setup: Effect.succeed([
            contribute(runsKinds).admit({ name: 'unreadable', guard: () => Effect.succeed(Verdict.deny('the kind registry is unreadable')) }),
          ]),
        })
        const kernel = yield* bootKernel({ db: dirs.db, plugins: [gatedPlugin, unreadableKinds] })
        const refused = yield* Effect.flip(started(kernel, plainKind, 'kinds-unreadable').pipe(Effect.provideService(CallerGrant, new Set(['runs.start']))))
        assert.strictEqual(refused._tag, 'OperationDenied')
        if (refused._tag !== 'OperationDenied') return
        assert.strictEqual(refused.operationId, runsStart.id, 'the start guard refuses, not a later lookup')
        assert.include(refused.reason, 'could not be checked')
        assert.include(refused.reason, 'the kind registry is unreadable')
        assert.include(refused.reason, 'retry')
      }),
    ).pipe(Effect.provide(platform)),
  )

  it.effect('a restricted caller is refused, with a retry hint, when the run it re-drives cannot be read', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const dirs = yield* scratch
        const kernel = yield* bootKernel({ db: dirs.db, plugins: [gatedPlugin] })
        assert.strictEqual((yield* started(kernel, holdKind, 'journal-unreadable')).state, 'waiting')
        // The journal breaks under the engine: its table is gone, so every read of the run fails.
        yield* Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient
          yield* sql`ALTER TABLE runs RENAME TO runs_unreadable`
        }).pipe(Effect.provide(SqlitePlatform.node({ filename: dirs.db })))
        const refused = yield* Effect.flip(
          kernel.invoke(runsResume, { runId: 'journal-unreadable' }).pipe(Effect.provideService(CallerGrant, new Set(['runs.resume']))),
        )
        assert.strictEqual(refused._tag, 'OperationDenied')
        if (refused._tag !== 'OperationDenied') return
        assert.include(refused.reason, 'could not be checked')
        assert.include(refused.reason, 'retry')
      }),
    ).pipe(Effect.provide(platform)),
  )

  it.effect('runChild starts the gated child for the owner at the keyboard', () =>
    session({
      use: kernel =>
        Effect.gen(function* () {
          const parent = yield* started(kernel, parentKind, 'child-owner')
          assert.strictEqual(parent.state, 'completed')
          const children = yield* kernel.invoke(runsChildren, { runId: 'child-owner' })
          assert.deepStrictEqual(
            children.map(child => [child.kind, child.state]),
            [[gatedKind, 'completed']],
          )
        }),
    }),
  )
})

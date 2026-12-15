import { assert, describe, it } from '@effect/vitest'
import { contribute } from '@notrecode/kernel/contribution'
import { defineOperation } from '@notrecode/kernel/operation'
import { definePlugin, type Plugin } from '@notrecode/kernel/plugin'
import { SqlitePlatform } from '@notrecode/storage-sqlite'
import { Deferred, Effect, Fiber, Layer, Schema } from 'effect'
import { SqlClient } from 'effect/sql'
import { runsDriving, runsGet, runsHandover, runsRecover, runsStart } from '../src/index.ts'
import { fileLines, fixtureAppend, platform, restart, scratch } from './fixtures.ts'

/** The appended lines without the idempotency key each one carries. */
const written = (file: string) => Effect.map(fileLines(file), all => all.map(line => line.split('\t').at(-1) ?? ''))

const lines = (file: string, ...values: ReadonlyArray<string>) => ({ kind: 'fixture.lines', input: { path: file, lines: values }, runId: 'run-1' })

/** Holds the append of `line` open until released: the step a server is in when it hands its port over. */
const gate = (line: string, id = 'gate') =>
  Effect.gen(function* () {
    const reached = yield* Deferred.make<void>()
    const release = yield* Deferred.make<void>()

    const plugin = definePlugin({
      id,
      version: '1.0.0',
      setup: Effect.succeed([
        contribute(fixtureAppend).around({
          name: 'gate',
          band: 'outermost',
          wrap: next => input =>
            input.line === line ? Effect.andThen(Effect.andThen(Deferred.succeed(reached, undefined), Deferred.await(release)), next(input)) : next(input),
        }),
      ]),
    })
    return { plugin, reached: Deferred.await(reached), release: Deferred.succeed(release, undefined) }
  })

/**
 * The same plugin as the next build ships it: same id and version, one more operation. Its plan identity differs, so a
 * run the previous build pinned names a generation this process never loaded (479686af → 63fd1e25 on 2026-12-15 added
 * `runs.driving` and nothing else).
 */
const nextBuildOf = <R>(plugin: Plugin<R>): Plugin<R> => ({
  ...plugin,
  operations: [
    ...(plugin.operations ?? []),
    defineOperation({
      id: `${plugin.id}.added`,
      kind: 'query',
      description: 'An operation the next build added. Read-only.',
      input: Schema.Struct({}),
      output: Schema.Struct({}),
    }),
  ],
})

/**
 * plans/03-harness.md, progressive takeover: a server handing its port over lets each run it drives finish the step it is
 * in, then stop at the next boundary with its lease released and its state still `running`, so the next server's
 * `runs.recover` continues it from the journal at once instead of the old server finishing the whole run.
 */
describe('runs.handover: a draining server hands its runs over at the next step', () => {
  it.live('finishes the step in flight, stops before the next, and the next process completes the run with no step twice', () =>
    Effect.gen(function* () {
      const { db, file } = yield* scratch
      const held = yield* gate('B')
      yield* restart({
        db,
        plugins: [held.plugin],
        use: session =>
          Effect.gen(function* () {
            const started = yield* Effect.forkChild(session.kernel.invoke(runsStart, lines(file, 'A', 'B', 'C')))
            yield* held.reached
            assert.deepStrictEqual(yield* session.kernel.invoke(runsHandover, {}), { runIds: ['run-1'] })
            yield* held.release
            const stopped = yield* Fiber.join(started)
            assert.strictEqual(stopped.state, 'running', 'the run stays running for the next server: nothing settled it')
            assert.deepStrictEqual(yield* written(file), ['A', 'B'], 'the step in flight finished, the next one did not start here')
            assert.deepStrictEqual(yield* session.kernel.invoke(runsDriving, {}), { runIds: [] }, 'its lease is released at once')
          }),
      })
      // The same plugins, so the run's pinned plan still matches; B already committed, so its gate is never reached again.
      yield* restart({
        db,
        plugins: [held.plugin],
        use: session =>
          Effect.gen(function* () {
            const report = yield* session.kernel.invoke(runsRecover, {})
            assert.deepStrictEqual(
              report.resumed.map(run => [run.runId, run.state]),
              [['run-1', 'completed']],
            )
            assert.deepStrictEqual(yield* written(file), ['A', 'B', 'C'], 'the next process ran only the step that never ran')
          }),
      })
    }).pipe(Effect.scoped, Effect.provide(platform)),
  )

  /**
   * A handover is not a restart that failed to get past the same point: the old server released its lease at the step
   * boundary, so the next server takes the run over without spending its redrive budget.
   */
  it.live('two handovers of one run leave its redrive budget untouched, even with maxRedrives 1', () =>
    Effect.gen(function* () {
      const { db, file } = yield* scratch
      const heldB = yield* gate('B', 'gate-b')
      const heldD = yield* gate('D', 'gate-d')
      const plugins = [heldB.plugin, heldD.plugin]
      const runs = { maxRedrives: 1 }
      yield* restart({
        db,
        runs,
        plugins,
        use: session =>
          Effect.gen(function* () {
            const started = yield* Effect.forkChild(session.kernel.invoke(runsStart, lines(file, 'A', 'B', 'C', 'D', 'E')))
            yield* heldB.reached
            assert.deepStrictEqual(yield* session.kernel.invoke(runsHandover, {}), { runIds: ['run-1'] })
            yield* heldB.release
            const stopped = yield* Fiber.join(started)
            assert.strictEqual(stopped.state, 'running', 'the run stays running for the next server')
            assert.deepStrictEqual(yield* written(file), ['A', 'B'])
          }),
      })
      yield* restart({
        db,
        runs,
        plugins,
        use: session =>
          Effect.gen(function* () {
            const recovering = yield* Effect.forkChild(session.kernel.invoke(runsRecover, {}))
            yield* heldD.reached
            assert.deepStrictEqual(yield* session.kernel.invoke(runsHandover, {}), { runIds: ['run-1'] })
            yield* heldD.release
            yield* Fiber.join(recovering)
            assert.deepStrictEqual(yield* written(file), ['A', 'B', 'C', 'D'])
          }),
      })
      yield* restart({
        db,
        runs,
        plugins,
        use: session =>
          Effect.gen(function* () {
            const report = yield* session.kernel.invoke(runsRecover, {})
            assert.deepStrictEqual(report.failed, [])
            assert.deepStrictEqual(
              report.resumed.map(run => [run.runId, run.state]),
              [['run-1', 'completed']],
            )
            const run = yield* session.kernel.invoke(runsGet, { runId: 'run-1' })
            assert.strictEqual(run.redrives, 0, 'handovers spent no redrive budget')
            assert.deepStrictEqual(yield* written(file), ['A', 'B', 'C', 'D', 'E'])
          }),
      })
    }).pipe(Effect.scoped, Effect.provide(platform)),
  )

  /**
   * 2026-12-15 17:17: a handover to a new build left an agent turn `running` with no owner for good. The successor's
   * `runs.recover` asked for the generation the run pinned, which no fresh process holds, got `PlanDrift` and only
   * reported it, so nothing ever drove the run again.
   */
  it.live('a successor on a newer build of the same plugins continues the handed-over run on its own plugins', () =>
    Effect.gen(function* () {
      const { db, file } = yield* scratch
      const held = yield* gate('B')
      yield* restart({
        db,
        plugins: [held.plugin],
        use: session =>
          Effect.gen(function* () {
            const started = yield* Effect.forkChild(session.kernel.invoke(runsStart, lines(file, 'A', 'B', 'C')))
            yield* held.reached
            yield* session.kernel.invoke(runsHandover, {})
            yield* held.release
            assert.strictEqual((yield* Fiber.join(started)).state, 'running')
          }),
      })
      yield* restart({
        db,
        plugins: [nextBuildOf(held.plugin)],
        use: session =>
          Effect.gen(function* () {
            const report = yield* session.kernel.invoke(runsRecover, {})
            assert.deepStrictEqual(report.drifted, [], 'a pin no process can load any more is not a reason to leave the run')
            assert.deepStrictEqual(
              report.resumed.map(run => [run.runId, run.state]),
              [['run-1', 'completed']],
            )
            assert.deepStrictEqual(yield* written(file), ['A', 'B', 'C'])
          }),
      })
    }).pipe(Effect.scoped, Effect.provide(platform)),
  )

  /**
   * The build 479686af handed its runs over without marking them (`handed_over` came with fe06d39456): the successor
   * finds a plain `running` row with no lease, on a pin it never loaded.
   */
  it.live('a run an older build handed over unmarked is continued by a successor on a newer build', () =>
    Effect.gen(function* () {
      const { db, file } = yield* scratch
      const held = yield* gate('B')
      yield* restart({
        db,
        plugins: [held.plugin],
        use: session =>
          Effect.gen(function* () {
            const started = yield* Effect.forkChild(session.kernel.invoke(runsStart, lines(file, 'A', 'B', 'C')))
            yield* held.reached
            yield* session.kernel.invoke(runsHandover, {})
            yield* held.release
            assert.strictEqual((yield* Fiber.join(started)).state, 'running')
          }),
      })
      const sql = SqlClient.SqlClient.pipe(Effect.provideContext(yield* Layer.build(SqlitePlatform.node({ filename: db }))))
      yield* Effect.flatMap(sql, client => client`UPDATE runs SET handed_over = 0 WHERE run_id = 'run-1'`)
      yield* restart({
        db,
        plugins: [nextBuildOf(held.plugin)],
        use: session =>
          Effect.gen(function* () {
            const report = yield* session.kernel.invoke(runsRecover, {})
            assert.deepStrictEqual(report.drifted, [])
            assert.deepStrictEqual(
              report.resumed.map(run => [run.runId, run.state]),
              [['run-1', 'completed']],
            )
            assert.deepStrictEqual(yield* written(file), ['A', 'B', 'C'])
          }),
      })
    }).pipe(Effect.scoped, Effect.provide(platform)),
  )

  /** When a plugin the run pinned is gone, no server can continue it on that code: it fails, saying how to run it again. */
  it.live('a successor without a plugin the run pinned fails it with the re-pin command instead of leaving it running', () =>
    Effect.gen(function* () {
      const { db, file } = yield* scratch
      const held = yield* gate('B')
      yield* restart({
        db,
        plugins: [held.plugin],
        use: session =>
          Effect.gen(function* () {
            const started = yield* Effect.forkChild(session.kernel.invoke(runsStart, lines(file, 'A', 'B', 'C')))
            yield* held.reached
            yield* session.kernel.invoke(runsHandover, {})
            yield* held.release
            assert.strictEqual((yield* Fiber.join(started)).state, 'running')
          }),
      })
      yield* restart({
        db,
        use: session =>
          Effect.gen(function* () {
            const report = yield* session.kernel.invoke(runsRecover, {})
            assert.deepStrictEqual(report.drifted, [])
            assert.deepStrictEqual(
              report.failed.map(failure => failure.runId),
              ['run-1'],
            )
            const run = yield* session.kernel.invoke(runsGet, { runId: 'run-1' })
            assert.strictEqual(run.state, 'failed')
            assert.include(run.reason ?? '', 'gate@1.0.0')
            assert.include(run.reason ?? '', 'notre runs retry run-1 --re-pin')
            assert.deepStrictEqual(yield* written(file), ['A', 'B'], 'nothing ran on plugins the run did not pin')
          }),
      })
    }).pipe(Effect.scoped, Effect.provide(platform)),
  )
})

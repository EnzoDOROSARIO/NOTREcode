import { assert, describe, it } from '@effect/vitest'
import { layerSqlite } from '@notrecode/events-bus'
import { contribute } from '@notrecode/kernel/contribution'
import { makeKernel } from '@notrecode/kernel/kernel'
import type { KernelShape } from '@notrecode/kernel/kernel-service'
import { definePlugin, type Plugin } from '@notrecode/kernel/plugin'
import { Host } from '@notrecode/host'
import { HostLifetime } from '@notrecode/runtime-contracts/services'
import { SqlitePlatform } from '@notrecode/storage-sqlite'
import { Clock, Deferred, Effect, Fiber, Layer, Stream } from 'effect'
import { SqlClient } from 'effect/sql'
import { runsApprove, runsCancel, runsGet, runsPlugin, runsRecover, runsResume, runsStart, runsWatch } from '../src/index.ts'
import { fileLines, fixtureAppend, linesPlugin, platform, scratch, type Services } from './fixtures.ts'

/** Holds the drive before line `B` until the test opens it, in whichever process drives the run. */
const gateAtB = Effect.gen(function* () {
  const reached = yield* Deferred.make<void>()
  const open = yield* Deferred.make<void>()
  const plugin = definePlugin({
    id: 'fixture-gate',
    version: '1.0.0',
    setup: Effect.succeed([
      contribute(fixtureAppend).around({
        name: 'gate',
        band: 'outermost',
        wrap: next => input =>
          input.line === 'B' ? Deferred.succeed(reached, undefined).pipe(Effect.andThen(Deferred.await(open)), Effect.andThen(next(input))) : next(input),
      }),
    ]),
  })

  return { plugin, reached: Deferred.await(reached), open: Deferred.succeed(open, undefined) }
})

type Lifetime = typeof HostLifetime.Service

/** What `notre serve` and the shared terminal server say of themselves. */
const server: Lifetime = { recoverRuns: true, takesRuns: true }
/** What the CLI says of a one-shot command; whether a server is live is read from the home. */
const shortCommand: Lifetime = { submitOnly: true, recoverRuns: false, takesRuns: false }

/** One process on the home: its own connection, and the event bus every process of the home shares. */
const process = (options: { readonly db: string; readonly lifetime: Lifetime; readonly plugins?: ReadonlyArray<Plugin<Services>> }) =>
  Effect.gen(function* () {
    const storage = yield* Layer.build(SqlitePlatform.node({ filename: options.db }))
    const bus = yield* Layer.build(Layer.provide(layerSqlite({ probeIntervalMs: 5 }), Layer.succeedContext(storage)))
    const plugins: ReadonlyArray<Plugin<Services>> = [runsPlugin({ pollInterval: '10 millis' }), linesPlugin(), ...(options.plugins ?? [])]
    const kernel = yield* makeKernel(plugins).pipe(
      Effect.provideService(HostLifetime, options.lifetime),
      Effect.provideContext(bus),
      Effect.provideContext(storage),
    )

    return { kernel, sql: SqlClient.SqlClient.pipe(Effect.provideContext(storage)) }
  })

const reaches = (kernel: KernelShape, state: string) =>
  kernel.stream(runsWatch, { runId: 'run-1' }).pipe(
    Stream.filter(entry => entry.event._tag === 'Lifecycle' && entry.event.state === state),
    Stream.runHead,
    Effect.timeout('8 seconds'),
  )

/** How often the run was claimed, and how many of those claims were a recovery. */
const claimsOf = (sql: Effect.Effect<SqlClient.SqlClient>) =>
  Effect.flatMap(sql, client => Effect.map(client`SELECT epoch, redrives FROM runs WHERE run_id = 'run-1'`, rows => rows[0]))

describe('a short command beside a live server', () => {
  it.live('starts a run that the server drives once, and its exit takes nothing down', () =>
    Effect.gen(function* () {
      const { db, file } = yield* scratch
      const gate = yield* gateAtB
      const live = yield* process({ db, lifetime: server, plugins: [gate.plugin] })
      yield* Effect.scoped(
        Effect.gen(function* () {
          const command = yield* process({ db, lifetime: shortCommand, plugins: [gate.plugin] })
          const start = { kind: 'fixture.lines', input: { path: file, lines: ['A', 'B'] }, runId: 'run-1' }
          // What `agent.run` does for a mail's wake: write the turn down, answer, and start it on a fork.
          assert.strictEqual((yield* command.kernel.invoke(runsStart, { ...start, deferDrive: true })).state, 'queued')
          const fork = yield* Effect.forkChild(command.kernel.invoke(runsStart, start))
          yield* gate.reached.pipe(Effect.timeout('8 seconds'))
          // The command is done and its process ends, while the run is in the middle of its work.
          yield* Fiber.interrupt(fork)
        }),
      )
      assert.strictEqual((yield* live.kernel.invoke(runsGet, { runId: 'run-1' })).state, 'running')
      assert.deepInclude(yield* claimsOf(live.sql), { epoch: 1, redrives: 0 })
      yield* gate.open
      yield* reaches(live.kernel, 'completed')
      assert.deepInclude(yield* claimsOf(live.sql), { epoch: 1, redrives: 0 })
      assert.strictEqual((yield* fileLines(file)).length, 2)
    }).pipe(Effect.scoped, Effect.provide(platform)),
  )

  it.live('that waits for its run gets the result the server reached', () =>
    Effect.gen(function* () {
      const { db, file } = yield* scratch
      const live = yield* process({ db, lifetime: server })
      const command = yield* process({ db, lifetime: shortCommand })
      const run = yield* command.kernel
        .invoke(runsStart, { kind: 'fixture.lines', input: { path: file, lines: ['A'] }, runId: 'run-1' })
        .pipe(Effect.timeout('8 seconds'))
      assert.strictEqual(run.state, 'completed')
      assert.deepInclude(yield* claimsOf(live.sql), { epoch: 1, redrives: 0 })
    }).pipe(Effect.scoped, Effect.provide(platform)),
  )

  it.live('starting and exiting beside a run that has just started leaves it its claim', () =>
    Effect.gen(function* () {
      const { db, file } = yield* scratch
      const gate = yield* gateAtB
      const live = yield* process({ db, lifetime: server, plugins: [gate.plugin] })
      const driving = yield* Effect.forkChild(
        live.kernel.invoke(runsStart, { kind: 'fixture.lines', input: { path: file, lines: ['A', 'B'] }, runId: 'run-1' }),
      )
      yield* gate.reached
      yield* Effect.scoped(
        Effect.gen(function* () {
          const command = yield* process({ db, lifetime: shortCommand, plugins: [gate.plugin] })
          const refused = yield* Effect.flip(command.kernel.invoke(runsResume, { runId: 'run-1' }))
          assert.strictEqual(refused._tag, 'RunStateConflict')
          assert.include('hint' in refused ? refused.hint : '', 'notre runs resume run-1')
        }),
      )
      assert.deepInclude(yield* claimsOf(live.sql), { epoch: 1, redrives: 0 })
      yield* gate.open
      assert.strictEqual((yield* Fiber.join(driving)).state, 'completed')
      assert.deepInclude(yield* claimsOf(live.sql), { epoch: 1, redrives: 0 })
    }).pipe(Effect.scoped, Effect.provide(platform)),
  )

  it.live('answers and cancels parked runs through the server', () =>
    Effect.gen(function* () {
      const { db, file } = yield* scratch
      const live = yield* process({ db, lifetime: server })
      yield* live.kernel.invoke(runsStart, { kind: 'fixture.lines', input: { path: file, lines: ['deploy', 'deploy again'] }, runId: 'run-1' })
      const command = yield* process({ db, lifetime: shortCommand })
      const before = yield* claimsOf(live.sql)
      yield* command.kernel.invoke(runsApprove, { runId: 'run-1' })
      // The second approval: the server took the first answer and drove on to the next wait.
      const parked = yield* command.kernel.invoke(runsGet, { runId: 'run-1' })
      assert.strictEqual(parked.state, 'waitingApproval')
      assert.deepStrictEqual((yield* fileLines(file)).length, 1)
      assert.strictEqual((yield* command.kernel.invoke(runsCancel, { runId: 'run-1' })).run.state, 'cancelled')
      assert.notDeepEqual(yield* claimsOf(live.sql), before)
    }).pipe(Effect.scoped, Effect.provide(platform)),
  )

  it.live('loses no run when the server dies before it takes it: the next server drives it as its first drive', () =>
    Effect.gen(function* () {
      const { db, file } = yield* scratch
      yield* Effect.scoped(
        Effect.gen(function* () {
          // A server that said it takes runs and was killed since: its row stays and nobody reads the notice.
          const killed = yield* process({ db, lifetime: server })
          const sql = yield* killed.sql
          yield* sql`INSERT INTO run_takers (taker, pid, seen_at) VALUES ('killed', ${(yield* Host).pid}, ${yield* Clock.currentTimeMillis})`
        }),
      )
      yield* Effect.scoped(
        Effect.gen(function* () {
          const command = yield* process({ db, lifetime: shortCommand })
          const start = { kind: 'fixture.lines', input: { path: file, lines: ['A'] }, runId: 'run-1' }
          yield* command.kernel.invoke(runsStart, { ...start, deferDrive: true })
          yield* Fiber.interrupt(yield* Effect.forkChild(command.kernel.invoke(runsStart, start)))
          assert.deepInclude(yield* claimsOf(command.sql), { epoch: 0, redrives: 0 })
        }),
      )
      const restarted = yield* process({ db, lifetime: server })
      yield* restarted.kernel.invoke(runsRecover, {})
      yield* reaches(restarted.kernel, 'completed')
      assert.deepInclude(yield* claimsOf(restarted.sql), { epoch: 1, redrives: 0 })
      assert.strictEqual((yield* fileLines(file)).length, 1)
    }).pipe(Effect.scoped, Effect.provide(platform)),
  )

  it.live('drives its run itself once no server is left', () =>
    Effect.gen(function* () {
      const { db, file } = yield* scratch
      yield* Effect.scoped(process({ db, lifetime: server }))
      const command = yield* process({ db, lifetime: shortCommand })
      const run = yield* command.kernel.invoke(runsStart, { kind: 'fixture.lines', input: { path: file, lines: ['A'] }, runId: 'run-1' })
      assert.strictEqual(run.state, 'completed')
      assert.deepInclude(yield* claimsOf(command.sql), { epoch: 1, redrives: 0 })
    }).pipe(Effect.scoped, Effect.provide(platform)),
  )
})

import * as NodeServices from '@effect/platform-node/NodeServices'
import { SqliteClient } from '@effect/sql-sqlite-node'
import { Host } from '@notrecode/host'
import { assert, describe, it } from '@effect/vitest'
import { Deferred, Effect, Exit, FileSystem, Layer, Path, Schedule, Schema, Scope } from 'effect'
import { SqlClient } from 'effect/sql'
import { TestClock } from 'effect/testing'
import { TracingSettings } from '../src/settings.ts'
import { makeStopSampler, namesIn, type SamplerCommand, samplerFor, type StopSamplerOptions } from '../src/stop-sampler.ts'
import type { StopSeen } from '../src/stops-contracts.ts'
import { makeStops } from '../src/stops.ts'

/** What `/usr/bin/sample <pid> 0` printed of a server in a slow statement, m1, 2026-12-25; the last thread is made up. */
const printed = `Analysis of sampling node (pid 63257) every 10 milliseconds
Call graph:
    1 Thread_156306122   DispatchQueue_1: com.apple.main-thread  (serial)
    + 1 start  (in dyld) + 6992  [0x183b37e00]
    +   1 node::Start(int, char**)  (in node) + 796  [0x10105a68c]
    +     1 v8::internal::(anonymous namespace)::Invoke(v8::internal::Isolate*, v8::internal::(anonymous namespace)::InvokeParams const&)  (in node) + 1580  [0x101527960]
    +       1 Builtins_JSEntry  (in node) + 176  [0x102126570]
    +         1 node::sqlite::StatementSync::Get(v8::FunctionCallbackInfo<v8::Value> const&)  (in node) + 352  [0x10126ac48]
    +           1 sqlite3_step  (in libsqlite3.3.54.1.dylib) + 504  [0x105679168]
    +             1 fsync  (in libsystem_kernel.dylib) + 8  [0x183eb1234]
    1 Thread_156306123: DelayedTaskSchedulerWorker
    + 1 thread_start  (in libsystem_pthread.dylib) + 8  [0x183ef0c1c]
    +   1 kevent  (in libsystem_kernel.dylib) + 8  [0x183eb7fc4]
    1 Thread_156306124: secret-name
    + 1 thread_start  (in libsystem_pthread.dylib) + 8  [0x183ef0c1c]
    +   1 walCheckpoint(Wal*)  (in libsqlite3.3.54.1.dylib) + 8  [0x183ef0c1c]
    +     1 pwrite  (in libsystem_kernel.dylib) + 8  [0x183eb7fc4]

Total number in stack (recursive counted multiple, when >=5):

Binary Images:
       0x100f00000 -        0x105000000 +node (0) <AAAA> /Users/someone/private/bin/node
`
const names = {
  inside: [
    'fsync (libsystem_kernel.dylib)',
    'sqlite3_step (libsqlite3.3.54.1.dylib)',
    'node::sqlite::StatementSync::Get (node)',
    'v8::internal::anonymous::Invoke (node)',
    'node::Start (node)',
    'start (dyld)',
  ],
  others: ['pwrite < walCheckpoint < thread_start'],
}

const shell = (script: string): SamplerCommand => ({ command: '/bin/sh', args: ['-c', script] })
/** Stands in for the system's program: `sh` gets the process id first, so the script is run through a file. */
const fakeSampler = (body: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const folder = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-stop-sampler-' })
    const command = path.join(folder, 'sampler')
    yield* fs.writeFileString(path.join(folder, 'printed'), printed)
    yield* fs.writeFileString(command, `#!/bin/sh\ncd "$(dirname "$0")"\n${body}\n`)
    yield* fs.chmod(command, 0o755)

    return { folder, sampler: { ...shell(''), command, args: [] } }
  })

const print = 'cat printed; echo "Sampling completed, processing symbols..." >&2'

const start = (options: Partial<StopSamplerOptions>) =>
  makeStopSampler({ pid: 1, sampler: null, tickMillis: 1, silenceMillis: 20, agesMillis: [], perHour: 5, everyMillis: 5, ...options })

const until = <A, E, R>(read: Effect.Effect<A, E, R>, holds: (value: A) => boolean) =>
  read.pipe(Effect.filterOrFail(holds), Effect.retry({ schedule: Schedule.spaced('5 millis') }), TestClock.withLive)

/** One stop: the server does not look for a while, then does, and hears what the thread saw. The thread runs in real time. */
const stopOnce = (sampler: Effect.Success<ReturnType<typeof makeStopSampler>>) =>
  Effect.gen(function* () {
    const seen = yield* Deferred.make<StopSeen>()
    sampler.look()
    const from = process.hrtime.bigint()
    yield* until(
      Effect.sync(() => process.hrtime.bigint() - from),
      passed => passed >= 40_000_000n,
    )
    sampler.look(what => Deferred.doneUnsafe(seen, Exit.succeed(what)))

    return yield* Deferred.await(seen)
  })

/** Again until the thread had the time to act: on a busy machine it may wake too late for one stop. */
const stopUntil = (sampler: Effect.Success<ReturnType<typeof makeStopSampler>>, holds: (seen: StopSeen) => boolean) =>
  stopOnce(sampler).pipe(Effect.repeat({ until: holds }))

const alive = (pid: number) =>
  Effect.sync(() => {
    try {
      return process.kill(pid, 0)
    } catch {
      return false
    }
  })

const acted = (seen: StopSeen) => seen.sample !== null || seen.limited

describe('the second thread that looks at a stop', () => {
  it('is off unless it is turned on, and takes pictures only on macOS', () => {
    assert.isUndefined(Schema.decodeUnknownSync(TracingSettings)({ stops: {} }).stops?.nameBlockedCall)
    assert.isNull(samplerFor('linux'))
    // Standard output: no file is ever written.
    assert.deepStrictEqual(samplerFor('darwin'), { command: '/usr/bin/sample', args: ['0', '10', '-file', '/dev/stdout'] })
  })

  it('keeps names of functions only: no address, path, argument or name of a thread', () => {
    assert.deepStrictEqual(namesIn(printed), names)
    assert.isNull(namesIn('sample cannot examine process 1'))
  })

  it.effect('names the call, and when the picture was taken', () =>
    Effect.gen(function* () {
      const { folder, sampler } = yield* fakeSampler(`echo "$1" > asked; ${print}`)
      const fs = yield* FileSystem.FileSystem
      const seen = yield* stopUntil(yield* start({ pid: 4_321, sampler }), acted)
      assert.deepStrictEqual({ inside: seen.sample?.inside, others: seen.sample?.others }, names)
      assert.isAtLeast(seen.sample?.afterMs ?? 0, 19)
      assert.strictEqual((yield* fs.readFileString(`${folder}/asked`)).trim(), '4321')
      assert.sameMembers(yield* fs.readDirectory(folder), ['asked', 'printed', 'sampler'])
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it.effect('takes five pictures an hour at most, those before a restart included', () =>
    Effect.gen(function* () {
      const { folder, sampler } = yield* fakeSampler(`echo taken >> pictures; ${print}`)
      const fs = yield* FileSystem.FileSystem
      const minute = 60_000
      const watching = yield* start({ sampler, agesMillis: [61 * minute, 50 * minute, 20 * minute, minute] })
      // The test looks less often than a server, so a picture can also be taken between two of its stops: the program counts.
      yield* stopUntil(watching, seen => seen.limited)
      const refused = yield* stopUntil(watching, seen => seen.limited)
      assert.isNull(refused.sample)
      assert.strictEqual(yield* fs.readFileString(`${folder}/pictures`), 'taken\ntaken\n')
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it.effect('says how long it was not running itself, so that a stop of the whole machine is not blamed on the server', () =>
    Effect.gen(function* () {
      // No timer wakes a hundred times in a millisecond, so this thread is late all the time, as in a machine that stands still.
      const seen = yield* stopUntil(yield* start({ silenceMillis: 60_000, everyMillis: 0.01 }), what => what.lateMs >= 30)
      assert.include(seen, { limited: false, sample: null })
    }).pipe(Effect.scoped),
  )

  it.effect('ends with its owner, with the picture it was taking', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const { folder, sampler } = yield* fakeSampler('echo $$ > running.part; mv running.part running; exec sleep 600')
      const scope = yield* Scope.make()
      const watching = yield* start({ sampler }).pipe(Scope.provide(scope))
      watching.look()
      yield* until(fs.exists(`${folder}/running`), exists => exists)
      const pid = Number((yield* fs.readFileString(`${folder}/running`)).trim())
      assert.isTrue(yield* alive(pid))
      yield* Scope.close(scope, Exit.void)
      assert.isFalse(yield* alive(pid))
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )
})

describe('what the second thread saw, in the record of stops', () => {
  const services = () => Layer.mergeAll(SqliteClient.layer({ filename: ':memory:' }), NodeServices.layer)
  const sample = (afterMs: number) => ({ lateMs: 0, limited: false, sample: { afterMs, tookMs: 40, inside: ['fsync (libsystem_kernel.dylib)'], others: [] } })

  it.effect('says whether the picture shows the stop or was taken after its end', () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient
      const stops = yield* makeStops()
      for (const afterMs of [300, 480, 700])
        yield* sql`INSERT INTO server_stops (at_ms, ms, work, seen) VALUES (1000, 500, '[]', ${JSON.stringify(sample(afterMs))})`
      yield* sql`INSERT INTO server_stops (at_ms, ms, work) VALUES (1000, 500, '[]')`
      const answer = yield* stops.read({ since: 0, sort: 'newest' })
      assert.deepStrictEqual(
        answer.stops.map(stop => stop.seen?.taken ?? null),
        [null, 'after', 'unclear', 'during'],
      )
    }).pipe(Effect.scoped, Effect.provide(services())),
  )

  /** A recorder at work, and a way to hold the server's one thread for real, as a stop does. */
  const atWork = (sampler: SamplerCommand, server = true) =>
    Effect.gen(function* () {
      const host = yield* Host
      const replaced = yield* Deferred.make<void>()
      let time = 0
      let looks = 0
      const machine = { ...host, processUse: Effect.sync(() => void (looks += 1)) }
      const stops = yield* makeStops({ now: () => time, nameBlockedCall: true, sampler, server }).pipe(Effect.provideService(Host, machine))
      yield* stops.watch({ retired: Deferred.await(replaced) })
      const hold = Effect.gen(function* () {
        const wanted = looks + 2
        yield* until(
          Effect.sync(() => looks),
          done => done >= wanted,
        )
        const from = process.hrtime.bigint()
        while (process.hrtime.bigint() - from < 700_000_000n);
        time += 900
      })

      return { hold, stops, replace: Deferred.succeed(replaced, undefined) }
    })

  it.effect('writes it with its stop, and keeps fifty pictures', () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient
      const { sampler } = yield* fakeSampler(print)
      const { hold, stops } = yield* atWork(sampler)
      for (let index = 0; index < 60; index += 1)
        yield* sql`INSERT INTO server_stops (at_ms, ms, work, seen) VALUES (1000, 500, '[]', ${JSON.stringify(sample(300))})`
      const newest = Effect.map(stops.read({ since: 0, sort: 'newest' }), answer => answer.stops[0])
      // Held again where a busy machine gave the thread no time in one stop.
      const seen = yield* hold.pipe(
        Effect.andThen(until(newest, stop => stop?.at !== 1_000 && stop?.seen !== null)),
        Effect.repeat({ until: stop => stop?.seen?.sample !== null }),
      )
      assert.deepStrictEqual(seen?.seen?.sample?.inside, names.inside)
      const kept = yield* sql`SELECT COUNT(*) AS count FROM server_stops WHERE json_extract(seen, '$.sample') IS NOT NULL`
      assert.deepStrictEqual(kept, [{ count: 50 }])
    }).pipe(Effect.scoped, Effect.provide(services())),
  )

  it.effect('watches the server alone: a command on the same database starts no second thread', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const ofServer = yield* fakeSampler(`touch asked; ${print}`)
      const ofCommand = yield* fakeSampler(`touch asked; ${print}`)
      const command = yield* atWork(ofCommand.sampler, false)
      const server = yield* atWork(ofServer.sampler)
      const newest = Effect.map(server.stops.read({ since: 0, sort: 'newest' }), answer => answer.stops[0])
      // Both programs are held together here: what lets the server's thread take a picture would let the command's.
      yield* command.hold
      yield* server.hold.pipe(
        Effect.andThen(until(newest, stop => (stop?.seen ?? null) !== null)),
        Effect.repeat({ until: stop => (stop?.seen?.sample ?? null) !== null }),
      )
      yield* server.hold
      assert.isTrue(yield* fs.exists(`${ofServer.folder}/asked`))
      assert.isFalse(yield* fs.exists(`${ofCommand.folder}/asked`))
    }).pipe(Effect.scoped, Effect.provide(services())),
  )

  it.effect('watches no longer once a newer recorder took over: the silence of the old one is no stop', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const { folder, sampler } = yield* fakeSampler('echo $$ > running.part; mv running.part running; exec sleep 600')
      const { hold, replace, stops } = yield* atWork(sampler)
      const running = until(fs.exists(`${folder}/running`), exists => exists)
      // Told of a stop without a picture: a busy machine gave the thread no time in it, so the server is held again.
      const missed = Effect.as(
        until(stops.read({ since: 0, sort: 'newest' }), answer => (answer.stops[0]?.seen ?? null) !== null),
        false,
      )
      yield* hold.pipe(Effect.andThen(Effect.raceFirst(running, missed)), Effect.repeat({ until: taken => taken }))
      const pid = Number((yield* fs.readFileString(`${folder}/running`)).trim())
      yield* replace
      // Only the end of the second thread ends its picture, which would go on for ten minutes.
      yield* until(alive(pid), still => !still)
    }).pipe(Effect.scoped, Effect.provide(services())),
  )
})

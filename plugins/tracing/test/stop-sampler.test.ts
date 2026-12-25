import * as NodeServices from '@effect/platform-node/NodeServices'
import { Host } from '@notrecode/host'
import { assert, describe, it } from '@effect/vitest'
import { Deferred, Effect, Exit, FileSystem, Layer, Path, Schedule, Schema, Scope } from 'effect'
import { SqlitePlatform } from '@notrecode/storage/platform-sqlite'
import { StatementCounts } from '@notrecode/storage/statement-counts'
import { SqlClient } from 'effect/sql'
import { TestClock } from 'effect/testing'
import { TracingSettings } from '../src/settings.ts'
import { makeStopSampler, namesIn, type SamplerCommand, samplerFor, samplerProgram, type StopSamplerOptions } from '../src/stop-sampler.ts'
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

const shell = (script: string): SamplerCommand => ({ command: '/bin/sh', args: ['-c', script], millisPerWait: 0 })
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
  makeStopSampler({
    pid: 1,
    sampler: null,
    tickMillis: 1,
    silenceMillis: 20,
    agesMillis: [],
    perHour: 5,
    left: 10,
    endsInMillis: 600_000,
    everyMillis: 5,
    ...options,
  })

/** Holds this thread as a blocked call does: it neither computes nor wakes. */
const block = (millis: number) => Effect.sync(() => void Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, millis))

const until = <A, E, R>(read: Effect.Effect<A, E, R>, holds: (value: A) => boolean) =>
  read.pipe(Effect.filterOrFail(holds), Effect.retry({ schedule: Schedule.spaced('5 millis') }), TestClock.withLive)

/** One stop: the server does not look for a while, then does, and hears what the thread saw. The thread runs in real time. */
const stopOnce = (sampler: Effect.Success<ReturnType<typeof makeStopSampler>>) =>
  Effect.gen(function* () {
    const seen = yield* Deferred.make<StopSeen>()
    sampler.look()
    yield* block(40)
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

const acted = (seen: StopSeen) => seen.sample !== null

/** What the server sends its second thread at the end of a stop. */
interface StopOver {
  readonly key: number
  readonly from: number
  readonly to: number
}
/** What that thread sends back, as far as these tests read it. */
interface Told {
  readonly key?: number
  readonly lateMs?: number
  readonly skipped?: string | null
  readonly picture?: { readonly afterMs: number; readonly tookMs: number; readonly lateMs: number; readonly text: string } | null
  readonly asked?: boolean
  readonly ended?: string
}

/** The thread's program on a clock of the test's: every turn happens when the test says so, and the picture ends when it says so. */
const onClock = (options: { readonly ages?: ReadonlyArray<number>; readonly left?: number; readonly endsIn?: number } = {}) => {
  let time = 1_000_000
  let turn = () => {}
  let closed = false
  let key = 0
  const used = { userCPUTime: 0, systemCPUTime: 0, voluntaryContextSwitches: 0 }
  const looked = new BigInt64Array(new SharedArrayBuffer(8))
  const said: Array<Told> = []
  const heard = new Map<string, (message: StopOver) => void>()
  const running = new Map<string, (what?: string) => void>()
  const tell = (event: string, what?: string) => running.get(event)?.(what)
  let pictures = 0
  const modules = {
    'node:child_process': {
      spawn: () => {
        pictures += 1
        const on = (prefix: string) => (event: string, run: (what?: string) => void) => void running.set(prefix + event, run)
        return { stdout: { setEncoding: () => {}, on: on('out ') }, stderr: { on: on('err ') }, on: on(''), kill: () => {} }
      },
    },
    'node:worker_threads': {
      parentPort: {
        postMessage: (message: Told) => void said.push(message),
        on: (event: string, run: (message: StopOver) => void) => void heard.set(event, run),
        close: () => void (closed = true),
      },
      workerData: {
        every: 50,
        silence: 400,
        tick: 100,
        pid: 1,
        sampler: { command: 'sampler', args: [] },
        perHour: 5,
        left: options.left ?? 10,
        endsIn: options.endsIn ?? 86_400_000,
        ages: options.ages ?? [],
        millisPerWait: 20,
        lateLimit: 100,
        looked: looked.buffer,
      },
    },
  }
  // oxlint-disable-next-line no-new-func -- the program is text in the product too: only so does the test run the very same one
  new Function('require', 'process', 'setInterval', 'clearInterval', samplerProgram)(
    (name: keyof typeof modules) => modules[name],
    { hrtime: { bigint: () => BigInt(time) * 1_000_000n }, resourceUsage: () => ({ ...used }), exit: () => {} },
    (run: () => void) => void (turn = run),
    () => {},
  )
  const jump = (millis: number) => void (time += millis)
  const pass = (millis: number) => {
    jump(millis)
    if (!closed) turn()
  }
  /** On time for this long. */
  const onTime = (millis: number) => {
    for (let passed = 0; passed < millis; passed += 50) pass(50)
  }
  let from = 0
  const look = () => {
    from = time
    Atomics.store(looked, 0, BigInt(time) * 1_000_000n)
  }

  return {
    jump,
    pass,
    onTime,
    look,
    used,
    finish: () => {
      tell('err data', 'Sampling completed, processing symbols...')
      tell('out data', printed)
      tell('close')
    },
    /** The server looks again: the stop is over, and what the thread saw is told on its next turn. */
    over: () => {
      const stop = { key: (key += 1), from, to: time }
      look()
      heard.get('message')?.(stop)
      pass(50)
      return said.find(message => message.key === stop.key)
    },
    pictures: () => pictures,
    ended: () => said.flatMap(({ ended }) => (ended === undefined ? [] : [ended])),
    closed: () => closed,
  }
}

describe('when the second thread takes a picture', () => {
  it('takes one of a stop that neither computes nor waits, while it was on time itself', () => {
    const thread = onClock()
    thread.look()
    thread.onTime(400)
    assert.strictEqual(thread.pictures(), 1)
    thread.pass(50)
    thread.finish()
    assert.deepInclude(thread.over(), { lateMs: 0, skipped: null, picture: { afterMs: 300, tookMs: 50, lateMs: 0, text: printed } })
    assert.deepStrictEqual(thread.ended(), [])
  })

  it('takes none after it was late itself since the stop began, also when it is on time again', () => {
    const thread = onClock()
    thread.look()
    thread.onTime(100)
    thread.pass(200)
    thread.onTime(400)
    assert.strictEqual(thread.pictures(), 0)
    assert.deepInclude(thread.over(), { lateMs: 150, skipped: 'late', picture: null })
    // The next stop is judged anew.
    thread.onTime(400)
    assert.strictEqual(thread.pictures(), 1)
  })

  it('takes none of a stop that computes or reads the disk: its cause is known', () => {
    for (const [name, amount] of [
      ['userCPUTime', 200_000],
      ['voluntaryContextSwitches', 30],
    ] as const) {
      const thread = onClock()
      thread.look()
      thread.onTime(100)
      thread.used[name] += amount
      thread.onTime(400)
      assert.strictEqual(thread.pictures(), 0, name)
      assert.deepInclude(thread.over(), { skipped: 'known' })
    }
  })

  it('ends for good when it was late for more than 100 ms after it asked, and says how late before and after', () => {
    const thread = onClock()
    thread.look()
    thread.onTime(400)
    thread.pass(150)
    assert.deepStrictEqual(thread.ended(), [])
    thread.pass(101)
    assert.deepStrictEqual(thread.ended(), ['late'])
    thread.finish()
    assert.deepInclude(thread.over(), { lateMs: 151, picture: { afterMs: 300, tookMs: 251, lateMs: 151, text: printed } })
    assert.isTrue(thread.closed())
    thread.onTime(1_000)
    assert.strictEqual(thread.pictures(), 1)
  })

  it('also ends when the whole process was held until the picture was finished', () => {
    const thread = onClock()
    thread.look()
    thread.onTime(400)
    // The thread wakes to the end of the picture first, and to its own turn after.
    thread.pass(0)
    thread.finish()
    thread.pass(400)
    assert.deepStrictEqual(thread.ended(), [])
    const held = onClock()
    held.look()
    held.onTime(400)
    held.jump(400)
    held.finish()
    held.pass(1)
    assert.deepStrictEqual(held.ended(), ['late'])
  })

  it('takes five an hour, those before a restart included', () => {
    const minute = 60_000
    const thread = onClock({ ages: [61 * minute, 50 * minute, 20 * minute, minute] })
    for (const skipped of [null, null, 'limit']) {
      thread.look()
      thread.onTime(400)
      if (skipped === null) thread.finish()
      assert.deepInclude(thread.over(), { skipped })
    }
    assert.strictEqual(thread.pictures(), 2)
  })

  it('ends after the last picture is told, and when its time is over', () => {
    const last = onClock({ left: 1 })
    last.look()
    last.onTime(400)
    last.finish()
    last.pass(50)
    assert.deepStrictEqual(last.ended(), ['pictures'])
    assert.isFalse(last.closed())
    assert.deepInclude(last.over(), { picture: { afterMs: 300, tookMs: 0, lateMs: 0, text: printed } })
    assert.isTrue(last.closed())

    const old = onClock({ endsIn: 300 })
    old.look()
    old.onTime(400)
    assert.deepStrictEqual(old.ended(), ['time'])
    assert.isTrue(old.closed())
    assert.strictEqual(old.pictures(), 0)
  })
})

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

  it.effect('ends with its owner, with the picture it was taking', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const { folder, sampler } = yield* fakeSampler('echo $$ > running.part; mv running.part running; exec sleep 600')
      const scope = yield* Scope.make()
      const watching = yield* start({ sampler }).pipe(Scope.provide(scope))
      // Again where a busy machine gave the thread no time in one stop.
      yield* Effect.sync(() => watching.look()).pipe(
        Effect.andThen(block(40)),
        Effect.andThen(fs.exists(`${folder}/running`)),
        Effect.repeat({ until: exists => exists }),
      )
      const pid = Number((yield* fs.readFileString(`${folder}/running`)).trim())
      assert.isTrue(yield* alive(pid))
      yield* Scope.close(scope, Exit.void)
      assert.isFalse(yield* alive(pid))
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )
})

describe('what the second thread saw, in the record of stops', () => {
  const services = () => Layer.mergeAll(SqlitePlatform.node({ filename: ':memory:' }), NodeServices.layer)
  const sample = (afterMs: number) => ({
    lateMs: 0,
    skipped: null,
    sample: { afterMs, tookMs: 40, lateMs: 0, inside: ['fsync (libsystem_kernel.dylib)'], others: [] },
  })

  it.effect('says whether the picture shows the stop or was finished after its end', () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient
      const stops = yield* makeStops()
      for (const afterMs of [300, 480, 700])
        yield* sql`INSERT INTO server_stops (at_ms, ms, work, seen) VALUES (1000, 500, '[]', ${JSON.stringify(sample(afterMs))})`
      yield* sql`INSERT INTO server_stops (at_ms, ms, work) VALUES (1000, 500, '[]')`
      const answer = yield* stops.read({ since: 0, sort: 'newest' })
      assert.deepStrictEqual(
        answer.stops.map(stop => stop.seen?.taken ?? null),
        [null, 'too-late', 'too-late', 'during'],
      )
    }).pipe(Effect.scoped, Effect.provide(services())),
  )

  /** A recorder at work, and a way to hold the server's one thread for real, as a stop does. */
  const atWork = (sampler: SamplerCommand, server = true, nameBlockedCall = true) =>
    Effect.gen(function* () {
      const host = yield* Host
      const replaced = yield* Deferred.make<void>()
      let time = 0
      let looks = 0
      const machine = { ...host, processUse: Effect.sync(() => void (looks += 1)) }
      const stops = yield* makeStops({ now: () => time, nameBlockedCall, sampler, server }).pipe(Effect.provideService(Host, machine))
      yield* stops.watch({ retired: Deferred.await(replaced) })
      const hold = Effect.gen(function* () {
        const wanted = looks + 2
        yield* until(
          Effect.sync(() => looks),
          done => done >= wanted,
        )
        yield* block(700)
        time += 900
      })

      return { hold, stops, replace: Deferred.succeed(replaced, undefined) }
    })

  const watchRow = SqlClient.SqlClient.use(
    sql => sql<{ readonly pictures: number; readonly ended: string | null }>`SELECT json_array_length(pictures) AS pictures, ended FROM server_stops_watch`,
  )
  const newestOf = (stops: Effect.Success<ReturnType<typeof makeStops>>) =>
    Effect.map(stops.read({ since: 0, sort: 'newest' }), answer => answer.stops[0]?.seen ?? null)

  it.effect('writes it with its stop, counts it, and reads no stop for that, neither at the start nor after a picture', () =>
    Effect.gen(function* () {
      const { sampler } = yield* fakeSampler(print)
      const sql = yield* SqlClient.SqlClient
      const statements: Array<string> = []
      yield* StatementCounts.start(sql)
      yield* StatementCounts.listen(sql, (statement: string) => void statements.push(statement))
      const { hold, stops } = yield* atWork(sampler)
      // Held again where a busy machine gave the thread no time in one stop.
      const seen = yield* hold.pipe(Effect.andThen(until(newestOf(stops), what => what !== null)), Effect.repeat({ until: what => what?.sample !== null }))
      assert.deepStrictEqual(seen?.sample?.inside, names.inside)
      const [row] = yield* until(watchRow, ([kept]) => (kept?.pictures ?? 0) > 0)
      assert.isNull(row?.ended)
      const plans = yield* Effect.forEach(
        [...new Set(statements)].filter(statement => /server_stops\b/u.test(statement) && !/^\s*(?:CREATE|ALTER|INSERT)|at_ms >= /u.test(statement)),
        statement => Effect.map(sql.unsafe<{ readonly detail: string }>(`EXPLAIN QUERY PLAN ${statement}`), rows => rows.map(({ detail }) => detail)),
      )
      assert.isNotEmpty(plans)
      assert.deepStrictEqual(
        plans.flat().filter(detail => detail.startsWith('SCAN server_stops')),
        [],
      )
    }).pipe(Effect.scoped, Effect.provide(services())),
  )

  it.effect('does not begin again at a restart once it ended, only after it was turned off', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const sql = yield* SqlClient.SqlClient
      const { folder, sampler } = yield* fakeSampler(`touch asked; ${print}`)
      const session = (on: boolean) =>
        Effect.scoped(
          Effect.gen(function* () {
            const { hold, stops } = yield* atWork(sampler, true, on)
            yield* hold
            yield* until(
              Effect.map(stops.read({ since: 0 }), answer => answer.count),
              count => count > 0,
            )
          }),
        )
      yield* session(true)
      const ways = [sql`UPDATE server_stops_watch SET ended = 'late'`, sql`UPDATE server_stops_watch SET ended = NULL, since_ms = since_ms - 86400000`]
      for (const way of [...ways, sql`UPDATE server_stops_watch SET since_ms = since_ms + 86400000, pictures = '[1,2,3,4,5,6,7,8,9,10]'`]) {
        yield* way
        yield* fs.remove(`${folder}/asked`, { force: true })
        yield* session(true)
        assert.isFalse(yield* fs.exists(`${folder}/asked`))
      }
      yield* session(false)
      assert.deepStrictEqual(yield* watchRow, [])
      yield* session(true)
      const [again] = yield* watchRow
      assert.isBelow(again?.pictures ?? 10, 10)
      assert.isNull(again?.ended)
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

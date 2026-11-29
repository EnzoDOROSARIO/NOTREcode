import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path, Schema } from 'effect'
import { unstable_startWorker } from 'wrangler'
import { bundleWorker } from '../src/build-worker.ts'

/** A wake as the fixture's HTTP surface reports it: the request, its id, and the instant an alarm claimed it. */
const Wake = Schema.Struct({
  id: Schema.String,
  at: Schema.Number,
  thread: Schema.String,
  payload: Schema.optionalKey(Schema.Json),
  firedAt: Schema.NullOr(Schema.Number),
})
type Wake = typeof Wake.Type
const Listed = Schema.Struct({ wakes: Schema.Array(Wake), alarmAt: Schema.NullOr(Schema.Number) })
const Scheduled = Schema.Struct({ wake: Wake })
const Fired = Schema.Struct({ fired: Schema.Array(Wake) })
const Cancelled = Schema.Struct({ cancelled: Schema.Boolean })

const decodeListed = Schema.decodeUnknownEffect(Listed)
const decodeScheduled = Schema.decodeUnknownEffect(Scheduled)
const decodeFired = Schema.decodeUnknownEffect(Fired)
const decodeCancelled = Schema.decodeUnknownEffect(Cancelled)

const ids = (wakes: ReadonlyArray<Wake>) => wakes.map(wake => wake.id)

type DevWorker = Awaited<ReturnType<typeof unstable_startWorker>>

/** Starts the prebuilt bundle in local workerd (Miniflare) with Durable Object SQLite persisted to `persist`. */
const withWorkerd = <A, E>(options: { readonly config: string; readonly persist: string }, use: (worker: DevWorker) => Effect.Effect<A, E>) =>
  Effect.acquireUseRelease(
    Effect.promise(async () => {
      const worker = await unstable_startWorker({
        config: options.config,
        dev: { server: { port: 0 }, inspector: false, persist: options.persist, logLevel: 'warn', watch: false, enableContainers: false, generateTypes: false },
      })
      await worker.ready
      return worker
    }),
    use,
    worker => Effect.promise(() => worker.dispose()),
  )

const request = (worker: DevWorker, method: string, path: string, body?: Schema.Json) =>
  Effect.promise(async () => {
    const headers = new Headers({ 'content-type': 'application/json' })
    const init = body === undefined ? { method, headers } : { method, headers, body: JSON.stringify(body) }
    const response = await worker.fetch(`http://maocode.local${path}`, init)
    return { status: response.status, json: await response.json() }
  })

const ready = (worker: DevWorker) => request(worker, 'GET', '/alarms/ready')
const listed = (worker: DevWorker) =>
  Effect.flatMap(
    Effect.map(request(worker, 'GET', '/alarms'), result => result.json),
    decodeListed,
  )
const fired = (worker: DevWorker) =>
  Effect.flatMap(
    Effect.map(request(worker, 'GET', '/alarms/fired'), result => result.json),
    decodeFired,
  )
const schedule = (worker: DevWorker, wake: { readonly at: number; readonly thread: string; readonly payload?: Schema.Json }) =>
  Effect.flatMap(
    Effect.map(request(worker, 'POST', '/alarms/schedule', wake), result => result.json),
    decodeScheduled,
  )
const cancel = (worker: DevWorker, id: string) =>
  Effect.flatMap(
    Effect.map(request(worker, 'DELETE', `/alarms/${id}`), result => result.json),
    decodeCancelled,
  )
const tick = (worker: DevWorker) =>
  Effect.flatMap(
    Effect.map(request(worker, 'POST', '/alarms/alarm'), result => result.json),
    decodeFired,
  )

/**
 * Reads the delivery log until `count` wakes have fired, up to `attempts` reads. The alarm belongs to workerd, so
 * nothing in this process is told when it fires; the bound turns a wake that never fires into a failed assertion rather
 * than a hang.
 */
const firedAtLeast = (worker: DevWorker, count: number, attempts = 200) =>
  Effect.gen(function* () {
    let log = yield* fired(worker)
    for (let attempt = 1; attempt < attempts && log.fired.length < count; attempt++) {
      // oxlint-disable-next-line maocode/no-wall-clock-in-tests -- workerd runs the alarm on its own clock; no signal reaches this process
      yield* Effect.sleep('25 millis')
      log = yield* fired(worker)
    }
    return log.fired
  })

describe('Cloudflare profile: a Durable Object alarm fires scheduled wakes', () => {
  it.layer(NodeServices.layer, { excludeTestServices: true })(it => {
    it.effect(
      'schedules a wake, survives a restart, fires it once, re-arms for the next and cancels one',
      () =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const path = yield* Path.Path
          const directory = yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-alarm-' })
          const entry = yield* path.fromFileUrl(new URL('./fixtures/alarm/worker.ts', import.meta.url))
          const file = path.join(directory, 'worker.js')
          yield* bundleWorker({ entry, file, minify: true })
          const config = path.join(directory, 'wrangler.json')
          yield* fs.writeFileString(
            config,
            JSON.stringify({
              name: 'maocode-alarm-test',
              main: 'worker.js',
              compatibility_date: '2026-11-01',
              no_bundle: true,
              durable_objects: { bindings: [{ name: 'THREADS', class_name: 'AlarmObject' }] },
              migrations: [{ tag: 'v1', new_sqlite_classes: ['AlarmObject'] }],
              vars: { MAOCODE_TOKEN: 'local-test-token' },
            }),
          )
          const persist = path.join(directory, 'state')
          // The instants are workerd's alarm clock, so the test states them in wall-clock time. The far ones are never
          // reached (they only prove what is pending and where the alarm points); the 1 s and 4 s pair is the scenario:
          // a wake due before the restart and the next one armed behind it.
          // oxlint-disable-next-line maocode/no-wall-clock-in-tests -- a wake is due at an instant on the host's clock
          const now = Date.now()
          const dueFirst = now + 1_000
          const dueSecond = now + 4_000
          const dueLater = now + 60_000
          const dueLast = now + 120_000

          const scheduled = yield* withWorkerd({ config, persist }, worker =>
            Effect.gen(function* () {
              assert.deepStrictEqual((yield* ready(worker)).json, { alarm: 'function' }, 'the object answers the Durable Object alarm')

              const later = yield* schedule(worker, { at: dueLater, thread: 'thread-later' })
              const last = yield* schedule(worker, { at: dueLast, thread: 'thread-last', payload: { kind: 'digest' } })
              const queued = yield* listed(worker)
              assert.deepStrictEqual(
                queued.wakes.map(wake => [wake.thread, wake.at, wake.firedAt]),
                [
                  ['thread-later', dueLater, null],
                  ['thread-last', dueLast, null],
                ],
                'wakes are stored in the object and listed oldest instant first',
              )
              assert.strictEqual(queued.alarmAt, dueLater, 'the alarm is armed for the earliest pending instant')

              assert.deepStrictEqual(yield* cancel(worker, last.wake.id), { cancelled: true })
              assert.deepStrictEqual(yield* cancel(worker, last.wake.id), { cancelled: false }, 'a cancelled wake names nothing the second time')
              assert.strictEqual((yield* listed(worker)).alarmAt, dueLater, 'cancelling one wake leaves the alarm on the next')
              yield* cancel(worker, later.wake.id)
              const cleared = yield* listed(worker)
              assert.deepStrictEqual(cleared.wakes, [], 'a cancelled wake is gone from the object')
              assert.strictEqual(cleared.alarmAt, null, 'with nothing pending the alarm is cleared')

              const first = yield* schedule(worker, { at: dueFirst, thread: 'thread-first', payload: { kind: 'reminder' } })
              const second = yield* schedule(worker, { at: dueSecond, thread: 'thread-second' })
              return { first: first.wake, second: second.wake, cancelled: [later.wake.id, last.wake.id] }
            }),
          )

          // The same persisted Durable Object SQLite in a new workerd: the wakes are still there, and so is the alarm.
          yield* withWorkerd({ config, persist }, worker =>
            Effect.gen(function* () {
              const once = yield* firedAtLeast(worker, 1)
              assert.deepStrictEqual(ids(once), [scheduled.first.id], 'the wake scheduled before the restart fires, exactly once')
              assert.isAtLeast(once[0]?.firedAt ?? 0, scheduled.first.at, 'it fires no earlier than its instant')
              assert.deepStrictEqual(once[0]?.payload, { kind: 'reminder' }, 'the payload is stored with the wake and handed to the consumer')

              const pending = yield* listed(worker)
              assert.deepStrictEqual(ids(pending.wakes), [scheduled.second.id], 'the fired wake is gone; the next one waits')
              assert.strictEqual(pending.wakes[0]?.payload, undefined, 'a wake scheduled without a payload has none')
              assert.strictEqual(pending.alarmAt, scheduled.second.at, 'the alarm re-arms for the next due wake')

              const twice = yield* firedAtLeast(worker, 2)
              assert.deepStrictEqual(ids(twice), [scheduled.first.id, scheduled.second.id], 'the second wake fires in its turn')
              assert.notInclude(ids(twice), scheduled.cancelled[0], 'a cancelled wake never fires')
              assert.notInclude(ids(twice), scheduled.cancelled[1], 'a cancelled wake never fires')

              // workerd may run the same alarm more than once; a wake claimed before delivery is not delivered again.
              const redelivered = (yield* tick(worker)).fired
              assert.deepStrictEqual(ids(redelivered), [scheduled.first.id, scheduled.second.id], 'an extra alarm tick delivers nothing twice')

              const empty = yield* listed(worker)
              assert.deepStrictEqual(empty.wakes, [], 'delivered wakes are settled, so the object holds none')
              assert.strictEqual(empty.alarmAt, null, 'with nothing pending the alarm is cleared')
            }),
          )
        }),
      // Justified: one bundle of the production object, two workerd boots (the restart is the persistence claim), and up
      // to 3 s of the host's alarm clock between the two due instants.
      30_000,
    )
  })
})

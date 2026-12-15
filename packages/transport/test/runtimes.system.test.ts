import * as NodeServices from '@effect/platform-node/NodeServices'
import * as NodeSocket from '@effect/platform-node/NodeSocket'
import { assert, describe, it } from '@effect/vitest'
import { Deferred, Effect, Fiber, FileSystem, Layer, Option, Path, Ref, Schedule, Schema, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { bundleWorker } from '../../../deploy/src/build-worker.ts'
import { connect } from '../src/client.ts'
import { echo, flood, hubCeiling, pending, pendingCeiling, shared, streamWindow, token } from './fixtures/runtimes/app.ts'

/**
 * plans/17 P3 and TX1: `makeTransportApp` answers on Bun and in workerd, and its flow control holds there too.
 *
 * One runtime per test, each booted as its own process: the fixture on Bun (`bun run`), and the same fixture bundled for
 * workerd and started by wrangler in local mode. The test dials the address the runtime reports, so nothing here runs in
 * this process but the client.
 */

const Echoed = Schema.Struct({ text: Schema.String, runtime: Schema.String })
const Pending = Schema.Struct({ pulled: Schema.Int, ended: Schema.Int })

interface Runtime {
  readonly name: 'bun' | 'workerd'
  /** `http://host:port`, as the runtime reported it once it listened. */
  readonly origin: string
}

/** A child process whose output is kept so a startup failure can be quoted, and whose end closes with the test's scope. */
const start = Effect.gen(function* () {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner

  return (command: ChildProcess.Command) =>
    Effect.gen(function* () {
      const child = yield* spawner.spawn(command)
      const output = yield* Ref.make<ReadonlyArray<string>>([])
      const drain = (stream: Stream.Stream<Uint8Array, unknown>) =>
        Stream.decodeText(stream).pipe(
          Stream.runForEach(chunk => Ref.update(output, kept => [...kept, chunk].slice(-80))),
          Effect.ignore,
        )
      // Both pipes are read, not ignored: a runtime whose log blocks mid-startup never becomes ready.
      yield* Effect.forkScoped(drain(child.stdout))
      yield* Effect.forkScoped(drain(child.stderr))

      return { child, text: () => Effect.map(Ref.get(output), kept => kept.join('')) }
    })
})

/**
 * The address the runtime reported: the signal that it is up. Its own output is polled, so the spacing only decides how
 * often the collected text is read, never when the assertions run.
 */
const reported = (runtime: { readonly text: () => Effect.Effect<string> }, pattern: RegExp, name: string) =>
  Effect.gen(function* () {
    const read = runtime.text().pipe(Effect.map(text => pattern.exec(text)?.[1]))
    const found = yield* read.pipe(
      Effect.repeat({ schedule: Schedule.spaced('50 millis'), until: (url): url is string => url !== undefined }),
      Effect.timeoutOption('30 seconds'),
    )
    const url = Option.getOrUndefined(found)
    if (url === undefined) return yield* Effect.flatMap(runtime.text(), text => Effect.fail(new Error(`${name} never reported an address:\n${text}`)))

    return url
  })

/** Bun runs the fixture script directly: it loads TypeScript, and `Bun.serve` owns the port. */
const bootBun = Effect.gen(function* () {
  const spawn = yield* start
  const path = yield* Path.Path
  const entry = path.join(yield* path.fromFileUrl(new URL('./fixtures/runtimes/bun.ts', import.meta.url)))
  const running = yield* spawn(ChildProcess.make('bun', ['run', entry], { stdin: 'ignore', extendEnv: true }))
  const origin = yield* reported(running, /\{"url":"(http[^"]+)"\}/u, 'Bun')

  const runtime: Runtime = { name: 'bun', origin }
  return runtime
})

/**
 * workerd runs the same fixture bundled for it. `wrangler dev` is the harness `deploy/test` uses, reached through its
 * CLI because `wrangler` is a dependency of `deploy`, not of this package: one more process, the same local runtime.
 */
const bootWorkerd = Effect.gen(function* () {
  const spawn = yield* start
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const directory = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-runtimes-' })
  const entry = path.join(yield* path.fromFileUrl(new URL('./fixtures/runtimes/worker.ts', import.meta.url)))
  const file = path.join(directory, 'worker.js')
  const bundle = yield* bundleWorker({ entry, file, minify: true })
  // The bundle the Worker runs imports nothing: the fixture uses workerd's own globals and Effect, nothing else.
  assert.deepStrictEqual(bundle.imports, [], 'the workerd bundle has no external imports')
  const config = path.join(directory, 'wrangler.json')
  yield* fs.writeFileString(config, JSON.stringify({ name: 'notrecode-runtimes', main: 'worker.js', compatibility_date: '2026-11-01', no_bundle: true }))
  // The CLI shim `deploy`'s own tests run the harness through; wrangler is that workspace's dependency, not this one's.
  const wrangler = path.join(yield* path.fromFileUrl(new URL('../../../deploy/node_modules/.bin/wrangler', import.meta.url)))
  const running = yield* spawn(
    // The shim is a program with its own interpreter line, so it is the command, not an argument to one.
    ChildProcess.make(wrangler, ['dev', '--config', config, '--port', '0', '--ip', '127.0.0.1', '--show-interactive-dev-session=false'], {
      cwd: directory,
      stdin: 'ignore',
      // wrangler stops its own workerd process on SIGTERM; a harder kill would orphan the runtime.
      killSignal: 'SIGTERM',
      extendEnv: true,
    }),
  )
  const origin = yield* reported(running, /Ready on (http:\/\/[0-9.:]+)/u, 'workerd')

  const runtime: Runtime = { name: 'workerd', origin }
  return runtime
})

/** The app's unary channel: `POST /invoke/<id>` with the fixture's token. */
const call = (origin: string, id: string, body: Schema.Json, authorization?: string) =>
  Effect.promise(async () => {
    const headers = new Headers({ 'content-type': 'application/json' })
    if (authorization !== undefined) headers.set('authorization', authorization)
    const response = await fetch(`${origin}/invoke/${id}`, { method: 'POST', headers, body: JSON.stringify(body) })
    const json: unknown = await response.json()
    return { status: response.status, json }
  })

const readPending = (origin: string, feed: 'flood' | 'shared') =>
  call(origin, pending.id, { feed }, `Bearer ${token}`).pipe(
    Effect.flatMap(answer => Schema.decodeUnknownEffect(Pending)(answer.json)),
    Effect.orDie,
  )

/**
 * Waits until two spaced reads of the server's own counter agree: the pump stopped pulling from the source. A signal,
 * never a fixed sleep — every read is a real request, and the assertion sees what the last one reported.
 */
const settled = (origin: string, feed: 'flood' | 'shared') =>
  Effect.gen(function* () {
    const previous = yield* Ref.make<number | undefined>(undefined)
    const read = Effect.gen(function* () {
      const current = yield* readPending(origin, feed)
      const last = yield* Ref.get(previous)
      yield* Ref.set(previous, current.pulled)

      return { current, same: last !== undefined && last === current.pulled }
    })
    const found = yield* read.pipe(Effect.repeat({ schedule: Schedule.spaced('20 millis'), until: result => result.same }), Effect.timeoutOption('10 seconds'))
    if (Option.isNone(found)) return yield* Effect.fail(new Error(`${feed}: the server's pending count never settled on ${origin}`))

    return found.value.current
  })

/** Waits until the feed's run ended: the transport gave up on a consumer instead of buffering for it. */
const runEnded = (origin: string, feed: 'flood' | 'shared') =>
  readPending(origin, feed).pipe(
    Effect.repeat({ schedule: Schedule.spaced('20 millis'), until: current => current.ended > 0 }),
    Effect.timeoutOption('5 seconds'),
  )

/**
 * A consumer that takes its first element and stops: no further credit reaches the server, so whatever it pulls after
 * that is read ahead of a stalled reader. `release` lets it catch up.
 */
const stallAfterFirst = (runtime: Runtime, feed: typeof flood | typeof shared, total: number) =>
  Effect.gen(function* () {
    const client = yield* connect(runtime.origin.replace(/^http/, 'ws'), { token, streamWindow })
    const stalled = yield* Deferred.make<void>()
    const release = yield* Deferred.make<void>()
    const seen = yield* Ref.make<ReadonlyArray<number>>([])
    const counted = yield* Ref.make(0)
    const fiber = yield* client.stream(feed, { total }).pipe(
      Stream.tap(item =>
        Effect.gen(function* () {
          yield* Ref.update(seen, received => [...received, item.seq])
          if ((yield* Ref.updateAndGet(counted, count => count + 1)) === 1)
            yield* Deferred.succeed(stalled, undefined).pipe(Effect.andThen(Deferred.await(release)))
        }),
      ),
      Stream.runDrain,
      Effect.forkScoped,
    )
    yield* Deferred.await(stalled)

    return { client, fiber, seen, release }
  })

const exercise = (runtime: Runtime) =>
  Effect.gen(function* () {
    // One operation: the app authenticates the caller, then answers with the name of the process that ran it.
    const anonymous = yield* call(runtime.origin, echo.id, { text: 'hello' })
    assert.strictEqual(anonymous.status, 401, 'a call with no token is refused by the app')
    const answered = yield* call(runtime.origin, echo.id, { text: 'hello' }, `Bearer ${token}`)
    assert.strictEqual(answered.status, 200)
    assert.deepStrictEqual(yield* Schema.decodeUnknownEffect(Echoed)(answered.json), { text: 'hello', runtime: runtime.name })

    // TX1 on a read the transport serves itself: while the consumer is stalled, the server waits instead of reading on.
    const stalledRead = yield* stallAfterFirst(runtime, flood, 2000)
    const stalled = yield* settled(runtime.origin, 'flood')
    assert.isAtMost(stalled.pulled, pendingCeiling, `${runtime.name}: a stalled reader keeps the server inside its window`)
    assert.strictEqual(stalled.ended, 0, `${runtime.name}: the transport waited on the reader instead of ending the read`)
    yield* Deferred.succeed(stalledRead.release, undefined)
    yield* Fiber.join(stalledRead.fiber)
    assert.deepStrictEqual(
      yield* Ref.get(stalledRead.seen),
      Array.from({ length: 2000 }, (_, index) => index + 1),
      `${runtime.name}: every element once, in order, once the reader caught up`,
    )
    assert.isAbove((yield* readPending(runtime.origin, 'flood')).pulled, pendingCeiling, `${runtime.name}: the source resumed`)

    // TX1 through the shared stream hub: one stalled subscriber must not make the transport buffer the feed for it.
    const sharedRead = yield* stallAfterFirst(runtime, shared, 2000)
    const hub = yield* settled(runtime.origin, 'shared')
    assert.isAtMost(hub.pulled, hubCeiling, `${runtime.name}: the hub stops reading a feed nobody is consuming`)
    assert.isTrue(Option.isSome(yield* runEnded(runtime.origin, 'shared')), `${runtime.name}: the hub ended the shared run it could not deliver`)
    yield* Fiber.interrupt(sharedRead.fiber)
  })

/** The platform services both runtimes need here: a real child process, a real file system, and the client's WebSocket. */
const platform = Layer.mergeAll(NodeServices.layer, NodeSocket.layerWebSocketConstructor)

describe('the transport app on Bun and in workerd', () => {
  it.live(
    'Bun serves the fixture, answers one operation and one stream, and holds a stalled reader inside its window',
    () => Effect.flatMap(bootBun, exercise).pipe(Effect.provide(platform)),
    // Justified: the runtime boots as a child process, and the flow-control test moves 2000 frames both ways.
    60_000,
  )

  it.live(
    'workerd serves the same fixture through the deploy harness, answering one operation and one stream',
    () => Effect.flatMap(bootWorkerd, exercise).pipe(Effect.provide(platform)),
    // Justified: one rolldown bundle plus a wrangler boot (about 12 s on this box), then the same flow-control run.
    180_000,
  )
})

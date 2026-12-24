import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Lock, servedBundle } from '@notrecode/cli-testing/served'
import { Host } from '@notrecode/host'
import { startOwnedServe } from '@notrecode/serve-testing/owned-serve'
import { DateTime, Effect, Fiber, FileSystem, Option, Path, Ref, Schedule, Schema, type Scope } from 'effect'

/**
 * A restart nobody notices: a page request every 100 ms, each on a connection of its own and each on a kept one, across
 * `serve.restart` of a real bundle. On 2026-12-24 one restart left the page unanswered for about 20 s: the old server had
 * closed its listener before the next one could answer, and a second restart asked for meanwhile started another server.
 * How long the slowest request took is measured apart (plans/03-harness.md), never asserted here.
 */

const live = (name: string, test: () => Effect.Effect<void, unknown, NodeServices.NodeServices | Scope.Scope>) =>
  // A bundle build on a cold run and three server boots: the served proofs' seven-minute budget.
  it.live(name, () => test().pipe(Effect.scoped, Effect.provide(NodeServices.layer), Effect.orDie), 420_000)

const Restarted = Schema.fromJsonString(Schema.Struct({ previousPid: Schema.Int, nextPid: Schema.Int }))

const eventually = <E, R>(fact: Effect.Effect<boolean, E, R>, what: string) =>
  fact.pipe(
    Effect.orElseSucceed(() => false),
    Effect.repeat({ schedule: Schedule.spaced('50 millis'), until: done => done }),
    Effect.timeoutOption('60 seconds'),
    Effect.flatMap(Option.match({ onNone: () => Effect.die(new Error(`timed out waiting for ${what}`)), onSome: () => Effect.void })),
  )

/** A served scratch home from a bundle of its own, with what a case asks of it. */
const serving = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const host = yield* Host
  const root = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-steady-' })
  const home = path.join(root, 'home')
  const dist = path.join(root, 'dist')
  yield* fs.makeDirectory(home)
  yield* fs.copy(yield* servedBundle, dist)
  const entry = path.join(dist, 'notre.mjs')
  const env = { NOTRECODE_SHARED_SERVER: 'off', NOTRECODE_SERVE_PROBATION_MS: '2000' }
  const served = yield* startOwnedServe({ bundle: entry, home, cwd: root, env })
  const token = (yield* fs.readFileString(path.join(home, 'secrets', 'SERVER_OWNER'))).trim()
  const restart = Effect.tryPromise(async () => {
    const headers = { authorization: `Bearer ${token}`, 'content-type': 'application/json' }
    return (await fetch(`${served.url}/invoke/serve.restart`, { method: 'POST', headers, body: '{}' })).text()
  }).pipe(Effect.flatMap(Schema.decodeUnknownEffect(Restarted)))
  const pidIn = (file: string) => Effect.map(fs.readFileString(path.join(home, 'servers', file)), text => Schema.decodeUnknownSync(Lock)(text).pid)
  /** The home names `pid` alone, and every server in `gone` has exited. */
  const settledOn = (pid: number, gone: ReadonlyArray<number>) =>
    Effect.gen(function* () {
      yield* eventually(
        Effect.map(Effect.all([pidIn('serve.lock'), pidIn('served.json')]), pids => pids.every(each => each === pid)),
        `the home to name pid ${String(pid)}`,
      )
      for (const each of gone)
        yield* eventually(
          Effect.map(host.isAlive(each), alive => !alive),
          `pid ${String(each)} to exit`,
        )
      assert.isTrue(yield* host.isAlive(pid), 'the server the restart named serves')
    })

  return { home, entry, url: served.url, pid: served.pid, restart, settledOn, log: fs.readFileString(path.join(home, 'logs', 'serve.log')) }
})

/**
 * Asks for the page every 100 ms, whatever the last ones do, and for `/health` without a pause, so a port closed for a few
 * milliseconds shows too. `stop` answers what each request got.
 */
const visitors = Effect.fn(function* (url: string) {
  const answers = yield* Ref.make<ReadonlyArray<string>>([])
  const visit = (headers: Record<string, string>, asks = url) =>
    Effect.tryPromise(async () => {
      const response = await fetch(asks, { headers })
      await response.arrayBuffer()
      return String(response.status)
    }).pipe(
      Effect.catch(error => Effect.succeed(`failed: ${String(error.cause)}`)),
      // Not a claim about speed: a request nobody ever answers has to show as one.
      Effect.timeoutOrElse({ duration: '30 seconds', orElse: () => Effect.succeed('no answer') }),
      Effect.flatMap(answer => Ref.update(answers, all => [...all, answer])),
    )
  const asked = yield* Ref.make<ReadonlyArray<Fiber.Fiber<void>>>([])
  const asking = yield* Effect.all([visit({}), visit({ connection: 'close' })], { concurrency: 2, discard: true }).pipe(
    Effect.forkScoped,
    Effect.flatMap(fiber => Ref.update(asked, all => [...all, fiber])),
    Effect.repeat(Schedule.spaced('100 millis')),
    Effect.forkScoped,
  )
  const ended = yield* Ref.make(false)
  const pressing = yield* visit({ connection: 'close' }, `${url}/health`).pipe(
    Effect.andThen(Ref.get(ended)),
    Effect.repeat({ until: over => over }),
    Effect.forkScoped,
  )

  return {
    stop: Effect.gen(function* () {
      yield* Ref.set(ended, true)
      yield* Fiber.join(pressing)
      yield* Fiber.interrupt(asking)
      yield* Effect.forEach(yield* Ref.get(asked), Fiber.join, { discard: true })
      return yield* Ref.get(answers)
    }),
  }
})

const allAnswered = (answers: ReadonlyArray<string>) => {
  assert.isAbove(answers.length, 20, 'the page was asked for all along')
  assert.deepStrictEqual([...new Set(answers)], ['200'], `every request got the page: ${answers.filter(each => each !== '200').join(', ')}`)
}

describe('a page asked for all along a restart', () => {
  live('is always answered, and a second restart asked for meanwhile answers with the server that already starts', () =>
    Effect.gen(function* () {
      const server = yield* serving
      const page = yield* visitors(server.url)
      const [first, second] = yield* Effect.all([server.restart, server.restart], { concurrency: 2 })
      const third = yield* server.restart
      assert.deepStrictEqual([first.previousPid, second.nextPid, third.nextPid], [server.pid, first.nextPid, first.nextPid], 'one restart starts one server')
      yield* server.settledOn(first.nextPid, [server.pid])
      allAnswered(yield* page.stop)
      assert.notInclude(yield* server.log, 'could not be taken over', 'the listening socket was inherited')
    }),
  )

  live('is always answered when the command is built again while the next server starts, and the last build serves', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const server = yield* serving
      const page = yield* visitors(server.url)
      const older = yield* server.restart
      const built = DateTime.toDateUtc(DateTime.makeUnsafe('2026-01-02T03:04:05Z'))
      yield* fs.utimes(server.entry, built, built)
      const newer = yield* server.restart
      assert.notStrictEqual(newer.nextPid, older.nextPid, 'the server that starts runs the build before')
      yield* server.settledOn(newer.nextPid, [older.nextPid, server.pid])
      allAnswered(yield* page.stop)
    }),
  )

  live('moves to another host when the setting changed, and leaves the old address', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const server = yield* serving
      yield* fs.writeFileString(path.join(server.home, 'config.json'), JSON.stringify({ server: { host: '::1' } }))
      const next = yield* server.restart
      yield* server.settledOn(next.nextPid, [server.pid])
      const moved = yield* Effect.tryPromise(() => fetch(server.url.replace('127.0.0.1', '[::1]')))
      assert.strictEqual(moved.status, 200)
      const old = yield* Effect.exit(Effect.tryPromise(() => fetch(server.url)))
      assert.strictEqual(old._tag, 'Failure', 'nobody holds the address it left')
    }),
  )
})

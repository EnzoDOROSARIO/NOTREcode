import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Layer, Option, Path, Queue, Ref } from 'effect'
import { Notices, type Notice } from '@notrecode/kernel/notices'
import { boot, scratch, type Recorded } from './harness.ts'

const noticeOf = 'project triggers in'

/**
 * One process, two runtimes on the same untrusted project: each runtime's generations run the trigger sync, so the notice
 * must be raised once per process, not one line per boot or generation — and on the notice channel, never as a log record
 * (a person reads one line; golden rule 11 keeps records off their terminal).
 */
describe('the untrusted-project trigger notice', () => {
  it.live(
    'is one notice per process, on the channel a person reads, with the command that fixes it',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const dirs = yield* scratch
        yield* fs.makeDirectory(path.join(dirs.dir, '.notrecode'), { recursive: true })
        yield* fs.writeFileString(path.join(dirs.dir, '.notrecode', 'config.json'), JSON.stringify({ plugins: { load: 'once' } }))
        const raised = yield* Queue.unbounded<Notice>()
        const notices = Layer.succeed(Notices, { raise: notice => Queue.offer(raised, notice).pipe(Effect.asVoid) })
        const project = Effect.succeed({ directory: dirs.dir, trusted: false })
        const calls = yield* Ref.make<ReadonlyArray<Recorded>>([])
        const open = (name: string) => boot({ db: path.join(dirs.dir, name), calls, triggers: { project } }).pipe(Effect.provide(notices))

        yield* open('one.sqlite')
        const first = yield* Queue.take(raised).pipe(Effect.timeoutOption('5 seconds'))
        assert.isTrue(Option.isSome(first), 'the untrusted project is reported')
        const notice = Option.getOrThrow(first)
        assert.include(notice.line, noticeOf)
        assert.include(notice.line, 'notre trust')
        assert.strictEqual(notice.line.split('\n').length, 1, 'one line: what did not load, then the command that loads it')
        assert.notInclude(notice.line, 'WARN')
        assert.isTrue(notice.id.endsWith(dirs.dir), `the id names the project it is remembered by, got ${notice.id}`)

        yield* open('two.sqlite')
        const second = yield* Queue.take(raised).pipe(Effect.timeoutOption('1 seconds'))
        assert.isTrue(Option.isNone(second), 'a second runtime in the same process stays quiet')
      }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeServices.layer)), Effect.orDie),
    15_000,
  )

  it.live(
    'names a trigger file it could not read, with the fix, instead of logging a Schema dump at a person',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const dirs = yield* scratch
        const triggers = path.join(dirs.dir, '.notrecode', 'triggers')
        yield* fs.makeDirectory(triggers, { recursive: true })
        yield* fs.writeFileString(path.join(triggers, 'broken.json'), JSON.stringify({ not: 'a trigger' }))
        const raised = yield* Queue.unbounded<Notice>()
        const notices = Layer.succeed(Notices, { raise: notice => Queue.offer(raised, notice).pipe(Effect.asVoid) })
        const calls = yield* Ref.make<ReadonlyArray<Recorded>>([])
        yield* boot({
          db: path.join(dirs.dir, 'broken.sqlite'),
          calls,
          triggers: { project: Effect.succeed({ directory: dirs.dir, trusted: true }) },
        }).pipe(Effect.provide(notices))

        const first = yield* Queue.take(raised).pipe(Effect.timeoutOption('5 seconds'))
        assert.isTrue(Option.isSome(first), 'a file that is not a trigger is reported')
        const notice = Option.getOrThrow(first)
        assert.include(notice.line, '.notrecode/triggers/broken.json')
        assert.include(notice.line, 'triggers.sources', 'the notice names where the shape is documented')
        assert.strictEqual(notice.line.split('\n').length, 1, 'one line, whatever the Schema said')
      }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeServices.layer)), Effect.orDie),
    15_000,
  )
})

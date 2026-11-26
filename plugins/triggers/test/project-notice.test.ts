import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Layer, Logger, Option, Path, Queue, Ref } from 'effect'
import { boot, scratch, type Recorded } from './harness.ts'

const noticeOf = 'project triggers in'

/**
 * One process, two runtimes on the same untrusted project: each runtime's generations run the trigger sync, so the
 * notice must be one WARN per process, not one line per boot or generation.
 */
describe('the untrusted-project trigger notice', () => {
  it.live(
    'is one WARN per process, with the command that fixes it',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const dirs = yield* scratch
        yield* fs.makeDirectory(path.join(dirs.dir, '.maocode'), { recursive: true })
        yield* fs.writeFileString(path.join(dirs.dir, '.maocode', 'config.json'), JSON.stringify({ plugins: { load: 'once' } }))
        const seen = yield* Queue.unbounded<{ readonly level: string; readonly text: string }>()
        const logger = Logger.make<unknown, void>(({ logLevel, message }) => {
          const text = String(message)
          if (text.includes(noticeOf)) Queue.offerUnsafe(seen, { level: logLevel, text })
        })
        const project = Effect.succeed({ directory: dirs.dir, trusted: false })
        const calls = yield* Ref.make<ReadonlyArray<Recorded>>([])
        const open = (name: string) =>
          boot({ db: path.join(dirs.dir, name), calls, triggers: { project } }).pipe(Effect.provide(Logger.layer([logger])))

        yield* open('one.sqlite')
        const first = yield* Queue.take(seen).pipe(Effect.timeoutOption('5 seconds'))
        assert.isTrue(Option.isSome(first), 'the untrusted project is reported')
        const notice = Option.getOrThrow(first)
        assert.strictEqual(notice.level, 'Warn', 'a warning, never an INFO record')
        assert.include(notice.text, 'mao trust grant')

        yield* open('two.sqlite')
        const second = yield* Queue.take(seen).pipe(Effect.timeoutOption('1 seconds'))
        assert.isTrue(Option.isNone(second), 'a second runtime in the same process stays quiet')
      }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeServices.layer)), Effect.orDie),
    15_000,
  )
})

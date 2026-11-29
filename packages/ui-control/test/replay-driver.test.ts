import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Cause, Effect, Exit, FileSystem, Option, Schema } from 'effect'
import {
  defineUiCommand,
  makeMemoryUiController,
  readLog,
  writeLog,
  type MemoryUiWork,
  type ReplayLogFailure,
  type UiCommandRecord,
  type UiController,
  type UiSnapshot,
} from '../src/index.ts'

/**
 * The file-backed replay driver over the in-memory reference controller: what `records()` wrote comes back as the same
 * records, and a log a process did not write either decodes or names the line that spoiled it.
 */

const initial: UiSnapshot = {
  revision: 0,
  surface: 'web',
  place: { _tag: 'web', url: 'http://localhost/', route: 'home' },
  overlays: [],
  focus: null,
  items: [],
  composerLength: 0,
  islands: {},
}

const open = defineUiCommand({
  id: 'thread.open',
  label: 'Open thread',
  input: Schema.Struct({ thread: Schema.String, limit: Schema.NumberFromString }),
  authority: 'any',
  affects: ['route.thread', 'items.threads'],
})

const human = defineUiCommand({ id: 'review.accept', label: 'Accept review', input: Schema.Struct({}), authority: 'human', affects: ['items.reviews'] })

/** The reference controller's whole state transition: a new revision, and the id of what ran in one island's state. */
const apply = (work: MemoryUiWork): UiSnapshot => ({
  ...work.snapshot,
  revision: work.snapshot.revision + 1,
  islands: { ...work.snapshot.islands, lastCommand: work.command.id },
})

const makeController = (): Effect.Effect<UiController> => makeMemoryUiController({ commands: [open, human], snapshot: initial, apply })

/** The failure a `readLog` left, or `undefined` when it read the file: an `Exit` carries a cause, not the error. */
const failureOf = <E>(exit: Exit.Exit<unknown, E>): E | undefined =>
  Option.getOrUndefined(Exit.isFailure(exit) ? Cause.findErrorOption(exit.cause) : Option.none())

/** A temporary directory the test owns, with the log file a replay writes; removed when the body is done. */
const withLog = <A, E>(body: (file: string) => Effect.Effect<A, E, FileSystem.FileSystem>): Effect.Effect<A, E, FileSystem.FileSystem> =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const directory = yield* fs.makeTempDirectory({ prefix: 'ui-control-replay-' })
    return yield* body(`${directory}/ui-control.jsonl`).pipe(
      Effect.ensuring(fs.remove(directory, { recursive: true }).pipe(Effect.orElseSucceed(() => undefined))),
    )
  })

describe('the ui-control replay driver, on the files it reads and writes', () => {
  it.effect('writes one record per line and reads the same log back', () =>
    Effect.gen(function* () {
      const controller = yield* makeController()
      yield* controller.run(open.id, { thread: 'threads.demo', limit: '5' }, { _tag: 'human' })
      yield* controller.run(human.id, {}, { _tag: 'agent', name: 'replay-driver' }).pipe(Effect.exit)
      yield* controller.run('threads.nope', null, { _tag: 'human' }).pipe(Effect.exit)
      const records = yield* controller.records()

      yield* withLog(file =>
        Effect.gen(function* () {
          const written = yield* writeLog(file, records)
          assert.strictEqual(written.records, 3)
          const text = yield* (yield* FileSystem.FileSystem).readFileString(file)
          assert.strictEqual(text.split('\n').filter(line => line !== '').length, 3, 'one record per line, in order')
          assert.deepStrictEqual(yield* readLog(file), records)
        }),
      )
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it.effect('refuses a line the record contract does not accept, naming the line', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      yield* withLog(file =>
        Effect.gen(function* () {
          // A surface that smuggles what a person typed into the log must not reach a replay: `decodeUiCommandRecord`
          // refuses the extra key, and the driver says which line spoiled the file.
          const record: UiCommandRecord = {
            seq: 0,
            id: open.id,
            caller: { _tag: 'human' },
            input: { thread: 'threads.demo', limit: 5 },
            outcome: 'applied',
            revisionBefore: 0,
            revisionAfter: 1,
          }
          yield* fs.writeFileString(file, `${JSON.stringify({ ...record, draft: 'what the user typed' })}\n`)
          const failure: ReplayLogFailure | undefined = failureOf(yield* readLog(file).pipe(Effect.exit))
          assert.isDefined(failure, 'a record with an extra key must not decode')
          assert.strictEqual(failure?.line, 1)
          assert.strictEqual(failure?.reason, 'malformed')
        }),
      )
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it.effect('refuses a line that is not JSON at all', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      yield* withLog(file =>
        Effect.gen(function* () {
          yield* fs.writeFileString(file, 'not json\n')
          const failure = failureOf(yield* readLog(file).pipe(Effect.exit))
          assert.isDefined(failure, 'a line that is not JSON must not read as a record')
          assert.strictEqual(failure?.line, 1)
          assert.isTrue(failure?.hint.trim() !== '', 'the failure names the next step')
        }),
      )
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it.effect('refuses a log whose numbering skips, naming the line', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      yield* withLog(file =>
        Effect.gen(function* () {
          // A log a replay can follow numbers its calls from 0, one per line: a gap is a call the file dropped.
          const record: UiCommandRecord = {
            seq: 1,
            id: open.id,
            caller: { _tag: 'human' },
            input: { thread: 'threads.demo', limit: 5 },
            outcome: 'applied',
            revisionBefore: 0,
            revisionAfter: 1,
          }
          yield* fs.writeFileString(file, `${JSON.stringify(record)}\n`)
          const failure = failureOf(yield* readLog(file).pipe(Effect.exit))
          assert.isDefined(failure, 'a log whose first record is seq 1 must not read as a replay')
          assert.strictEqual(failure?.reason, 'out-of-order')
          assert.strictEqual(failure?.line, 1)
        }),
      )
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )
})

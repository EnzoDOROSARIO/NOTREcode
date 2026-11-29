import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Cause, Effect, Exit, FileSystem, Option, Path, Schema } from 'effect'
import {
  defineUiCommand,
  makeMemoryUiController,
  readLog,
  replayLog,
  writeLog,
  type MemoryUiWork,
  type ReplayLogFailure,
  type ReplayResult,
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
  // `limit` is a plain number, not `NumberFromString`: a log holds the input the Schema decoded, and a replay feeds that
  // back through the same Schema, so a command whose Schema refuses its own output cannot be replayed.
  input: Schema.Struct({ thread: Schema.String, limit: Schema.Number }),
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

/**
 * Three calls a replay reproduces: one applied, one a human command an agent is refused for, one an id no command declares.
 * Both refusals are part of the run, so a replay that skips them cannot match.
 */
const recordThree = (controller: UiController) =>
  Effect.gen(function* () {
    yield* controller.run(open.id, { thread: 'threads.demo', limit: 5 }, { _tag: 'human' })
    yield* controller.run(human.id, {}, { _tag: 'agent', name: 'replay-driver' }).pipe(Effect.exit)
    yield* controller.run('threads.nope', null, { _tag: 'human' }).pipe(Effect.exit)
    yield* controller.settled()
    return yield* controller.records()
  })

/** A temporary directory the test owns, with the log file a replay writes; removed when the body is done. */
const withLog = <A, E>(body: (file: string) => Effect.Effect<A, E, FileSystem.FileSystem | Path.Path>) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const directory = yield* fs.makeTempDirectory({ prefix: 'ui-control-replay-' })
    return yield* body(`${directory}/ui-control.jsonl`).pipe(Effect.ensuring(fs.remove(directory, { recursive: true }).pipe(Effect.ignore)))
  })

describe('the ui-control replay driver, on the files it reads and writes', () => {
  it.effect('writes one record per line and reads the same log back', () =>
    Effect.gen(function* () {
      const records = yield* recordThree(yield* makeController())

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

describe('the ui-control replay driver, on a log it re-runs', () => {
  /** The three recorded calls, written and read back, as a replay hands them to a fresh controller. */
  const log = Effect.gen(function* () {
    const records = yield* recordThree(yield* makeController())
    return yield* withLog(file => writeLog(file, records).pipe(Effect.andThen(readLog(file))))
  })

  it.effect('replays a log on a fresh controller and matches', () =>
    Effect.gen(function* () {
      const records = yield* log
      const controller = yield* makeController()
      const result: ReplayResult = yield* replayLog({ controller, records })
      assert.strictEqual(result._tag, 'Matched', `the replay diverged: ${JSON.stringify(result)}`)
      assert.strictEqual(result._tag === 'Matched' ? result.calls : -1, 3)
      // The frame it reaches is the one the log ended on: three calls, the two refusals leaving the revision alone.
      assert.strictEqual(result._tag === 'Matched' ? result.revision : -1, 1)
      assert.strictEqual((yield* controller.snapshot()).revision, 1)
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it.effect('diverges at the seq whose input the log tampers with', () =>
    Effect.gen(function* () {
      const records = yield* log
      const original = records[0]
      assert.isDefined(original)
      if (original === undefined) return
      // A log that says the first call sent an input its own Schema refuses: the re-run refuses it where the log applied it.
      const tampered: UiCommandRecord = { ...original, input: { thread: 5, limit: 5 } }
      const result = yield* replayLog({ controller: yield* makeController(), records: [tampered, ...records.slice(1)] })
      assert.strictEqual(result._tag, 'Diverged', `the replay matched a log it had to refuse: ${JSON.stringify(result)}`)
      if (result._tag !== 'Diverged') return
      assert.strictEqual(result.seq, 0)
      assert.strictEqual(result.id, open.id)
      assert.strictEqual(result.expected.outcome, 'applied')
      assert.strictEqual(result.reached?.outcome, 'refused')
      assert.strictEqual(result.reached?.refused, 'invalid-input')
      assert.isTrue(result.hint.trim() !== '', 'the divergence names the next step')
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it.effect('diverges at the seq whose revision the log overstates', () =>
    Effect.gen(function* () {
      const records = yield* log
      const original = records[0]
      assert.isDefined(original)
      if (original === undefined) return
      const tampered: UiCommandRecord = { ...original, revisionAfter: 7 }
      const result = yield* replayLog({ controller: yield* makeController(), records: [tampered, ...records.slice(1)] })
      assert.strictEqual(result._tag, 'Diverged', `the replay matched a revision it never reached: ${JSON.stringify(result)}`)
      if (result._tag !== 'Diverged') return
      assert.strictEqual(result.seq, 0)
      assert.strictEqual(result.expected.revisionAfter, 7)
      assert.strictEqual(result.reached?.revisionAfter, 1)
      assert.strictEqual(result.expected.revisionBefore, 0)
      assert.strictEqual(result.reached?.revisionBefore, 0)
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it.effect('replays a refused record as refused, never skips it', () =>
    Effect.gen(function* () {
      const records = yield* recordThree(yield* makeController())
      const agentRefusal = records[1]
      assert.isDefined(agentRefusal)
      if (agentRefusal === undefined) return
      assert.strictEqual(agentRefusal.refused, 'authority')
      const controller = yield* makeController()
      const result = yield* replayLog({ controller, records })
      assert.strictEqual(result._tag, 'Matched', `a refusal the log recorded did not replay: ${JSON.stringify(result)}`)
      const replayed = yield* controller.records()
      assert.strictEqual(replayed.length, 3, 'the refusal left a record of its own, in its place')
      assert.strictEqual(replayed[1]?.outcome, 'refused')
      assert.strictEqual(replayed[1]?.refused, 'authority')
      assert.strictEqual(replayed[1]?.revisionBefore, replayed[1]?.revisionAfter, 'a refusal leaves the revision alone')
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it.effect('never applies a human command a log claims an agent ran', () =>
    Effect.gen(function* () {
      // A hand-built log for the trap: a human command recorded as applied for an agent caller. The fresh controller
      // refuses it with `authority`, so the replay diverges instead of reaching the frame the log claims.
      const claim: UiCommandRecord = {
        seq: 0,
        id: human.id,
        caller: { _tag: 'agent', name: 'replay-driver' },
        input: {},
        outcome: 'applied',
        revisionBefore: 0,
        revisionAfter: 1,
      }
      const result = yield* replayLog({ controller: yield* makeController(), records: [claim] })
      assert.strictEqual(result._tag, 'Diverged', `a human command an agent claims to have run was applied: ${JSON.stringify(result)}`)
      if (result._tag !== 'Diverged') return
      assert.strictEqual(result.id, human.id)
      assert.strictEqual(result.caller._tag, 'agent')
      assert.strictEqual(result.reached?.outcome, 'refused')
      assert.strictEqual(result.reached?.refused, 'authority')
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it.effect('replays an empty log to the frame the surface boots on', () =>
    Effect.gen(function* () {
      const controller = yield* makeController()
      const result = yield* replayLog({ controller, records: [] })
      assert.strictEqual(result._tag, 'Matched', `an empty log diverged: ${JSON.stringify(result)}`)
      assert.strictEqual(result._tag === 'Matched' ? result.calls : -1, 0)
      assert.strictEqual(result._tag === 'Matched' ? result.revision : -1, 0)
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )
})

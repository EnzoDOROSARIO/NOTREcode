/**
 * Test worker: one JSON command per stdin line, each on its own journal file and kernel, all running concurrently.
 * Prints one JSON event per line, tagged with the command id. The system test SIGKILLs it at a crash point.
 */
import * as NodeRuntime from '@effect/platform-node/NodeRuntime'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { Console, Effect, Schema, Stdio, Stream } from 'effect'
import { runsStart } from '../src/index.ts'
import { bootKernel, crashPoints, type Emit } from './fixtures.ts'

const Command = Schema.Struct({
  id: Schema.String,
  db: Schema.String,
  file: Schema.String,
  lines: Schema.Array(Schema.String),
  pauseBefore: Schema.optionalKey(Schema.String),
  pauseAfter: Schema.optionalKey(Schema.String),
})

const handle = (command: typeof Command.Type) =>
  Effect.gen(function* () {
    const emit: Emit = event => Console.log(JSON.stringify({ id: command.id, ...event }))
    const points = crashPoints({ emit, pauseBefore: command.pauseBefore, pauseAfter: command.pauseAfter })
    const kernel = yield* bootKernel({ db: command.db, plugins: [points] })
    const outcome = yield* kernel.invoke(runsStart, { kind: 'fixture.lines', input: { path: command.file, lines: command.lines }, runId: 'run-1' })
    yield* emit({ type: 'outcome', outcome: outcome.state })
  }).pipe(Effect.scoped)

const decode = Schema.decodeUnknownEffect(Schema.fromJsonString(Command))

Effect.gen(function* () {
  const stdio = yield* Stdio.Stdio
  yield* stdio.stdin.pipe(
    Stream.decodeText,
    Stream.splitLines,
    Stream.filter(line => line.trim().length > 0),
    Stream.mapEffect(line => decode(line)),
    Stream.mapEffect(handle, { concurrency: 'unbounded' }),
    Stream.runDrain,
  )
}).pipe(Effect.provide(NodeServices.layer), NodeRuntime.runMain)

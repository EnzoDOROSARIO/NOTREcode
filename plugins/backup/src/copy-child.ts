/* oxlint-disable antislop/no-export-bag -- the one line format the three processes of a database copy share: options, events, stdin and free space are read together by each of them. */
import { freeDiskBytes } from '@notrecode/storage/free-disk'
import { Context, Effect, Option, Schedule, Schema, Stdio, Stream } from 'effect'
import { failed } from './copy-errors.ts'

/** What the three processes of one database copy share: their options, the JSON lines they answer with, and free space. */

export type Event = Readonly<Record<string, Schema.Json>>

export const option = (args: ReadonlyArray<string>, name: string) => {
  const at = args.indexOf(`--${name}`)

  return at < 0 ? undefined : args[at + 1]
}

export const emit = Effect.fn('database copy line')(function* (event: Event) {
  const stdio = yield* Stdio.Stdio
  yield* Stream.run(Stream.make(`${JSON.stringify(event)}\n`), stdio.stdout({ endOnDone: false }))
})

export const stdinLines = Effect.gen(function* () {
  const stdio = yield* Stdio.Stdio

  return stdio.stdin.pipe(Stream.decodeText(), Stream.splitLines)
})

const decodeEvent = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Record(Schema.String, Schema.Json)))

/** One line of a child. Anything that is not a JSON object is an event without a name, which nobody waits for. */
export const parse = (line: string): Event => Option.getOrElse(decodeEvent(line), () => ({}))

/** How free space is read. A test answers it, because no test may fill a disk. */
export const FreeSpace = Context.Reference<typeof freeDiskBytes>('@notrecode/backup/FreeSpace', { defaultValue: () => freeDiskBytes })

/** Free bytes beside `directory`. One reading that fails is taken once more, so it does not end a whole backup. */
export const freeBytes = (directory: string) =>
  Effect.flatMap(FreeSpace, read => read(directory)).pipe(
    Effect.timeout('10 seconds'),
    Effect.retry({ times: 1, schedule: Schedule.spaced('200 millis') }),
    Effect.mapError(() =>
      failed('free-space-unknown', `the free space of ${directory} could not be read`, `Check that ${directory} is readable, then start the backup again.`),
    ),
  )

/** Ends a child that failed: its last line says why, and its exit code says that it did. */
export const endFailed = (event: Event) =>
  Effect.andThen(
    Effect.ignore(emit({ event: 'failed', ...event })),
    Effect.sync(() => {
      process.exitCode = 1
    }),
  )

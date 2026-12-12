import { Caller, type CliFailure, defineCliCommand, Output, render, renderElement } from '@notrecode/cli-plugin'
import { Effect, Schema, Stream } from 'effect'
import { processesFollow, processesLogs } from '../contracts.ts'

/**
 * The log of one process: its last lines, or with `follow` the log as it grows until the process stops. Two commands run
 * this one read — `notre processes logs <name>` (this module declares it) and `notre logs <name>` (which reads this
 * installation's own shared-server log and delegates a named process here) — so the caller is the command's, not this
 * module's: `Caller` is whatever profile the command booted, local or `--remote`.
 */
export const followProcessLog = (options: {
  readonly name: string
  readonly tail: number | undefined
  readonly follow: boolean
}): Effect.Effect<void, CliFailure, Caller | Output> =>
  Effect.gen(function* () {
    const caller = yield* Caller
    const out = yield* Output
    const tail = options.tail === undefined ? {} : { tail: options.tail }
    if (!options.follow) {
      const result = yield* caller.invoke(processesLogs, { name: options.name, ...tail })
      return yield* render(
        result,
        Effect.gen(function* () {
          if (result.truncated) yield* out.status('[older output is not shown]')
          yield* out.write(result.text)
          yield* out.status(`[${result.process.name}: ${result.process.status}]`)
        }),
      )
    }
    yield* caller
      .stream(processesFollow, { name: options.name, ...tail })
      .pipe(
        Stream.runForEach(event =>
          renderElement(event, event._tag === 'Status' ? out.status(`[${event.process.name}: ${event.process.status}]`) : out.write(event.text)),
        ),
      )
  })

/**
 * `notre processes logs`: the last lines of a log, or with `--follow` the log as it grows until the process stops (JSONL
 * events with `--json`). `processes.start` defaults `cwd` to the thread's workspace root, which tools-core (and
 * workspace-jj) answer, so the row boots those two capabilities.
 */
export const processesLogsCommand = defineCliCommand({
  args: Schema.Struct({
    name: Schema.String.annotate({ description: 'Process name (`notre ps` lists them).' }),
  }),
  flags: Schema.Struct({
    follow: Schema.optionalKey(Schema.Boolean.annotate({ description: 'Keep printing new output until the process stops.' })),
    tail: Schema.optionalKey(Schema.Int.annotate({ description: 'Lines from the end (default 200).' })),
  }),
  // `-f` is the spelling every reader of this command already types, and the parity baseline of `notre processes logs` records it.
  flagAliases: { follow: ['f'] },
  run: ({ args, flags }) => followProcessLog({ name: args.name, tail: flags.tail, follow: flags.follow ?? false }),
})

import { Caller, defineCliCommand, isoTime, Output, renderElement } from '@maocode/cli-plugin'
import { Effect, Schema, Stream } from 'effect'
import { type RunEventBody, runsGet, runsWatch } from '../contracts.ts'

const describeEvent = (event: RunEventBody) => {
  switch (event._tag) {
    case 'Lifecycle':
      return `${event.state}${event.reason === null ? '' : `\t${event.reason}`}`
    case 'Progress':
      return `progress ${event.phase} ${event.key}${event.label === null ? '' : ` ${event.label}`}`
    case 'Activity':
      return `activity ${event.name} ${event.status}`
    case 'Compensation':
      return `compensation ${event.state} (${event.steps} steps)${event.error === null ? '' : `\t${event.error}`}`
  }
}

/**
 * Follows a run's journal (or every run's, without an id): one line per lifecycle or activity event, JSONL with `--json`.
 * The rows are the command's result, so `renderElement` hides the human ones under `--quiet` and never touches the data.
 */
const watch = (options: { readonly runId: string | undefined; readonly after: number | undefined }) =>
  Effect.gen(function* () {
    const caller = yield* Caller
    const out = yield* Output
    // Failing fast on an unknown id beats a silent stream that waits forever for events that cannot arrive.
    if (options.runId !== undefined) yield* caller.invoke(runsGet, { runId: options.runId })
    yield* caller
      .stream(runsWatch, {
        ...(options.runId === undefined ? {} : { runId: options.runId }),
        ...(options.after === undefined ? {} : { after: options.after }),
      })
      .pipe(Stream.runForEach(entry => renderElement(entry, out.line(`${isoTime(entry.at)}\t${entry.runId}\t${describeEvent(entry.event)}`))))
  })

export const runsWatchCommand = defineCliCommand({
  args: Schema.Struct({
    id: Schema.optionalKey(Schema.String.annotate({ description: 'Run id; omitted follows every run.' })),
  }),
  flags: Schema.Struct({
    after: Schema.optionalKey(Schema.Int.annotate({ description: 'Resume after this cursor (the last `cursor` you saw).' })),
  }),
  run: ({ args, flags }) => watch({ runId: args.id, after: flags.after }),
})

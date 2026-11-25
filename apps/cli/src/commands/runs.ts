import { type RunEventBody, runsGet, runsWatch } from '@maocode/runs/contracts'
import { Effect, Stream } from 'effect'
import { cliErrors } from '../errors.ts'
import { formats } from '../format.ts'
import { Output, renderElement } from '../output.ts'
import { withCliRuntime } from '../runtime.ts'

const core = { capabilities: [] } as const

const describeEvent = (event: RunEventBody) => {
  switch (event._tag) {
    case 'Lifecycle':
      return `${event.state}${event.reason === null ? '' : `\t${event.reason}`}`
    case 'Activity':
      return `activity ${event.name} ${event.status}`
    case 'Compensation':
      return `compensation ${event.state} (${event.steps} steps)${event.error === null ? '' : `\t${event.error}`}`
  }
}

/** Follows a run's journal (or every run's, without an id): one line per lifecycle or activity event, JSONL with --json. */
const watch = (options: { readonly runId: string | undefined; readonly after: number | undefined }) =>
  withCliRuntime(
    ({ kernel }) =>
      Effect.gen(function* () {
        const out = yield* Output
        // Failing fast on an unknown id beats a silent stream that waits forever for events that cannot arrive.
        if (options.runId !== undefined) yield* kernel.invoke(runsGet, { runId: options.runId }).pipe(Effect.mapError(cliErrors.renderError))
        yield* kernel
          .stream(runsWatch, {
            ...(options.runId === undefined ? {} : { runId: options.runId }),
            ...(options.after === undefined ? {} : { after: options.after }),
          })
          .pipe(
            Stream.runForEach(entry => renderElement(entry, out.line(`${formats.isoTime(entry.at)}\t${entry.runId}\t${describeEvent(entry.event)}`))),
            Effect.mapError(cliErrors.renderError),
          )
      }),
    core,
  )

/** The run commands, grouped so the module has one export. */
export const runs = { watch }

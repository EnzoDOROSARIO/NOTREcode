import { type RunEventBody, runsGet, runsWatch } from '@maocode/runs/contracts'
import { Effect, Stream } from 'effect'
import { withCaller } from '../caller.ts'
import { formats } from '../format.ts'
import { Output, renderElement } from '../output.ts'
import type { RemoteTarget } from '../remote-flags.ts'
import { CliSettings } from '../settings.ts'

const core = { capabilities: [] } as const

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
 * Follows a run's journal (or every run's, without an id): one line per lifecycle or activity event, JSONL with --json.
 * The rows are the command's result, so `--quiet` hides the human ones; `--json` is data, and quiet never touches data.
 */
const watch = (options: { readonly runId: string | undefined; readonly after: number | undefined; readonly target: RemoteTarget }) =>
  withCaller(options.target, core, caller =>
    Effect.gen(function* () {
      const out = yield* Output
      const settings = yield* CliSettings
      const quietHuman = settings.quiet && !settings.json
      // Failing fast on an unknown id beats a silent stream that waits forever for events that cannot arrive.
      if (options.runId !== undefined) yield* caller.invoke(runsGet, { runId: options.runId })
      yield* caller
        .stream(runsWatch, {
          ...(options.runId === undefined ? {} : { runId: options.runId }),
          ...(options.after === undefined ? {} : { after: options.after }),
        })
        .pipe(
          Stream.runForEach(entry =>
            quietHuman ? Effect.void : renderElement(entry, out.line(`${formats.isoTime(entry.at)}\t${entry.runId}\t${describeEvent(entry.event)}`)),
          ),
        )
    }),
  )

/** The run commands, grouped so the module has one export. */
export const runs = { watch }

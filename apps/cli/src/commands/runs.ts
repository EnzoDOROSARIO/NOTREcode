import { type RunState, type RunSummary, runsGet, runsList, runsWatch } from '@maocode/runs'
import { Effect, Stream } from 'effect'
import { cliErrors } from '../errors.ts'
import { formats } from '../format.ts'
import { Output, render, renderElement } from '../output.ts'
import { withCliRuntime } from '../runtime.ts'

const core = { capabilities: [] } as const

export interface RunsListOptions {
  readonly states: ReadonlyArray<RunState> | undefined
  readonly kind: string | undefined
  readonly threadId: string | undefined
  readonly limit: number | undefined
}

const summaryLine = (run: RunSummary) => {
  const waiting = run.pendingApproval === null ? '' : `\tapproval: ${run.pendingApproval.reason}`
  return `${run.runId}\t${run.state}\t${run.kind}\t${run.threadId ?? '(no thread)'}\t${formats.isoTime(run.updatedAt)}${waiting}`
}

const list = (options: RunsListOptions = { states: undefined, kind: undefined, threadId: undefined, limit: undefined }) =>
  withCliRuntime(
    ({ kernel }) =>
      Effect.gen(function* () {
        const out = yield* Output
        const runs = yield* kernel
          .invoke(runsList, {
            ...(options.states === undefined ? {} : { states: options.states }),
            ...(options.kind === undefined ? {} : { kind: options.kind }),
            ...(options.threadId === undefined ? {} : { threadId: options.threadId }),
            ...(options.limit === undefined ? {} : { limit: options.limit }),
          })
          .pipe(Effect.mapError(cliErrors.renderError))
        yield* render(runs, runs.length === 0 ? out.line('no runs match.') : Effect.forEach(runs, run => out.line(summaryLine(run)), { discard: true }))
      }),
    core,
  )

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
            Stream.runForEach(entry =>
              renderElement(
                entry,
                out.line(
                  entry.event._tag === 'Lifecycle'
                    ? `${formats.isoTime(entry.at)}\t${entry.runId}\t${entry.event.state}${entry.event.reason === null ? '' : `\t${entry.event.reason}`}`
                    : `${formats.isoTime(entry.at)}\t${entry.runId}\tactivity ${entry.event.name} ${entry.event.status}`,
                ),
              ),
            ),
            Effect.mapError(cliErrors.renderError),
          )
      }),
    core,
  )

/** The run commands, grouped so the module has one export. */
export const runs = { list, watch }

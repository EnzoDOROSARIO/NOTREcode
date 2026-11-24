import {
  type RunState,
  type RunSummary,
  runsApprove,
  runsCancel,
  runsGet,
  runsKinds,
  runsList,
  runsPause,
  runsReject,
  runsResume,
  runsRetry,
  runsWatch,
} from '@maocode/runs'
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

const show = (runId: string) =>
  withCliRuntime(
    ({ kernel }) =>
      Effect.gen(function* () {
        const out = yield* Output
        const run = yield* kernel.invoke(runsGet, { runId }).pipe(Effect.mapError(cliErrors.renderError))
        yield* out.line(yield* formats.prettyJson(run))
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

/** Every capability: answering resumes the run in this process, on the plugins it pinned (an agent turn needs the agent loop). */
const approve = (runId: string) =>
  withCliRuntime(({ kernel }) =>
    Effect.gen(function* () {
      const out = yield* Output
      const result = yield* kernel.invoke(runsApprove, { runId }).pipe(Effect.mapError(cliErrors.renderError))
      yield* render(result, out.line(`${result.recorded ? 'approved' : 'already answered'}\t${result.run.state}`))
    }),
  )

/** Every capability, like approve: a body that handles rejections continues in this process. */
const reject = (options: { readonly runId: string; readonly reason: string | undefined }) =>
  withCliRuntime(({ kernel }) =>
    Effect.gen(function* () {
      const out = yield* Output
      const result = yield* kernel
        .invoke(runsReject, { runId: options.runId, ...(options.reason === undefined ? {} : { reason: options.reason }) })
        .pipe(Effect.mapError(cliErrors.renderError))
      yield* render(result, out.line(`${result.recorded ? 'rejected' : 'already answered'}\t${result.run.state}`))
    }),
  )

/** Every capability, like approve: cancelling a parked run settles it here. */
const cancel = (runId: string) =>
  withCliRuntime(({ kernel }) =>
    Effect.gen(function* () {
      const out = yield* Output
      const result = yield* kernel.invoke(runsCancel, { runId }).pipe(Effect.mapError(cliErrors.renderError))
      yield* render(result, out.line(`cancelled\t${result.run.state}`))
    }),
  )

/** Pausing is a boundary signal: a parked run reports `recorded: false` and keeps its state. */
const pause = (runId: string) =>
  withCliRuntime(({ kernel }) =>
    Effect.gen(function* () {
      const out = yield* Output
      const result = yield* kernel.invoke(runsPause, { runId }).pipe(Effect.mapError(cliErrors.renderError))
      yield* render(result, out.line(`${result.recorded ? 'pausing' : 'nothing to pause'}\t${result.run.state}`))
    }),
  )

const resume = (options: { readonly runId: string; readonly rePin: boolean }) =>
  withCliRuntime(({ kernel }) =>
    Effect.gen(function* () {
      const out = yield* Output
      const run = yield* kernel
        .invoke(runsResume, { runId: options.runId, ...(options.rePin ? { rePin: true } : {}) })
        .pipe(Effect.mapError(cliErrors.renderError))
      yield* render(run, out.line(`resumed\t${run.state}`))
    }),
  )

const retry = (options: { readonly runId: string; readonly rePin: boolean }) =>
  withCliRuntime(({ kernel }) =>
    Effect.gen(function* () {
      const out = yield* Output
      const run = yield* kernel
        .invoke(runsRetry, { runId: options.runId, ...(options.rePin ? { rePin: true } : {}) })
        .pipe(Effect.mapError(cliErrors.renderError))
      yield* render(run, out.line(`retrying\t${run.state}`))
    }),
  )

const kinds = () =>
  // Run kinds are registered by plugins (the agent loop owns `agent.turn`), so this one discovery command boots it.
  withCliRuntime(
    ({ kernel }) =>
      Effect.gen(function* () {
        const out = yield* Output
        const known = yield* kernel.invoke(runsKinds, {}).pipe(Effect.mapError(cliErrors.renderError))
        yield* render(
          known,
          known.length === 0
            ? out.line('no run kind registered; a plugin contributes one with `runKind` (for example the agent loop).')
            : Effect.forEach(known, kind => out.line(`${kind.kind}\t${kind.description}`), { discard: true }),
        )
      }),
    { capabilities: ['agent-loop'] },
  )

/** The run commands, grouped so the module has one export. */
export const runs = { list, show, watch, approve, reject, cancel, pause, resume, retry, kinds }

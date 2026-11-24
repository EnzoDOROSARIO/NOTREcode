import { runsApprove, runsCancel, runsGet, runsList, runsReject, runsWatch } from '@maocode/runs'
import { Effect, Stream } from 'effect'
import { cliErrors } from '../errors.ts'
import { formats } from '../format.ts'
import { Output, render, renderElement } from '../output.ts'
import { withCliRuntime } from '../runtime.ts'

const core = { capabilities: [] } as const

const list = () =>
  withCliRuntime(
    ({ kernel }) =>
      Effect.gen(function* () {
        const out = yield* Output
        const runs = yield* kernel.invoke(runsList, {}).pipe(Effect.mapError(cliErrors.renderError))
        yield* render(
          runs,
          runs.length === 0
            ? out.line('no runs yet.')
            : Effect.forEach(
                runs,
                run => {
                  const waiting = run.pendingApproval === null ? '' : `\tapproval: ${run.pendingApproval.reason}`
                  return out.line(`${run.runId}\t${run.state}\t${run.kind}\t${run.threadId ?? '(no thread)'}\t${formats.isoTime(run.updatedAt)}${waiting}`)
                },
                { discard: true },
              ),
        )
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
const watch = (runId: string | undefined) =>
  withCliRuntime(
    ({ kernel }) =>
      Effect.gen(function* () {
        const out = yield* Output
        yield* kernel.stream(runsWatch, runId === undefined ? {} : { runId }).pipe(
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

/** The run commands, grouped so the module has one export. */
export const runs = { list, show, watch, approve, reject, cancel }

import { runsApprove, runsCancel, runsGet, runsList } from '@maocode/runs'
import { Effect } from 'effect'
import { cliErrors } from '../errors.ts'
import { formats } from '../format.ts'
import { Output } from '../output.ts'
import { withCliRuntime } from '../runtime.ts'

const list = () =>
  withCliRuntime(
    ({ kernel }) =>
      Effect.gen(function* () {
        const out = yield* Output
        const runs = yield* kernel.invoke(runsList, {}).pipe(Effect.mapError(cliErrors.renderError))
        if (runs.length === 0) return yield* out.line('no runs yet.')
        for (const run of runs) {
          const waiting = run.pendingApproval === null ? '' : `\tapproval: ${run.pendingApproval.reason}`
          yield* out.line(`${run.runId}\t${run.state}\t${run.kind}\t${run.threadId ?? '(no thread)'}\t${formats.isoTime(run.updatedAt)}${waiting}`)
        }
      }),
    { capabilities: [] },
  )

const show = (runId: string) =>
  withCliRuntime(
    ({ kernel }) =>
      Effect.gen(function* () {
        const out = yield* Output
        const run = yield* kernel.invoke(runsGet, { runId }).pipe(Effect.mapError(cliErrors.renderError))
        yield* out.line(yield* formats.prettyJson(run))
      }),
    { capabilities: [] },
  )

/** Every capability: answering resumes the run in this process, on the plugins it pinned (an agent turn needs the agent loop). */
const approve = (runId: string) =>
  withCliRuntime(({ kernel }) =>
    Effect.gen(function* () {
      const out = yield* Output
      const result = yield* kernel.invoke(runsApprove, { runId }).pipe(Effect.mapError(cliErrors.renderError))
      yield* out.line(`${result.recorded ? 'approved' : 'already answered'}\t${result.run.state}`)
    }),
  )

/** Every capability, like approve: cancelling a parked run settles it here. */
const cancel = (runId: string) =>
  withCliRuntime(({ kernel }) =>
    Effect.gen(function* () {
      const out = yield* Output
      const result = yield* kernel.invoke(runsCancel, { runId }).pipe(Effect.mapError(cliErrors.renderError))
      yield* out.line(`cancelled\t${result.run.state}`)
    }),
  )

/** The run commands, grouped so the module has one export. */
export const runs = { list, show, approve, cancel }

import { workspacesIntegrate, workspacesList } from '@maocode/workspace-jj/contracts'
import { Effect } from 'effect'
import { cliErrors } from '../errors.ts'
import { formats } from '../format.ts'
import { Output, render } from '../output.ts'
import { withCliRuntime } from '../runtime.ts'

const list = () =>
  withCliRuntime(
    ({ kernel }) =>
      Effect.gen(function* () {
        const out = yield* Output
        const workspaces = yield* kernel.invoke(workspacesList, {}).pipe(Effect.mapError(cliErrors.renderError))
        yield* render(
          workspaces,
          workspaces.length === 0
            ? out.line('no thread workspaces yet; `mao chat new "<text>" --workspace` creates one with its thread.')
            : Effect.forEach(workspaces, workspace => out.line(`${workspace.thread}\t${workspace.base}\t${workspace.path}`), { discard: true }),
        )
      }),
    { capabilities: ['tools', 'workspace'] },
  )

/** Rebases the thread's revisions onto its base and advances the base bookmark when the result is clean; prints the result. */
const integrate = (thread: string) =>
  withCliRuntime(
    ({ kernel }) =>
      Effect.gen(function* () {
        const out = yield* Output
        const result = yield* kernel.invoke(workspacesIntegrate, { thread }).pipe(Effect.mapError(cliErrors.renderError))
        yield* out.line(yield* formats.prettyJson(result))
        if (result.note !== null) yield* out.status(result.note)
        if (result.conflicts.length > 0)
          yield* out.status(`${result.conflicts.length} conflicted revision(s); resolve them in the workspace, then run this again.`)
      }),
    { capabilities: ['tools', 'workspace'] },
  )

/** The workspace commands, grouped so the module has one export. */
export const workspaces = { integrate, list }

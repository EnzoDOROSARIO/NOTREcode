import { workspacesIntegrate, workspacesList, workspacesRecipe } from '@maocode/workspace-jj/contracts'
import { Config, Effect, Option } from 'effect'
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

/**
 * The effective recipe of a thread's workspace (`.maocode/workspace.json` + `.worktreeinclude`): slot, ports, exported
 * environment and copied files. Without a thread (or for a thread with no workspace yet) it previews what creating one in
 * this project would do.
 */
const recipe = (thread: string | undefined) =>
  withCliRuntime(
    ({ kernel, project }) =>
      Effect.gen(function* () {
        const out = yield* Output
        const fromTurn = Option.getOrUndefined(yield* Config.option(Config.String('MAO_THREAD_ID')).pipe(Effect.orElseSucceed(() => Option.none())))
        const view = yield* kernel.invoke(workspacesRecipe, { thread: thread ?? fromTurn ?? 'preview', project }).pipe(Effect.mapError(cliErrors.renderError))
        yield* render(
          view,
          Effect.gen(function* () {
            yield* out.line(
              `${view.applied ? 'applied to' : 'preview for'} ${view.workspace ?? view.project} · slot ${view.slot} · ${view.source ?? 'no recipe file (defaults)'}`,
            )
            for (const command of view.setup) yield* out.line(`setup  ${command}`)
            for (const [name, port] of Object.entries(view.ports)) yield* out.line(`port   ${name}=${port}`)
            for (const file of view.files) yield* out.line(`copy   ${file}`)
            for (const [name, value] of Object.entries(view.environment)) yield* out.line(`env    ${name}=${value}`)
          }),
        )
      }),
    { capabilities: ['tools', 'workspace'] },
  )

/** The workspace commands, grouped so the module has one export. */
export const workspaces = { integrate, list, recipe }

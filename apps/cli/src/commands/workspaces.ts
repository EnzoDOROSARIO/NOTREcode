import { workspacesCreate, workspacesRecipe } from '@maocode/workspace-jj/contracts'
import { Config, Effect, Option } from 'effect'
import { withCaller } from '../caller.ts'
import { cliErrors } from '../errors.ts'
import { Output, render } from '../output.ts'
import { projectPath } from '../project.ts'
import type { RemoteTarget } from '../remote-flags.ts'

/**
 * The effective recipe of a thread's workspace (`.maocode/workspace.json` + `.worktreeinclude`): slot, ports, exported
 * environment and copied files. Without a thread (or for a thread with no workspace yet) it previews what creating one in
 * this project would do.
 */
const recipe = (target: RemoteTarget, thread: string | undefined) =>
  withCaller(target, { capabilities: ['tools', 'workspace'] }, caller =>
    Effect.gen(function* () {
      const out = yield* Output
      // The path travels with the call, like a plugin directory does: on another machine it must name that machine's
      // checkout of the project (the tests run both sides on one machine, so it is the same repository).
      const project = yield* projectPath.pipe(Effect.mapError(cliErrors.renderError))
      const fromTurn = Option.getOrUndefined(yield* Config.option(Config.String('MAO_THREAD_ID')).pipe(Effect.orElseSucceed(() => Option.none())))
      const view = yield* caller.invoke(workspacesRecipe, { thread: thread ?? fromTurn ?? 'preview', project })
      yield* render(
        view,
        Effect.gen(function* () {
          yield* out.line(
            `${view.applied ? 'applied to' : 'preview for'} ${view.workspace ?? view.project} · slot ${view.slot} · ${view.source ?? 'no recipe file (defaults)'}`,
          )
          for (const command of view.setup) yield* out.line(`setup  ${command}`)
          for (const [name, port] of Object.entries(view.ports)) yield* out.line(`port   ${name}=${port}`)
          for (const file of view.files) yield* out.line(`copy   ${file}`)
          for (const file of view.withheld) yield* out.line(`withheld ${file}`)
          for (const [name, value] of Object.entries(view.environment)) yield* out.line(`env    ${name}=${value}`)
          if (view.withheld.length > 0) {
            // The deny-list keeps the secrets in the project, so the line names what it matched and the two ways out:
            // the recipe's explicit opt-in, or narrowing the copy globs. Plain text, because this is CLI output, not
            // markdown; the file and the command are both copyable as printed.
            const recipeFile = view.source ?? 'a new .maocode/workspace.json'
            const kinds = 'an .env such as prod.env or .ENV, .envrc, .dev.vars, credentials, a private key'
            yield* out.status(
              `${view.withheld.length} copy matches hold a secret (${kinds}) and stayed in the project. Add "allowSecrets": true to ${recipeFile} to carry them into every new workspace, or drop the copy glob, then run mao workspaces recipe again.`,
            )
          }
        }),
      )
    }),
  )

const workspaceProfile = { capabilities: ['tools', 'workspace'] } as const

/** Creates the thread's JJ workspace beside the project, branched from `--base` (default: the plugin's base, `main`). */
const create = (target: RemoteTarget, options: { readonly thread: string; readonly base: string | undefined }) =>
  withCaller(target, workspaceProfile, caller =>
    Effect.gen(function* () {
      const out = yield* Output
      // `jj workspace add` runs where the call runs; the project path travels with it (it must exist on that machine).
      const project = yield* projectPath.pipe(Effect.mapError(cliErrors.renderError))
      const workspace = yield* caller.invoke(workspacesCreate, {
        thread: options.thread,
        project,
        ...(options.base === undefined ? {} : { base: options.base }),
      })
      yield* render(workspace, out.line(workspace.path))
      const scope = workspace.repos.length === 0 ? '' : ` (${workspace.repos.length} repositories: ${workspace.repos.map(repo => repo.name).join(', ')})`
      yield* out.status(`workspace ${workspace.name} from ${workspace.base}${scope}; \`mao workspaces remove ${options.thread} --yes\` undoes it.`)
    }),
  )

/** The workspace commands, grouped so the module has one export. */
export const workspaces = { create, recipe }

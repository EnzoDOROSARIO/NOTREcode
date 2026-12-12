import { Caller, type CallerShape, defineCliCommand, failure, Output, render } from '@notrecode/cli-plugin'
import { Config, Effect, Option, Path, Schema } from 'effect'
import { workspacesCreate, workspacesRecipe } from '../contracts.ts'

/**
 * The project a call acts on, or `{}` when the caller named none.
 *
 * Omitting `--project` leaves the choice to the installation that runs the call: its thread's recorded project, else its
 * own workspace root. This plugin cannot reach that here — the path is read where `workspaces.create` runs — so nothing
 * travels, and a paired server never reads this machine's directory as one of its own. An explicit `--project` names a
 * path on that same machine, which is why a relative one is refused rather than resolved against a directory the caller
 * cannot see.
 */
const projectFlag = Effect.fn('workspace project resolve')(function* (options: {
  readonly caller: CallerShape
  readonly path: Path.Path
  readonly project: string | undefined
}) {
  if (options.project === undefined) return {}
  if (!options.caller.remote) return { project: options.path.resolve(options.project) }
  if (options.path.isAbsolute(options.project)) return { project: options.project }
  return yield* failure(
    `--project ${options.project} is not an absolute path`,
    'Pass the absolute path of a project on the machine that runs the call (it is read there), or omit --project for its own default.',
    'invalid_value',
  )
})

/**
 * The effective recipe of a thread's workspace (`.notrecode/workspace.json` + `.worktreeinclude`): slot, ports, exported
 * environment and copied files. Without a thread (or for a thread with no workspace yet) it previews what creating one in
 * the project the call resolves would do.
 */
const recipe = (thread: string | undefined, project: string | undefined) =>
  Effect.gen(function* () {
    const caller = yield* Caller
    const out = yield* Output
    const path = yield* Path.Path
    const chosen = yield* projectFlag({ caller, path, project })
    const fromTurn = Option.getOrUndefined(yield* Config.option(Config.String('NOTRE_THREAD_ID')).pipe(Effect.orElseSucceed(() => Option.none())))
    // A named thread (a flag, or the turn's `NOTRE_THREAD_ID`): a preview of one that exists rather than of "preview".
    const named = thread ?? fromTurn
    const view = yield* caller.invoke(workspacesRecipe, { thread: named ?? 'preview', ...chosen })
    yield* render(
      view,
      Effect.gen(function* () {
        yield* out.line(
          `${view.applied ? 'applied to' : 'preview for'} ${view.workspace ?? view.project} · slot ${view.slot} · ${view.source ?? 'no recipe file (defaults)'}`,
        )
        // A preview of a named thread that has no workspace yet is not a dead end: the one command that creates it.
        if (view.workspace === null && named !== undefined)
          yield* out.status(`thread ${view.thread} has no workspace yet: \`notre workspaces create ${view.thread}\` creates one with this recipe.`)
        for (const command of view.setup) yield* out.line(`setup  ${command}`)
        for (const [name, port] of Object.entries(view.ports)) yield* out.line(`port   ${name}=${port}`)
        for (const file of view.files) yield* out.line(`copy   ${file}`)
        for (const file of view.withheld) yield* out.line(`withheld ${file}`)
        for (const [name, value] of Object.entries(view.environment)) yield* out.line(`env    ${name}=${value}`)
        if (view.withheld.length > 0) {
          // The deny-list keeps the secrets in the project, so the line names what it matched and the two ways out:
          // the recipe's explicit opt-in, or narrowing the copy globs. Plain text, because this is CLI output, not
          // markdown; the file and the command are both copyable as printed.
          const recipeFile = view.source ?? 'a new .notrecode/workspace.json'
          const kinds = 'an .env such as prod.env or .ENV, .envrc, .dev.vars, credentials, a private key'
          yield* out.status(
            `${view.withheld.length} copy matches hold a secret (${kinds}) and stayed in the project. Add "allowSecrets": true to ${recipeFile} to carry them into every new workspace, or drop the copy glob, then run notre workspaces recipe again.`,
          )
        }
      }),
    )
  })

/** Creates the thread's JJ workspace beside its project, branched from `--base` (default: the plugin's base, `main`). */
const create = (options: { readonly thread: string; readonly base: string | undefined; readonly project: string | undefined }) =>
  Effect.gen(function* () {
    const caller = yield* Caller
    const out = yield* Output
    const path = yield* Path.Path
    // `jj workspace add` runs where the call runs, so the project is resolved there: this command sends a path only when
    // the caller named one.
    const chosen = yield* projectFlag({ caller, path, project: options.project })
    const workspace = yield* caller.invoke(workspacesCreate, {
      thread: options.thread,
      ...chosen,
      ...(options.base === undefined ? {} : { base: options.base }),
    })
    const scope = workspace.repos.length === 0 ? '' : ` (${workspace.repos.length} repositories: ${workspace.repos.map(repo => repo.name).join(', ')})`
    // The undo line is part of the human rendering: `--json` and `--quiet` print the workspace alone.
    yield* render(
      workspace,
      out
        .line(workspace.path)
        .pipe(
          Effect.andThen(
            out.status(`workspace ${workspace.name} from ${workspace.base}${scope}; \`notre workspaces remove ${options.thread} --yes\` undoes it.`),
          ),
        ),
    )
  })

/**
 * `--project <path>`: the project on the machine that runs the call. Both commands take it from the same place, so a
 * preview and the creation it describes name one project.
 */
const projectFlagSchema = Schema.Struct({
  project: Schema.optionalKey(
    Schema.String.annotate({
      description: 'Project on the machine that runs the command (default: the thread’s project, else its workspace root).',
    }),
  ),
})

export const workspacesRecipeCommand = defineCliCommand({
  args: Schema.Struct({
    thread: Schema.optionalKey(
      Schema.String.annotate({ description: 'Thread id (default: $NOTRE_THREAD_ID; none previews a new workspace of the installation’s project).' }),
    ),
  }),
  flags: projectFlagSchema,
  run: ({ args, flags }) => recipe(args.thread, flags.project),
})

export const workspacesCreateCommand = defineCliCommand({
  args: Schema.Struct({ thread: Schema.String.annotate({ description: 'Thread id (default: $NOTRE_THREAD_ID).' }) }),
  flags: Schema.Struct({
    base: Schema.optionalKey(Schema.String.annotate({ description: 'Revision to branch from (default: the configured base, main).' })),
    ...projectFlagSchema.fields,
  }),
  env: { thread: 'NOTRE_THREAD_ID' },
  run: ({ args, flags }) => create({ thread: args.thread, base: flags.base, project: flags.project }),
})

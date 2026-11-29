import { Caller, defineCliCommand, Output, projectPath, render } from '@maocode/cli-plugin'
import { Config, Effect, Option, Schema } from 'effect'
import { workspacesCreate, workspacesRecipe } from '../contracts.ts'

/**
 * The effective recipe of a thread's workspace (`.maocode/workspace.json` + `.worktreeinclude`): slot, ports, exported
 * environment and copied files. Without a thread (or for a thread with no workspace yet) it previews what creating one in
 * this project would do.
 */
const recipe = (thread: string | undefined) =>
  Effect.gen(function* () {
    const caller = yield* Caller
    const out = yield* Output
    // The path travels with the call, like a plugin directory does: on another machine it must name that machine's
    // checkout of the project (the tests run both sides on one machine, so it is the same repository).
    const project = yield* projectPath
    const fromTurn = Option.getOrUndefined(yield* Config.option(Config.String('MAO_THREAD_ID')).pipe(Effect.orElseSucceed(() => Option.none())))
    // A named thread (a flag, or the turn's `MAO_THREAD_ID`): a preview of one that exists rather than of "preview".
    const named = thread ?? fromTurn
    const view = yield* caller.invoke(workspacesRecipe, { thread: named ?? 'preview', project })
    yield* render(
      view,
      Effect.gen(function* () {
        yield* out.line(
          `${view.applied ? 'applied to' : 'preview for'} ${view.workspace ?? view.project} · slot ${view.slot} · ${view.source ?? 'no recipe file (defaults)'}`,
        )
        // A preview of a named thread that has no workspace yet is not a dead end: the one command that creates it.
        if (view.workspace === null && named !== undefined)
          yield* out.status(`thread ${view.thread} has no workspace yet: \`mao workspaces create ${view.thread}\` creates one with this recipe.`)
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
  })

/** Creates the thread's JJ workspace beside the project, branched from `--base` (default: the plugin's base, `main`). */
const create = (options: { readonly thread: string; readonly base: string | undefined }) =>
  Effect.gen(function* () {
    const caller = yield* Caller
    const out = yield* Output
    // `jj workspace add` runs where the call runs; the project path travels with it (it must exist on that machine).
    const project = yield* projectPath
    const workspace = yield* caller.invoke(workspacesCreate, {
      thread: options.thread,
      project,
      ...(options.base === undefined ? {} : { base: options.base }),
    })
    yield* render(workspace, out.line(workspace.path))
    const scope = workspace.repos.length === 0 ? '' : ` (${workspace.repos.length} repositories: ${workspace.repos.map(repo => repo.name).join(', ')})`
    yield* out.status(`workspace ${workspace.name} from ${workspace.base}${scope}; \`mao workspaces remove ${options.thread} --yes\` undoes it.`)
  })

const noFlags = Schema.Struct({})

export const workspacesRecipeCommand = defineCliCommand({
  args: Schema.Struct({
    thread: Schema.optionalKey(Schema.String.annotate({ description: 'Thread id (default: $MAO_THREAD_ID; none previews a new workspace of this project).' })),
  }),
  flags: noFlags,
  run: ({ args }) => recipe(args.thread),
})

export const workspacesCreateCommand = defineCliCommand({
  args: Schema.Struct({ thread: Schema.String.annotate({ description: 'Thread id (default: $MAO_THREAD_ID).' }) }),
  flags: Schema.Struct({
    base: Schema.optionalKey(Schema.String.annotate({ description: 'Revision to branch from (default: the configured base, main).' })),
  }),
  env: { thread: 'MAO_THREAD_ID' },
  run: ({ args, flags }) => create({ thread: args.thread, base: flags.base }),
})

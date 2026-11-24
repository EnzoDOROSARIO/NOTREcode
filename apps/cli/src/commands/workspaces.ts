import { workspacesCreate, workspacesIntegrate, workspacesRecipe, workspacesRemove } from '@maocode/workspace-jj/contracts'
import { Config, Effect, Option } from 'effect'
import { confirm } from '../confirm.ts'
import { cliErrors } from '../errors.ts'
import { Output, render } from '../output.ts'
import { withCliRuntime } from '../runtime.ts'

/** Rebases the thread's revisions onto its base and advances the base bookmark when the result is clean; prints the result. */
const integrate = (thread: string) =>
  withCliRuntime(
    ({ kernel }) =>
      Effect.gen(function* () {
        const out = yield* Output
        const result = yield* kernel.invoke(workspacesIntegrate, { thread }).pipe(Effect.mapError(cliErrors.renderError))
        const count = result.revisions.length
        const scope = result.repos.length === 0 ? '' : ` across ${result.repos.length} repositories`
        const headline = result.baseAdvanced
          ? `integrated ${count} revision(s) of thread ${thread}${scope}: ${result.base} → ${result.revisions[0]?.changeId.slice(0, 12) ?? '?'}`
          : result.upToDate
            ? `thread ${thread}: nothing to integrate into ${result.base}${scope}`
            : `rebased ${count} revision(s) of thread ${thread} onto ${result.base}${scope}; ${result.base} was not moved`
        yield* render(
          result,
          Effect.gen(function* () {
            yield* out.line(headline)
            for (const repo of result.repos)
              yield* out.line(`${repo.name}\t${repo.vcs}\t${repo.baseAdvanced ? 'integrated' : repo.upToDate ? 'up to date' : 'not moved'}`)
            // The caller's own working copy stays where it was: say how to build on the result.
            if (result.baseAdvanced) yield* out.status(`\`jj new ${result.base}\` starts on it; \`mao workspaces remove ${thread}\` drops the workspace.`)
            if (result.note !== null) yield* out.status(result.note)
            if (result.conflicts.length > 0)
              yield* out.status(`${result.conflicts.length} conflicted revision(s); resolve them in the workspace, then run this again.`)
          }),
        )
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

const workspaceProfile = { capabilities: ['tools', 'workspace'] } as const

/** Creates the thread's JJ workspace beside the project, branched from `--base` (default: the plugin's base, `main`). */
const create = (options: { readonly thread: string; readonly base: string | undefined }) =>
  withCliRuntime(
    ({ kernel, project }) =>
      Effect.gen(function* () {
        const out = yield* Output
        const workspace = yield* kernel
          .invoke(workspacesCreate, { thread: options.thread, project, ...(options.base === undefined ? {} : { base: options.base }) })
          .pipe(Effect.mapError(cliErrors.renderError))
        yield* render(workspace, out.line(workspace.path))
        const scope = workspace.repos.length === 0 ? '' : ` (${workspace.repos.length} repositories: ${workspace.repos.map(repo => repo.name).join(', ')})`
        yield* out.status(`workspace ${workspace.name} from ${workspace.base}${scope}; \`mao workspaces remove ${options.thread} --yes\` undoes it.`)
      }),
    workspaceProfile,
  )

/**
 * Forgets the thread's JJ workspace and deletes its directory. Asks on a terminal, needs `--yes` elsewhere; the plugin
 * still refuses a workspace with unintegrated revisions unless `--force`.
 */
const remove = (options: { readonly thread: string; readonly yes: boolean; readonly force: boolean }) =>
  withCliRuntime(
    ({ kernel }) =>
      Effect.gen(function* () {
        const out = yield* Output
        const accepted = yield* confirm({
          yes: options.yes,
          question: `Forget the JJ workspace of thread ${options.thread} and delete its directory?${options.force ? ' Unintegrated changes are discarded (--force).' : ''}`,
          unattended: {
            message: `removing the workspace of ${options.thread} deletes its directory and needs confirmation`,
            hint: `Re-run with --yes; look first with \`mao workspaces status ${options.thread}\`.`,
          },
        })
        if (!accepted)
          return yield* cliErrors.failure(
            'removal cancelled; nothing changed',
            `\`mao workspaces status ${options.thread}\` shows what it holds.`,
            'not_applied',
          )
        const removed = yield* kernel
          .invoke(workspacesRemove, { thread: options.thread, confirm: true, ...(options.force ? { force: true } : {}) })
          .pipe(Effect.mapError(cliErrors.renderError))
        yield* render(removed, out.line(`removed ${removed.name}\t${removed.path}`))
        yield* out.status(`\`mao workspaces create ${options.thread}\` makes a fresh one.`)
      }),
    workspaceProfile,
  )

/** The workspace commands, grouped so the module has one export. */
export const workspaces = { create, integrate, recipe, remove }

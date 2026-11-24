import {
  type Revision,
  workspacesCreate,
  workspacesGet,
  workspacesIntegrate,
  workspacesList,
  workspacesRecipe,
  workspacesRemove,
  workspacesSnapshot,
  workspacesStatus,
} from '@maocode/workspace-jj/contracts'
import { Config, Effect, Option } from 'effect'
import { confirm } from '../confirm.ts'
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
        yield* out.status(`workspace ${workspace.name} from ${workspace.base}; \`mao workspaces remove ${options.thread} --yes\` undoes it.`)
      }),
    workspaceProfile,
  )

const revisionLine = (revision: Revision) =>
  `${revision.changeId}\t${revision.description.length === 0 ? '(no description)' : (revision.description.split('\n')[0] ?? '')}${revision.conflicted ? '\tconflicted' : ''}${revision.empty ? '\tempty' : ''}`

/** `jj status` of the thread's workspace and the revisions it holds above its base. Read-only. */
const status = (thread: string) =>
  withCliRuntime(
    ({ kernel }) =>
      Effect.gen(function* () {
        const out = yield* Output
        const result = yield* kernel.invoke(workspacesStatus, { thread }).pipe(Effect.mapError(cliErrors.renderError))
        yield* render(
          result,
          Effect.gen(function* () {
            yield* out.line(`${result.workspace.path} · base ${result.workspace.base}`)
            yield* out.write(result.status.endsWith('\n') ? result.status : `${result.status}\n`)
            if (result.revisions.length === 0) return yield* out.line('no revisions above the base.')
            yield* out.line(`revisions above ${result.workspace.base}:`)
            for (const revision of result.revisions) yield* out.line(revisionLine(revision))
          }),
        )
      }),
    workspaceProfile,
  )

/** Describes the workspace's current change and starts a new one on top: what `workspaces integrate` will land. */
const snapshot = (options: { readonly thread: string; readonly message: string }) =>
  withCliRuntime(
    ({ kernel }) =>
      Effect.gen(function* () {
        const out = yield* Output
        const result = yield* kernel
          .invoke(workspacesSnapshot, { thread: options.thread, message: options.message })
          .pipe(Effect.mapError(cliErrors.renderError))
        yield* render(result, out.line(`${result.changeId}\t${result.description}`))
      }),
    workspaceProfile,
  )

/** The workspace directory alone, so `cd "$(mao workspaces path <thread>)"` works. */
const path = (thread: string) =>
  withCliRuntime(
    ({ kernel }) =>
      Effect.gen(function* () {
        const out = yield* Output
        const workspace = yield* kernel.invoke(workspacesGet, { thread }).pipe(Effect.mapError(cliErrors.renderError))
        yield* render(workspace, out.line(workspace.path))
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
export const workspaces = { create, integrate, list, path, recipe, remove, snapshot, status }

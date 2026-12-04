import { contribute, type Contribution, CurrentInvocation, Kernel, withInvocation } from '@maocode/kernel'
import { threadsArchive, threadsCreate } from '@maocode/threads/contracts'
import { workspaceRoot } from '@maocode/tools-core/contracts'
import { Clock, Effect, Exit, type FileSystem, Option, type Path, Schema, type Types } from 'effect'
import type { SqlClient } from 'effect/sql'
import {
  type StartOptions,
  type Workspace,
  workspacesCreate,
  workspacesGet,
  workspacesStartDefault,
  workspacesStartOptions,
  workspacesStartThread,
  WorkspaceStorageFailure,
} from './contracts.ts'
import type { Git } from './git.ts'
import type { Jj } from './jj.ts'
import { resolveProject } from './project.ts'

/** A picker shows the newest bases; a repository with thousands of bookmarks is searched by typing in the terminal. */
const maxBases = 50

export interface StartDependencies {
  readonly sql: SqlClient.SqlClient
  readonly jj: Jj
  readonly git: Git
  readonly fs: FileSystem.FileSystem
  readonly path: Path.Path
  /** The plugin's base (`main`): the default when the project has it and nothing else was remembered. */
  readonly base: string
}

const lines = (text: string) =>
  text
    .split('\n')
    .map(line => line.trim())
    // A bounded output's lead line (`… (N bytes dropped)`) is no name, and a thread's own worktree branch
    // (`thread-<id>`, `workspaces.create`) is no base a person starts from.
    .filter(line => line.length > 0 && !line.startsWith('… (') && !line.startsWith('thread-'))

/**
 * t3code's run context and DSH's own workspace as operations: what a project can start from, the remembered choice per
 * project, and a thread created together with its workspace. The page's start bar reads and writes only these.
 */
const StartDefaultRow = Schema.Struct({ mode: Schema.Literals(['folder', 'workspace']), base: Schema.NullOr(Schema.String) })
const decodeStartDefaults = Schema.decodeUnknownEffect(Schema.Array(StartDefaultRow))

const storageFailure = (cause: { readonly message: string }) =>
  new WorkspaceStorageFailure({
    message: `the remembered start choice could not be read or saved: ${cause.message}`,
    hint: 'Check that the database file is writable and not held by another process, then retry.',
  })

export const startContributions = ({ sql, jj, git, fs, path, base }: StartDependencies): ReadonlyArray<Contribution> => {
  /** Where new threads in a project work, as a person last chose it (`jj_start_defaults`, migration 005). */
  const defaults = {
    find: (project: string) =>
      sql`SELECT mode, base FROM jj_start_defaults WHERE project = ${project}`.pipe(
        Effect.flatMap(decodeStartDefaults),
        Effect.mapError(storageFailure),
        Effect.map(rows => Option.fromIterable(rows)),
      ),
    save: (entry: { readonly project: string; readonly mode: 'folder' | 'workspace'; readonly base: string | null; readonly at: number }) =>
      sql`INSERT INTO jj_start_defaults (project, mode, base, updated_at) VALUES (${entry.project}, ${entry.mode}, ${entry.base}, ${entry.at})
        ON CONFLICT (project) DO UPDATE SET mode = excluded.mode, base = excluded.base, updated_at = excluded.updated_at`.pipe(
        Effect.mapError(storageFailure),
        Effect.asVoid,
      ),
  }
  /** The installation's own workspace root, asked without the thread scope, or `''` when it has none. */
  const installationRoot = Effect.gen(function* () {
    const kernel = yield* Kernel
    const invocation = yield* CurrentInvocation
    const { thread: _scoped, ...scope } = invocation.scope
    const answer = yield* kernel.invoke(workspaceRoot, {}).pipe(withInvocation({ ...invocation, scope }), Effect.exit)
    return Exit.isSuccess(answer) ? answer.value.root : ''
  })

  // A repository whose refs cannot be read still starts a workspace from the plugin's base.
  const basesOf = (vcs: 'jj' | 'git', cwd: string): Effect.Effect<ReadonlyArray<string>> =>
    vcs === 'jj'
      ? jj.text(['bookmark', 'list', '-r', `latest(bookmarks(), ${maxBases})`, '--sort', 'committer-date-', '-T', 'if(!remote, name ++ "\\n")'], { cwd }).pipe(
          Effect.map(lines),
          Effect.orElseSucceed(() => []),
        )
      : git.text(['for-each-ref', '--sort=-committerdate', `--count=${maxBases}`, '--format=%(refname:short)', 'refs/heads'], { cwd }).pipe(
          Effect.map(lines),
          Effect.orElseSucceed(() => []),
        )

  const optionsOf = (requested: string | undefined): Effect.Effect<StartOptions, WorkspaceStorageFailure, Kernel> =>
    Effect.gen(function* () {
      const project = requested === undefined ? yield* installationRoot : path.resolve(requested)
      const none: StartOptions = { project, vcs: null, bases: [], base: '', mode: 'folder' }
      if (project === '') return none
      const resolved = yield* Effect.option(resolveProject({ fs, path }, project))
      if (Option.isNone(resolved)) return none
      const first = resolved.value.repos[0]
      if (first === undefined) return none
      const vcs = resolved.value.kind === 'multi' ? 'multi' : first.vcs
      const listed = yield* basesOf(first.vcs, first.project)
      const remembered = yield* defaults.find(project)
      const rememberedBase = Option.flatMapNullishOr(remembered, entry => entry.base)
      const preferred = Option.getOrUndefined(rememberedBase) ?? (listed.includes(base) || listed.length === 0 ? base : listed[0])
      const fallback = preferred ?? base
      return {
        project,
        vcs,
        bases: [fallback, ...listed.filter(name => name !== fallback)],
        base: fallback,
        mode: Option.match(remembered, { onNone: () => 'folder' as const, onSome: entry => entry.mode }),
      }
    })

  /** A half-started thread is archived again, so nobody works in the project checkout believing it is isolated. */
  const compensate = <E>(thread: string, error: E) =>
    Effect.gen(function* () {
      const kernel = yield* Kernel
      yield* kernel.invoke(threadsArchive, { thread }).pipe(Effect.ignore)
      return yield* Effect.fail(error)
    })

  return [
    contribute(workspacesStartOptions).impl({
      name: 'start-options',
      strength: 'default',
      run: input => optionsOf(input.project),
    }),
    contribute(workspacesStartDefault).impl({
      name: 'start-default',
      strength: 'default',
      run: input =>
        Effect.gen(function* () {
          const project = path.resolve(input.project)
          const chosen = input.base ?? null
          yield* defaults.save({ project, mode: input.mode, base: chosen, at: yield* Clock.currentTimeMillis })
          return { project, mode: input.mode, base: chosen }
        }),
    }),
    contribute(workspacesStartThread).impl({
      name: 'start-thread',
      strength: 'default',
      run: input =>
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const thread = yield* kernel.invoke(
            threadsCreate,
            input.project === undefined ? { title: input.title } : { title: input.title, project: input.project },
          )
          const request: Types.Mutable<typeof workspacesCreate.input.Type> = { thread: thread.id }
          if (input.project !== undefined) request.project = input.project
          if (input.base !== undefined) request.base = input.base
          // An installation that gives every thread its own workspace already made one in `threads.create`.
          const workspace: Workspace = yield* kernel.invoke(workspacesCreate, request).pipe(
            Effect.catchTag('WorkspaceExists', () =>
              kernel
                .invoke(workspacesGet, { thread: thread.id })
                .pipe(
                  Effect.catchTag('WorkspaceNotFound', error =>
                    Effect.fail(new WorkspaceStorageFailure({ message: `the thread's workspace could not be read back: ${error._tag}`, hint: error.hint })),
                  ),
                ),
            ),
            Effect.catch(error => compensate(thread.id, error)),
          )
          return { thread, workspace }
        }).pipe(Effect.withSpan('workspace start-thread')),
    }),
  ]
}

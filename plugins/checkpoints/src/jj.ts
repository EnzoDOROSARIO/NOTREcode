import { Effect } from 'effect'
import { CheckpointRepoFailed, type FileChange } from './contracts.ts'

export interface JjOptions {
  /** The executable; `jj` on `PATH` by default. */
  readonly command?: string
  /** Extra environment on top of the host's, for example `JJ_USER` / `JJ_EMAIL` on a machine without a JJ identity. */
  readonly environment?: Readonly<Record<string, string | undefined>>
  /** How long a caller waits, default 60 s; past it a read is killed and a write is left to finish. */
  readonly timeoutMs?: number
}

interface JjCheckpointState {
  /** `jj op log -n1 --no-graph -T id`: the operation the checkpoint was taken at. */
  readonly operationId: string
  /** The working-copy change id: stable across rewrites, useful to name the revision. */
  readonly changeId: string
  /** The working-copy commit id: the immutable content `checkpoints.rewind` restores. */
  readonly commitId: string
}

export interface Jj {
  readonly state: (cwd: string) => Effect.Effect<JjCheckpointState, CheckpointRepoFailed>
  /** Files that differ from `fromCommit` in the working copy, with how they changed. */
  readonly diff: (cwd: string, fromCommit: string) => Effect.Effect<ReadonlyArray<FileChange>, CheckpointRepoFailed>
  /** The unified (`--git`) patch from `fromCommit` to the working copy, bounded by the runner's output cap. */
  readonly patch: (cwd: string, fromCommit: string) => Effect.Effect<string, CheckpointRepoFailed>
  /** Restores every path of the working copy to `commit` (JJ keeps the old commits, so this is exact). */
  readonly restore: (cwd: string, commit: string) => Effect.Effect<void, CheckpointRepoFailed>
  /** Whether the working copy holds a conflict after a restore. */
  readonly conflicted: (cwd: string) => Effect.Effect<boolean, CheckpointRepoFailed>
}

// `--summary` prints one line per file: the letter for the change, a space, then the path.
const parseSummary = (output: string): ReadonlyArray<FileChange> =>
  output
    .split('\n')
    .map(line => line.trimEnd())
    .filter(line => line.length > 2)
    .flatMap((line): ReadonlyArray<FileChange> => {
      const letter = line.slice(0, 1)
      const path = line.slice(2)
      if (letter === 'A') return [{ path, change: 'added' }]
      if (letter === 'D') return [{ path, change: 'removed' }]
      if (letter === 'M' || letter === 'R' || letter === 'C') return [{ path, change: 'modified' }]
      return []
    })

/**
 * Checkpoints read JJ through `@notrecode/workspace`'s runner: one argv builder for both plugins, so `--no-pager
 * --color=never` and `--ignore-working-copy` are decided in one place instead of two that can drift. What stays here is
 * this plugin's own error type and the two reads a checkpoint makes.
 */
export const makeJj = Effect.fn('jj make')(function* (options: JjOptions = {}) {
  // Loaded on first use: the runtime declares this entry, and a boot that never takes a checkpoint keeps workspace
  // out of its module graph.
  const { makeJj: makeJjRunner } = yield* Effect.promise(() => import('@notrecode/workspace/jj'))
  // The same defaults the plugin documents: `jj` on PATH, the host environment, a 60 s timeout.
  const runner = yield* makeJjRunner({ command: options.command ?? 'jj', environment: options.environment ?? {}, timeoutMs: options.timeoutMs ?? 60_000 })
  const failureOf = (error: { readonly command: string; readonly exitCode: number; readonly stderr: string; readonly hint: string }) =>
    new CheckpointRepoFailed({ command: error.command, exitCode: error.exitCode, stderr: error.stderr, hint: error.hint })
  const text = (args: ReadonlyArray<string>, cwd: string, ignoreWorkingCopy = false) =>
    runner.text(args, { cwd, ignoreWorkingCopy }).pipe(Effect.mapError(failureOf))
  const revset = (template: string, cwd: string, rev: string, ignoreWorkingCopy = false) =>
    text(['log', '--no-graph', '-r', rev, '-T', template], cwd, ignoreWorkingCopy)

  return {
    // Two commands, one operation: `op log` records the working copy first (that snapshot is the operation a checkpoint
    // names), then one template reads both ids from it. Three commands read one line each before this.
    state: (cwd: string) =>
      Effect.gen(function* () {
        const operationId = yield* text(['op', 'log', '-n1', '--no-graph', '-T', 'id'], cwd)
        const ids = yield* revset(String.raw`change_id ++ "\t" ++ commit_id`, cwd, '@', true)

        const [changeId = '', commitId = ''] = ids.split('\t')
        return { operationId, changeId, commitId }
      }),
    diff: (cwd: string, fromCommit: string) => Effect.map(text(['diff', '--from', fromCommit, '--to', '@', '--summary'], cwd), parseSummary),
    patch: (cwd: string, fromCommit: string) =>
      runner.text(['diff', '--git', '--from', fromCommit, '--to', '@'], { cwd, whenCut: 'tail' }).pipe(Effect.mapError(failureOf)),
    restore: (cwd: string, commit: string) => Effect.asVoid(text(['restore', '--from', commit], cwd)),
    conflicted: (cwd: string) => Effect.map(revset('if(conflict, "conflict", "clear")', cwd, '@'), value => value === 'conflict'),
  } satisfies Jj
})

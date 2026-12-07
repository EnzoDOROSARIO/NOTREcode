import { boundedOutput } from '@maocode/kernel/bounded-output'
import { Duration, Effect, Option, type PlatformError } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { CheckpointRepoFailed, type FileChange } from './contracts.ts'

/** JJ can print a lot for a large repository; a checkpoint only needs metadata and a summary. */
const output = boundedOutput({ maxBytes: 64 * 1024 })

/**
 * Every call carries these: JJ pages and colors when it thinks it writes to a terminal, and this module parses most of what
 * it prints. The reads that follow a capture's own snapshot add `--ignore-working-copy`, so a checkpoint does not write a
 * second operation just to read what the first one recorded.
 */
const globalArgs = ['--no-pager', '--color=never']

interface JjRunOptions {
  /** Reads JJ's last snapshot (`--ignore-working-copy`): for the reads that follow a snapshot this call already took. */
  readonly ignoreWorkingCopy?: boolean
}

interface JjResult {
  readonly stdout: string
  readonly stderr: string
  readonly exitCode: number
}

export interface JjOptions {
  /** The executable; `jj` on `PATH` by default. */
  readonly command?: string
  /** Extra environment on top of the host's, for example `JJ_USER` / `JJ_EMAIL` on a machine without a JJ identity. */
  readonly environment?: Readonly<Record<string, string | undefined>>
  /** A command still running after this long is killed; default 60 s. */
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

/**
 * Runs the installed `jj` through Effect's `ChildProcess` (never a shell), so revsets and change ids are passed
 * verbatim. Ported from `@maocode/workspace-jj`'s adapter: the package does not export it, and checkpoints needs its own
 * timeout and error type.
 */
export const makeJj = (options: JjOptions = {}) =>
  Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
    const command = options.command ?? 'jj'
    const timeoutMs = options.timeoutMs ?? 60_000
    // The host environment plus these overrides; an `undefined` value removes a host variable.
    const env = options.environment ?? {}
    const commandLine = (args: ReadonlyArray<string>) => [command, ...args].join(' ')
    /** JJ's global flags first; `ignoreWorkingCopy` keeps the repository's operation log untouched. */
    const argv = (args: ReadonlyArray<string>, runOptions: JjRunOptions = {}) =>
      runOptions.ignoreWorkingCopy === true ? [...globalArgs, '--ignore-working-copy', ...args] : [...globalArgs, ...args]

    const failure = (args: ReadonlyArray<string>, exitCode: number, stderr: string, hint: string) =>
      new CheckpointRepoFailed({ command: commandLine(args), exitCode, stderr, hint })

    const run = (args: ReadonlyArray<string>, cwd: string, runOptions: JjRunOptions = {}): Effect.Effect<JjResult, CheckpointRepoFailed> =>
      Effect.scoped(
        Effect.gen(function* () {
          const handle = yield* spawner.spawn(
            ChildProcess.make(command, argv(args, runOptions), { cwd, env, extendEnv: true, stdin: 'ignore', forceKillAfter: '1 second' }),
          )
          return yield* Effect.all([handle.exitCode, output.capture(handle.stdout), output.capture(handle.stderr)], { concurrency: 'unbounded' }).pipe(
            Effect.map(([exitCode, stdout, stderr]): JjResult => ({ stdout, stderr, exitCode: Number(exitCode) })),
          )
        }),
      ).pipe(
        Effect.mapError((error: PlatformError.PlatformError) =>
          failure(args, -1, error.message, 'Check that `jj` is installed (`jj --version`) and that the workspace directory exists.'),
        ),
        Effect.timeoutOption(Duration.millis(timeoutMs)),
        Effect.flatMap(
          Option.match({
            onNone: () =>
              Effect.fail(
                failure(
                  args,
                  -1,
                  '',
                  `JJ did not finish within ${timeoutMs} ms; raise the plugin's \`timeoutMs\` or run the command in a terminal to see what it waits on.`,
                ),
              ),
            onSome: Effect.succeed,
          }),
        ),
        Effect.withSpan(`checkpoints jj ${args[0] ?? 'run'}`, { attributes: { cwd } }),
      )

    const text = (args: ReadonlyArray<string>, cwd: string, runOptions: JjRunOptions = {}) =>
      Effect.flatMap(run(args, cwd, runOptions), result =>
        result.exitCode === 0
          ? Effect.succeed(result.stdout.trim())
          : Effect.fail(
              failure(
                args,
                result.exitCode,
                result.stderr,
                'The repository or revision may need a fetch, a bookmark or a conflict resolution first; run the command in a terminal for the full output.',
              ),
            ),
      )

    const revset = (template: string, cwd: string, rev: string, runOptions: JjRunOptions = {}) =>
      text(['log', '--no-graph', '-r', rev, '-T', template], cwd, runOptions)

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

    return {
      // Two commands, one operation: `op log` records the working copy first (that snapshot is the operation a checkpoint
      // names), then one template reads both ids from it. Three commands read one line each before this.
      state: (cwd: string) =>
        Effect.gen(function* () {
          const operationId = yield* text(['op', 'log', '-n1', '--no-graph', '-T', 'id'], cwd)
          const ids = yield* revset(String.raw`change_id ++ "\t" ++ commit_id`, cwd, '@', { ignoreWorkingCopy: true })
          const [changeId = '', commitId = ''] = ids.split('\t')
          return { operationId, changeId, commitId }
        }),
      diff: (cwd: string, fromCommit: string) => Effect.map(text(['diff', '--from', fromCommit, '--to', '@', '--summary'], cwd), parseSummary),
      patch: (cwd: string, fromCommit: string) => text(['diff', '--git', '--from', fromCommit, '--to', '@'], cwd),
      restore: (cwd: string, commit: string) => Effect.asVoid(text(['restore', '--from', commit], cwd)),
      conflicted: (cwd: string) => Effect.map(revset('if(conflict, "conflict", "clear")', cwd, '@'), value => value === 'conflict'),
    } satisfies Jj
  })

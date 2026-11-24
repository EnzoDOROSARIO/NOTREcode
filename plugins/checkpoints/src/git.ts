import { type PlatformError, Duration, Effect, Option, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { CheckpointRepoFailed, type FileChange } from './contracts.ts'

/** A checkpoint only needs metadata and a summary: keep the output bounded like the jj adapter does. */
const maxOutputBytes = 64 * 1024

const decoder = new TextDecoder()

const decode = (chunks: ReadonlyArray<Uint8Array>): string => {
  const total = chunks.reduce((size, chunk) => size + chunk.length, 0)
  const bytes = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    bytes.set(chunk, offset)
    offset += chunk.length
  }
  const text = decoder.decode(bytes)
  if (bytes.length <= maxOutputBytes) return text
  return `… (${bytes.length - maxOutputBytes} bytes dropped)\n${decoder.decode(bytes.subarray(bytes.length - maxOutputBytes)).replace(/^\uFFFD+/u, '')}`
}

const capture = (stream: Stream.Stream<Uint8Array, PlatformError.PlatformError>) =>
  Stream.runFold(
    stream,
    (): Array<Uint8Array> => [],
    (chunks, chunk) => [...chunks, chunk],
  ).pipe(Effect.map(decode))

interface GitResult {
  readonly stdout: string
  readonly stderr: string
  readonly exitCode: number
}

export interface GitOptions {
  /** The executable; `git` on `PATH` by default. */
  readonly command?: string
  /** Extra environment on top of the host's, for example `GIT_AUTHOR_NAME` / `GIT_AUTHOR_EMAIL`. */
  readonly environment?: Readonly<Record<string, string | undefined>>
  /** A command still running after this long is killed; default 60 s. */
  readonly timeoutMs?: number
}

export interface GitCheckpointState {
  /** Git has no operation log: null, kept so the checkpoint row has the same shape as the jj one. */
  readonly operationId: null
  /** A commit hash is Git's stable name for one revision. */
  readonly changeId: string
  /** The commit id `checkpoints.rewind` restores the working tree from. */
  readonly commitId: string
}

export interface Git {
  readonly state: (cwd: string) => Effect.Effect<GitCheckpointState, CheckpointRepoFailed>
  /** Files that differ from `fromCommit` in the working copy, untracked and deleted ones included. */
  readonly diff: (cwd: string, fromCommit: string) => Effect.Effect<ReadonlyArray<FileChange>, CheckpointRepoFailed>
  /** Puts every tracked file back at `commit` and removes files that appeared after it. */
  readonly restore: (cwd: string, commit: string) => Effect.Effect<void, CheckpointRepoFailed>
  /** Whether the working copy holds an unresolved merge or rebase. */
  readonly conflicted: (cwd: string) => Effect.Effect<boolean, CheckpointRepoFailed>
}

/** `git status --porcelain` lines as changes: `??` is a new file, `D` a deletion, everything else a modification. */
export const parseStatus = (output: string): ReadonlyArray<FileChange> =>
  output
    .split('\n')
    .map(line => line.trimEnd())
    .filter(line => line.length > 2)
    .map((line): FileChange => {
      const code = line.slice(0, 2)
      const path = line.slice(3).includes(' -> ') ? (line.split(' -> ').at(-1) ?? line.slice(3)) : line.slice(3)
      if (code === '??' || code.includes('A')) return { path, change: 'added' }
      if (code.includes('D')) return { path, change: 'removed' }
      return { path, change: 'modified' }
    })

/**
 * Runs the installed `git` through Effect's `ChildProcess` (never a shell), with bounded output and a timeout.
 * Ported in shape from this plugin's jj adapter: it needs its own error type and timeout, and the package boundary
 * keeps it here rather than importing @maocode/workspace-jj's implementation.
 */
export const makeGit = (options: GitOptions = {}) =>
  Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
    const command = options.command ?? 'git'
    const timeoutMs = options.timeoutMs ?? 60_000
    const env = options.environment ?? {}
    const commandLine = (args: ReadonlyArray<string>) => [command, ...args].join(' ')

    const failure = (args: ReadonlyArray<string>, exitCode: number, stderr: string, hint: string) =>
      new CheckpointRepoFailed({ command: commandLine(args), exitCode, stderr, hint })

    const run = (args: ReadonlyArray<string>, cwd: string): Effect.Effect<GitResult, CheckpointRepoFailed> =>
      Effect.scoped(
        Effect.gen(function* () {
          const handle = yield* spawner.spawn(ChildProcess.make(command, args, { cwd, env, extendEnv: true, stdin: 'ignore', forceKillAfter: '1 second' }))
          return yield* Effect.all([handle.exitCode, capture(handle.stdout), capture(handle.stderr)], { concurrency: 'unbounded' }).pipe(
            Effect.map(([exitCode, stdout, stderr]): GitResult => ({ stdout, stderr, exitCode: Number(exitCode) })),
          )
        }),
      ).pipe(
        Effect.mapError((error: PlatformError.PlatformError) =>
          failure(args, -1, error.message, 'Check that `git` is installed (`git --version`) and that the repository directory exists.'),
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
                  `Git did not finish within ${timeoutMs} ms; raise the plugin's \`timeoutMs\` or run the command in a terminal to see what it waits on.`,
                ),
              ),
            onSome: Effect.succeed,
          }),
        ),
        Effect.withSpan(`checkpoints git ${args[0] ?? 'run'}`, { attributes: { cwd } }),
      )

    const text = (args: ReadonlyArray<string>, cwd: string) =>
      Effect.flatMap(run(args, cwd), result =>
        result.exitCode === 0
          ? Effect.succeed(result.stdout.trim())
          : Effect.fail(
              failure(
                args,
                result.exitCode,
                result.stderr,
                'The repository may need a commit, or the directory may not be a working tree; run the command in a terminal for the full output.',
              ),
            ),
      )

    const status = (cwd: string) => text(['status', '--porcelain'], cwd)

    return {
      state: (cwd: string) =>
        Effect.gen(function* () {
          const commitId = yield* text(['rev-parse', 'HEAD'], cwd)
          return { operationId: null, changeId: commitId, commitId } satisfies GitCheckpointState
        }),
      diff: (cwd: string, fromCommit: string) =>
        Effect.gen(function* () {
          // `git diff <commit>` covers commits made since the checkpoint plus the working-copy edits of tracked files;
          // untracked files are listed separately because a diff never shows them.
          const tracked = yield* text(['diff', '--name-status', fromCommit, '--'], cwd)
          const changes: Array<FileChange> = tracked
            .split('\n')
            .map(line => line.trimEnd())
            .filter(line => line.length > 1)
            .map(line => {
              const [code = 'M', ...rest] = line.split('\t')
              const path = rest.at(-1) ?? ''
              return { path, change: code.startsWith('A') ? 'added' : code.startsWith('D') ? 'removed' : 'modified' } satisfies FileChange
            })
          const untracked = yield* text(['ls-files', '--others', '--exclude-standard'], cwd)
          for (const path of untracked
            .split('\n')
            .map(entry => entry.trim())
            .filter(entry => entry.length > 0))
            changes.push({ path, change: 'added' })
          return changes.sort((left, right) => left.path.localeCompare(right.path))
        }),
      restore: (cwd: string, commit: string) =>
        Effect.asVoid(
          Effect.gen(function* () {
            yield* text(['reset', '--hard', commit], cwd)
            // Untracked files appeared after the checkpoint, so the tree it recorded did not have them. Ignored files stay:
            // they are not part of the snapshot either.
            yield* text(['clean', '-fdq'], cwd)
          }),
        ),
      conflicted: (cwd: string) => Effect.map(status(cwd), output => /^(UU|AA|DD|AU|UA|DU|UD) /mu.test(output)),
    } satisfies Git
  })

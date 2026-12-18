import { Effect, Option, Runtime, Schema, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'

/** One process run in the gated clone: its stdout when it exits 0, none when it fails or cannot start. */
const runProcess = (input: {
  readonly command: string
  readonly args: ReadonlyArray<string>
  readonly cwd?: string | undefined
  readonly stdin?: string | undefined
}) =>
  Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
    const stdin = input.stdin === undefined ? 'ignore' : Stream.make(new TextEncoder().encode(input.stdin))
    const handle = yield* spawner.spawn(
      ChildProcess.make(input.command, input.args, { ...(input.cwd === undefined ? {} : { cwd: input.cwd }), stdin, stderr: 'ignore' }),
    )
    const text = yield* Stream.mkString(Stream.decodeText(handle.stdout))
    if ((yield* handle.exitCode) !== 0) return Option.none<string>()

    return Option.some(text)
  }).pipe(
    Effect.scoped,
    Effect.orElseSucceed(() => Option.none<string>()),
  )

const gitRaw = (input: { readonly work: string; readonly args: ReadonlyArray<string>; readonly stdin?: string }) =>
  runProcess({ command: 'git', args: ['-C', input.work, ...input.args], stdin: input.stdin })

const git = (work: string, args: ReadonlyArray<string>) => gitRaw({ work, args }).pipe(Effect.map(Option.map(text => text.trim())))

class LanderGitFailed extends Schema.TaggedError<LanderGitFailed>()('LanderGitFailed', { args: Schema.String, hint: Schema.String }) {
  override readonly [Runtime.errorExitCode] = 1
}

const gitOrFail = (input: { readonly work: string; readonly args: ReadonlyArray<string>; readonly stdin?: string }) =>
  gitRaw(input).pipe(
    Effect.flatMap(result =>
      Option.match(result, {
        onNone: () => Effect.fail(new LanderGitFailed({ args: input.args.join(' '), hint: 'Check the gated clone: this git command failed there.' })),
        onSome: Effect.succeed,
      }),
    ),
  )

export const LanderGit = { runProcess, gitRaw, git, gitOrFail } as const

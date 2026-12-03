import { Duration, Effect, Schema } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { Bytes } from './bytes.ts'

/** Decoder budgets shared by every ffmpeg pass in this plugin. Ported from `@dshfiles/tweet-context` (MIT). */
const FfmpegLimits = {
  timeout: Duration.seconds(30),
  maxAllocBytes: 128_000_000,
  maxPixels: 16_000_000,
  maxStderrBytes: 64_000,
} as const

/** What to do when ffmpeg cannot be started: install it, or point the plugin at a command that runs it. */
export const ffmpegMissingHint =
  'Install ffmpeg on the server (`brew install ffmpeg`, `apt install ffmpeg`), or run it through Nix with `mao config set tweet-context.ffmpeg \'["comma","ffmpeg"]\'`, then retry.'

/** Why one ffmpeg run produced nothing usable; callers map it to their own user-facing reason. */
export class FfmpegFailed extends Schema.TaggedError<FfmpegFailed>()('FfmpegFailed', {
  reason: Schema.Literals(['missing', 'exit', 'output-limit', 'timeout', 'spawn']),
  /** Bounded diagnostics of a run that exited non-zero, for callers that classify the refusal. */
  stderr: Schema.optionalKey(Schema.String),
}) {}

interface FfmpegRun {
  readonly args: ReadonlyArray<string>
  readonly maxOutputBytes: number
}

interface FfmpegResult {
  readonly stdout: Uint8Array
  /** Bounded diagnostics; empty unless the arguments raise the log level. */
  readonly stderr: string
}

/**
 * Input arguments for a local file only: no stdin, one thread, the pixel and allocation budgets, the `file` protocol
 * alone (no network input), and an input seek when the window starts after zero.
 */
export const boundedInputArgs = (input: { readonly inputPath: string; readonly startSeconds: number; readonly logLevel?: 'error' | 'info' }) => [
  '-nostdin',
  '-hide_banner',
  '-loglevel',
  input.logLevel ?? 'error',
  '-threads',
  '1',
  '-max_alloc',
  String(FfmpegLimits.maxAllocBytes),
  '-max_pixels',
  String(FfmpegLimits.maxPixels),
  '-protocol_whitelist',
  'file',
  ...(input.startSeconds > 0 ? ['-ss', String(input.startSeconds)] : []),
  '-i',
  input.inputPath,
]

export type RunFfmpeg = (input: FfmpegRun) => Effect.Effect<FfmpegResult, FfmpegFailed>

/** One bounded ffmpeg process: a 30 s deadline, capped stdout and stderr, and a missing binary kept distinct from a failed run. */
export const makeFfmpeg = Effect.fn('tweet context make ffmpeg')(function* (command: readonly [string, ...Array<string>]) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
  const [executable, ...leading] = command
  const run: RunFfmpeg = input =>
    Effect.gen(function* () {
      const handle = yield* spawner.spawn(ChildProcess.make(executable, [...leading, ...input.args], { stdin: 'ignore', forceKillAfter: Duration.seconds(1) }))
      const [stdout, stderr, exitCode] = yield* Effect.all(
        [
          Bytes.bounded({ stream: handle.stdout, maxBytes: input.maxOutputBytes, onOverflow: () => new FfmpegFailed({ reason: 'output-limit' }) }),
          Bytes.truncatedText(handle.stderr, FfmpegLimits.maxStderrBytes),
          handle.exitCode,
        ],
        { concurrency: 'unbounded' },
      )
      yield* Effect.annotateCurrentSpan({ 'ffmpeg.exit_code': exitCode })
      if (exitCode !== 0) return yield* new FfmpegFailed({ reason: 'exit', stderr })
      return { stdout, stderr }
    }).pipe(
      Effect.scoped,
      Effect.catchTag('PlatformError', cause => Effect.fail(new FfmpegFailed({ reason: cause.reason._tag === 'NotFound' ? 'missing' : 'spawn' }))),
      Effect.timeoutOrElse({ duration: FfmpegLimits.timeout, orElse: () => Effect.fail(new FfmpegFailed({ reason: 'timeout' })) }),
    )
  return run
})

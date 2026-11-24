import { Context, Effect, Layer, Ref, Stdio, Stream } from 'effect'
import { CliSettings } from './settings.ts'

/** Where a command writes. A service so tests collect the text instead of the process streams. */
export interface OutputShape {
  /** Writes raw text to stdout (streamed model deltas depend on this: no newline is added). */
  readonly write: (text: string) => Effect.Effect<void>
  readonly line: (text?: string) => Effect.Effect<void>
  /** A diagnostic line on stderr: run lifecycle, tool calls, progress. stdout carries the result only. */
  readonly status: (text?: string) => Effect.Effect<void>
  /** Raw text to stderr (the REPL's prompt and approval card, which must never mix into piped results). */
  readonly diagnostic: (text: string) => Effect.Effect<void>
}

export class Output extends Context.Service<Output, OutputShape>()('maocode/cli/Output') {}

const makeOutput = (write: (text: string) => Effect.Effect<void>, diagnostic: (text: string) => Effect.Effect<void>): OutputShape => ({
  write,
  line: text => write(text === undefined ? '\n' : `${text}\n`),
  status: text => diagnostic(text === undefined ? '\n' : `${text}\n`),
  diagnostic,
})

/** The real stdout sink. One sink for the process: `endOnDone` stays false, so a write never closes stdout. */
export const stdioOutput: Layer.Layer<Output, never, Stdio.Stdio> = Layer.effect(
  Output,
  Effect.gen(function* () {
    const stdio = yield* Stdio.Stdio
    const stdout = stdio.stdout()
    const stderr = stdio.stderr()
    const push = (sink: typeof stdout, text: string) => (text.length === 0 ? Effect.void : Stream.run(Stream.make(text), sink).pipe(Effect.orDie))
    return makeOutput(
      text => push(stdout, text),
      text => push(stderr, text),
    )
  }),
)

export interface BufferedOutput {
  readonly layer: Layer.Layer<Output>
  /** stdout and stderr interleaved in write order: the command's whole transcript. */
  readonly text: Effect.Effect<string>
  readonly stdout: Effect.Effect<string>
  readonly stderr: Effect.Effect<string>
}

/** Test output: collects every write, in order, and each stream on its own. */
export const bufferedOutput = Effect.gen(function* () {
  const chunks = yield* Ref.make<ReadonlyArray<{ readonly stream: 'stdout' | 'stderr'; readonly text: string }>>([])
  const push = (stream: 'stdout' | 'stderr') => (text: string) => Ref.update(chunks, current => [...current, { stream, text }])
  const joined = (stream?: 'stdout' | 'stderr') =>
    Effect.map(Ref.get(chunks), parts =>
      parts
        .filter(part => stream === undefined || part.stream === stream)
        .map(part => part.text)
        .join(''),
    )
  return {
    layer: Layer.succeed(Output, makeOutput(push('stdout'), push('stderr'))),
    text: joined(),
    stdout: joined('stdout'),
    stderr: joined('stderr'),
  } satisfies BufferedOutput
})

/** Pretty JSON for unary results; operation outputs are already JSON-encodable (the kernel encoded them). */
const prettyJson = (value: unknown) => JSON.stringify(value, null, 2)

/**
 * Prints a unary result: with `--json` the bare value (what `jq` sees is the operation's contract, no wrapper);
 * otherwise the command's human rendering, which `--quiet` suppresses.
 */
export const render = <E, R>(value: unknown, human: Effect.Effect<void, E, R>): Effect.Effect<void, E, R | Output> =>
  Effect.gen(function* () {
    const settings = yield* CliSettings
    const out = yield* Output
    if (settings.json) return yield* out.line(prettyJson(value))
    if (settings.quiet) return
    return yield* human
  })

/** One stream element: a compact JSON line with `--json` (JSONL), the human rendering otherwise. */
export const renderElement = <E, R>(value: unknown, human: Effect.Effect<void, E, R>): Effect.Effect<void, E, R | Output> =>
  Effect.gen(function* () {
    const settings = yield* CliSettings
    const out = yield* Output
    if (settings.json) return yield* out.line(JSON.stringify(value))
    return yield* human
  })

import { Context, Effect, Layer, Ref, Stdio, Stream } from 'effect'

/** Where a command writes. A service so tests collect the text instead of the process streams. */
export interface OutputShape {
  /** Writes raw text to stdout (streamed model deltas depend on this: no newline is added). */
  readonly write: (text: string) => Effect.Effect<void>
  readonly line: (text?: string) => Effect.Effect<void>
  /** A diagnostic line on stderr: run lifecycle, tool calls, progress. stdout carries the result only. */
  readonly status: (text?: string) => Effect.Effect<void>
}

export class Output extends Context.Service<Output, OutputShape>()('maocode/cli/Output') {}

export const makeOutput = (write: (text: string) => Effect.Effect<void>, diagnostic: (text: string) => Effect.Effect<void>): OutputShape => ({
  write,
  line: text => write(text === undefined ? '\n' : `${text}\n`),
  status: text => diagnostic(text === undefined ? '\n' : `${text}\n`),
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
  readonly text: Effect.Effect<string>
}

/** Test output: collects every write in one string, in order. */
export const bufferedOutput = Effect.gen(function* () {
  const chunks = yield* Ref.make<ReadonlyArray<string>>([])
  const push = (text: string) => Ref.update(chunks, current => [...current, text])
  return {
    // stdout and stderr share one buffer in tests: a command's whole transcript, in order.
    layer: Layer.succeed(Output, makeOutput(push, push)),
    text: Effect.map(Ref.get(chunks), parts => parts.join('')),
  } satisfies BufferedOutput
})

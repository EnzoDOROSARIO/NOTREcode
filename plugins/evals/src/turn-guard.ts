import { Duration, Effect, Option, Schema, Stream } from 'effect'

/** Micro-dollars per million input and output tokens: the configuration's API-equivalent price. */
export interface TurnPrice {
  readonly inputPerMillion: number
  readonly outputPerMillion: number
}

/** Why the runner stopped a turn before it ended on its own. */
export type TurnStop = 'budget' | 'timeout'

/**
 * The `notre -p --output-format stream-json` lines that carry what the agent wrote: a text delta, and a tool call's input
 * (a CLI agent's file writes and commands are output tokens too, and they stream even when its prose does not).
 */
const StreamLine = Schema.fromJsonString(
  Schema.Struct({ type: Schema.String, text: Schema.optionalKey(Schema.String), input: Schema.optionalKey(Schema.Json) }),
)
const decodeLine = Schema.decodeUnknownOption(StreamLine)

const outputCharsOf = (line: string): number =>
  Option.match(decodeLine(line), {
    onNone: () => 0,
    onSome: event => {
      if (event.type === 'delta') return event.text?.length ?? 0
      if (event.type === 'tool_call' && event.input !== undefined) return JSON.stringify(event.input).length
      return 0
    },
  })

/** About four characters a token, the same rough rate a task's token guess is written in. */
const tokensOf = (chars: number) => Math.ceil(chars / 4)

const microsOf = (tokens: number, perMillion: number) => Math.ceil((tokens * perMillion) / 1_000_000)

/** What the prompt costs before the agent writes anything: the spend a turn starts with. */
export const promptMicros = (prompt: string, price: TurnPrice) => microsOf(tokensOf(prompt.length), price.inputPerMillion)

/**
 * Reads one turn's stream-json lines and stops reading as soon as the output they carry, priced at the configuration's
 * API-equivalent rate, plus what was spent before would pass the run's budget, or once the wall time passes the limit.
 * A CLI turn is one model call to the budgets plugin, so nothing else can stop it midway. The caller owns the process:
 * returning stops the read, and closing the caller's scope stops the process.
 */
export const watchTurn = Effect.fn('eval turn watch')(function* <E, R>(options: {
  readonly lines: Stream.Stream<string, E, R>
  readonly price: TurnPrice | null
  readonly spentMicros: number
  readonly budgetMicros: number
  readonly timeoutSeconds: number
}) {
  const lines: Array<string> = []
  let chars = 0
  const outputMicros = () => (options.price === null ? 0 : microsOf(tokensOf(chars), options.price.outputPerMillion))
  const over = () => options.price !== null && options.spentMicros + outputMicros() > options.budgetMicros
  const finished = yield* options.lines.pipe(
    Stream.takeUntil(line => {
      lines.push(line)
      chars += outputCharsOf(line)
      return over()
    }),
    Stream.runDrain,
    Effect.timeoutOption(Duration.seconds(options.timeoutSeconds)),
  )

  const stopped: TurnStop | null = Option.isNone(finished) ? 'timeout' : over() ? 'budget' : null
  return { lines, stopped, outputMicros: outputMicros() }
})

/**
 * The cost a run records. A CLI turn the runner stopped often never reports its usage, so the provider's count reads
 * 0; then the guard's own estimate (the prompt and the streamed output at the configuration's price) stands in for it,
 * marked as estimated, instead of a cost that reads as free.
 */
export const recordedCost = (options: {
  readonly usage: { readonly costMicros: number; readonly inputTokens: number; readonly outputTokens: number }
  readonly stopped: TurnStop | null
  readonly estimateMicros: number
}) => {
  const reported = options.usage.costMicros > 0 || options.usage.inputTokens > 0 || options.usage.outputTokens > 0
  return options.stopped !== null && !reported
    ? { costMicros: options.estimateMicros, costEstimated: true }
    : { costMicros: options.usage.costMicros, costEstimated: false }
}
